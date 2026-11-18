import { describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { createNativeAuthPlatform, type NativeAuthBindings } from './nativePlatform'

function bindings(): NativeAuthBindings {
  const master = randomBytes(32)
  return {
    ensurePrivateDirectory() {}, tryLock() { return {} }, unlock() {}, commitFile() {},
    masterKey() { return Buffer.from(master) },
    protect(value) { return Buffer.from(value) }, unprotect(value) { return Buffer.from(value) },
  }
}
const payload = { service: 'https://example.com', userId: '1', credentialId: 'synthetic', token: 'synthetic-token' }

describe('native auth platform policy', () => {
  test('Windows commit delegates the whole write and preserves native failure', async () => {
    const native = bindings()
    const calls: Array<{ path: string; content: string; create: boolean }> = []
    native.commitFile = (path, value, create) => { calls.push({ path, content: value.toString('utf8'), create }) }
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'win32' })
    await platform.commitAtomically('C:\\synthetic\\session-v1.json', Buffer.from('synthetic'), true)
    expect(calls).toEqual([{ path: 'C:\\synthetic\\session-v1.json', content: 'synthetic', create: true }])
    native.commitFile = () => { throw new Error('synthetic flush failure') }
    const failing = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'win32' })
    await expect(failing.commitAtomically('C:\\synthetic\\session-v1.json', Buffer.from('synthetic'), false)).rejects.toThrow('synthetic flush failure')
  })
  test('macOS authenticated encryption binds scope and rejects tampering', async () => {
    const native = bindings()
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin' })
    const sealed = await platform.seal(payload)
    expect(sealed).not.toContain(payload.token)
    expect(await platform.unseal(sealed)).toEqual(payload)
    const changed = Buffer.from(sealed.slice('macos:v1:'.length), 'base64')
    changed[changed.length - 1] ^= 1
    await expect(platform.unseal('macos:v1:' + changed.toString('base64'))).rejects.toThrow()
    await expect(createNativeAuthPlatform({ bindings: native, scope: 'production', platform: 'darwin' }).unseal(sealed)).rejects.toThrow()
  })
  test('vault failure never invokes a plaintext fallback and logout locks need no vault', async () => {
    const native = bindings()
    native.masterKey = () => { throw new Error('synthetic vault unavailable') }
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin' })
    await expect(platform.seal(payload)).rejects.toThrow()
    expect(await platform.withExclusiveLock('/synthetic/session-v1.lock', async () => 'ok')).toBe('ok')
  })
  test('a live lock times out without running the writer and always releases on throw', async () => {
    const native = bindings()
    native.tryLock = () => null
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin', lockWaitMs: 0 })
    let ran = false
    await expect(platform.withExclusiveLock('/synthetic/session-v1.lock', async () => { ran = true })).rejects.toThrow('lock_timeout')
    expect(ran).toBe(false)
    let released = false
    native.tryLock = () => ({})
    native.unlock = () => { released = true }
    const available = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin' })
    await expect(available.withExclusiveLock('/synthetic/session-v1.lock', async () => { throw new Error('synthetic writer failure') })).rejects.toThrow()
    expect(released).toBe(true)
  })
  test('Windows scope is checked after native unprotect and cross-platform envelopes are rejected', async () => {
    const native = bindings()
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'win32' })
    const sealed = await platform.seal(payload)
    expect(await platform.unseal(sealed)).toEqual(payload)
    await expect(createNativeAuthPlatform({ bindings: native, scope: 'production', platform: 'win32' }).unseal(sealed)).rejects.toThrow()
    await expect(platform.unseal('macos:v1:AAAA')).rejects.toThrow()
  })
  test('macOS masterKey is cached within its transient TTL, zeroed after expiry, and refreshed on key rotation', async () => {
    let currentMaster = randomBytes(32)
    let masterCalls = 0
    const returnedBuffers: Buffer[] = []
    const native = bindings()
    native.masterKey = () => {
      masterCalls++
      const buf = Buffer.from(currentMaster)
      returnedBuffers.push(buf)
      return buf
    }
    const platform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin', masterKeyCacheTtlMs: 40 })
    const sealed1 = await platform.seal(payload)
    expect(await platform.unseal(sealed1)).toEqual(payload)
    expect(await platform.unseal(sealed1)).toEqual(payload)
    expect(masterCalls).toBe(1)

    // Key rotation in another process while cache is still warm triggers one refresh on unseal failure.
    currentMaster = randomBytes(32)
    const writerPlatform = createNativeAuthPlatform({ bindings: native, scope: 'e2e', platform: 'darwin', masterKeyCacheTtlMs: 0 })
    const rotatedSealed = await writerPlatform.seal({ ...payload, token: 'rotated-token' })
    const callsBeforeRotatedUnseal = masterCalls
    expect(await platform.unseal(rotatedSealed)).toEqual({ ...payload, token: 'rotated-token' })
    expect(masterCalls).toBe(callsBeforeRotatedUnseal + 1)

    // After TTL expiry, the next operation fetches masterKey again.
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(await platform.unseal(rotatedSealed)).toEqual({ ...payload, token: 'rotated-token' })
    expect(masterCalls).toBe(callsBeforeRotatedUnseal + 2)
    expect(returnedBuffers.length).toBeGreaterThanOrEqual(3)
    for (const buf of returnedBuffers) {
      expect(buf.every(byte => byte === 0)).toBe(true)
    }
  })
})
