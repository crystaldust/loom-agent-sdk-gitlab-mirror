import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod/v3'
import { AuthStoreFailure } from './disk'
import type { AuthStorePlatform } from './platform'
import { commitNodeAuthFile } from './nodePersistence'

const ScopeSchema = z.enum(['production', 'development', 'e2e'])
const BufferSchema = z.instanceof(Buffer)
const NativeBindingsSchema = z.object({
  ensurePrivateDirectory: z.function().args(z.string()).returns(z.void()),
  tryLock: z.function().args(z.string()).returns(z.unknown()),
  unlock: z.function().args(z.unknown()).returns(z.void()),
  masterKey: z.function().args(ScopeSchema).returns(BufferSchema),
  protect: z.function().args(BufferSchema).returns(BufferSchema),
  unprotect: z.function().args(BufferSchema).returns(BufferSchema),
  commitFile: z.function().args(z.string(), BufferSchema, z.boolean()).returns(z.void()),
})
export type NativeAuthBindings = z.infer<typeof NativeBindingsSchema>
type Scope = z.infer<typeof ScopeSchema>
const PayloadEnvelopeSchema = z.object({ version: z.literal(1), scope: ScopeSchema, payload: z.unknown() }).strict()
const MAX_SEALED_BYTES = 1024 * 1024

// The caller resolves a verified bundled resource. No PATH or environment fallback.
export function loadNativeAuthBindings(modulePath: string, testingKeychainPath?: string): NativeAuthBindings {
  const require = createRequire(import.meta.url)
  const raw: unknown = require(modulePath)
  if (testingKeychainPath !== undefined) {
    const testing = NativeBindingsSchema.extend({
      masterKey: z.function().args(ScopeSchema, z.string()).returns(BufferSchema),
      interactionAllowedForTest: z.function().args().returns(z.boolean()),
    }).parse(raw)
    return NativeBindingsSchema.parse({ ...testing, masterKey: (scope: Scope) => testing.masterKey(scope, testingKeychainPath) })
  }
  z.object({ interactionAllowedForTest: z.never().optional() }).parse(raw)
  return NativeBindingsSchema.parse(raw)
}

export function createNativeAuthPlatform(input: {
  bindings: NativeAuthBindings
  scope: Scope
  platform?: string
  lockWaitMs?: number
  masterKeyCacheTtlMs?: number
}): AuthStorePlatform {
  const native = NativeBindingsSchema.parse(input.bindings)
  const scope = ScopeSchema.parse(input.scope)
  const platform = input.platform ?? process.platform
  if (platform !== 'darwin' && platform !== 'win32') throw new AuthStoreFailure('storage_unavailable')
  const timeout = input.lockWaitMs ?? 5000
  if (!Number.isFinite(timeout) || timeout < 0) throw new AuthStoreFailure('invalid_request')
  const cacheTtlMs = platform === 'darwin' ? (input.masterKeyCacheTtlMs ?? 5000) : 0
  if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) throw new AuthStoreFailure('invalid_request')
  const aad = Buffer.from(`loom-auth-store:v1:${scope}`)
  const prefix = platform === 'darwin' ? 'macos:v1:' : 'dpapi:v1:'
  let cachedMasterKey: Buffer | undefined
  let cachedExpiresAt = 0
  let cacheCleanupTimer: ReturnType<typeof setTimeout> | undefined

  function clearCachedMasterKey(): void {
    if (cacheCleanupTimer) {
      clearTimeout(cacheCleanupTimer)
      cacheCleanupTimer = undefined
    }
    if (cachedMasterKey) {
      cachedMasterKey.fill(0)
      cachedMasterKey = undefined
    }
    cachedExpiresAt = 0
  }

  function key(forceRefresh = false): { master: Buffer; fromCache: boolean } {
    if (!forceRefresh && cacheTtlMs > 0 && cachedMasterKey && performance.now() < cachedExpiresAt) {
      return { master: Buffer.from(cachedMasterKey), fromCache: true }
    }
    clearCachedMasterKey()
    const result = native.masterKey(scope)
    if (result.length !== 32) {
      result.fill(0)
      throw new AuthStoreFailure('credential_unavailable')
    }
    if (cacheTtlMs > 0) {
      cachedMasterKey = Buffer.from(result)
      cachedExpiresAt = performance.now() + cacheTtlMs
      cacheCleanupTimer = setTimeout(clearCachedMasterKey, cacheTtlMs)
      cacheCleanupTimer.unref()
    }
    return { master: result, fromCache: false }
  }

  function decryptMacosBlob(blob: Buffer, master: Buffer): Buffer {
    try {
      const decipher = createDecipheriv('aes-256-gcm', master, blob.subarray(0, 12))
      decipher.setAAD(aad)
      decipher.setAuthTag(blob.subarray(12, 28))
      return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()])
    } finally {
      master.fill(0)
    }
  }

  return {
    async ensurePrivateDirectory(path) { native.ensurePrivateDirectory(path) },
    async commitAtomically(path, serialized, create) {
      if (platform === 'win32') native.commitFile(path, serialized, create)
      else await commitNodeAuthFile(path, serialized, create)
    },
    async withExclusiveLock(path, action) {
      native.ensurePrivateDirectory(dirname(path))
      const deadline = performance.now() + timeout
      let handle = native.tryLock(path)
      while (handle === null) {
        if (performance.now() >= deadline) throw new AuthStoreFailure('lock_timeout')
        await delay(Math.min(25, Math.max(1, deadline - performance.now())))
        handle = native.tryLock(path)
      }
      if (handle === undefined) throw new AuthStoreFailure('storage_unavailable')
      try { return await action() } finally { native.unlock(handle) }
    },
    async seal(payload) {
      const plaintext = Buffer.from(JSON.stringify({ version: 1, scope, payload }))
      try {
        if (plaintext.length > MAX_SEALED_BYTES) throw new AuthStoreFailure('invalid_request')
        if (platform === 'win32') return prefix + native.protect(plaintext).toString('base64')
        const { master } = key(true)
        try {
          const iv = randomBytes(12)
          const cipher = createCipheriv('aes-256-gcm', master, iv)
          cipher.setAAD(aad)
          const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
          return prefix + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
        } finally { master.fill(0) }
      } finally { plaintext.fill(0) }
    },
    async unseal(sealed) {
      if (!sealed.startsWith(prefix) || sealed.length > MAX_SEALED_BYTES * 2) throw new AuthStoreFailure('credential_unavailable')
      const encoded = sealed.slice(prefix.length)
      if (!encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new AuthStoreFailure('credential_unavailable')
      const blob = Buffer.from(encoded, 'base64')
      let plaintext: Buffer
      if (platform === 'win32') plaintext = native.unprotect(blob)
      else {
        if (blob.length < 29) throw new AuthStoreFailure('credential_unavailable')
        const initial = key()
        try {
          plaintext = decryptMacosBlob(blob, initial.master)
        } catch (error) {
          if (!initial.fromCache) throw error
          clearCachedMasterKey()
          plaintext = decryptMacosBlob(blob, key(true).master)
        }
      }
      try {
        if (plaintext.length > MAX_SEALED_BYTES) throw new AuthStoreFailure('credential_unavailable')
        const envelope = PayloadEnvelopeSchema.parse(JSON.parse(plaintext.toString('utf8')))
        if (envelope.scope !== scope) throw new AuthStoreFailure('credential_unavailable')
        return envelope.payload
      } finally { plaintext.fill(0) }
    },
  }
}
