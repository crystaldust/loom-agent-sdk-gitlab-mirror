import { watch, type FSWatcher } from 'node:fs'
import { AuthBindingSchema, type AuthBinding, type PublicAuthSnapshot, projectPublicAuthSnapshot } from '@loom/host-protocol/auth-store/v1'
import { readEnvelopeSync } from './disk'
import { createCurrentUserAuthStore, getAuthBuildScope } from './helper'
import type { AuthStore } from './store'
import { RuntimeIdentityRevalidation } from './identityRevalidation'

const REVOKED = 'Shared authentication changed or became unavailable'

// A runtime keeps the binding it was launched with. It never reads a new token
// or adopts a later account, including when its process was suspended.
export class BoundAuthRuntimeGuard {
  private readonly controller = new AbortController()
  private watcher: FSWatcher | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private monitoring = false
  readonly signal = this.controller.signal

  constructor(private readonly options: { store: AuthStore; binding: AuthBinding; service: string; userId: string; onRevoked: () => void }) {}

  private matches(snapshot: PublicAuthSnapshot): boolean {
    const expected = this.options.binding
    return snapshot.state === 'active' && snapshot.storeId === expected.storeId && snapshot.authEpoch === expected.authEpoch &&
      snapshot.credentialId === expected.credentialId && snapshot.service === this.options.service && snapshot.identity.userId === this.options.userId
  }

  private revoke(): never {
    if (!this.signal.aborted) {
      this.controller.abort(new Error(REVOKED))
      const notify = this.monitoring
      this.dispose()
      if (notify) this.options.onRevoked()
    }
    throw new Error(REVOKED)
  }

  async assertCurrent(): Promise<void> {
    if (this.signal.aborted) throw new Error(REVOKED)
    const result = await this.options.store.readSnapshot()
    if (this.signal.aborted || result.kind !== 'snapshot' || !this.matches(result.snapshot)) this.revoke()
  }

  // Socket sends are synchronous. Re-read the record immediately before every
  // send so a resumed old process cannot send ahead of its queued watcher event.
  assertCurrentSync(): void {
    if (this.signal.aborted) throw new Error(REVOKED)
    try {
      if (!this.matches(projectPublicAuthSnapshot(readEnvelopeSync(this.options.store.statePath).state))) this.revoke()
    } catch { this.revoke() }
  }

  startMonitoring(): void {
    if (this.monitoring || this.signal.aborted) return
    this.monitoring = true
    const check = () => { void this.assertCurrent().catch(() => { /* Revocation already closed the runtime. */ }) }
    const attachWatcher = () => {
      if (this.watcher || this.signal.aborted) return
      try {
        const watcher = watch(this.options.store.directory, { persistent: false }, (_event, filename) => {
          if (filename === null || String(filename) === 'session-v1.json') check()
        })
        this.watcher = watcher
        watcher.on('error', () => { watcher.close(); this.watcher = undefined; check() })
      } catch { check() }
    }
    attachWatcher()
    this.timer = setInterval(() => { attachWatcher(); check() }, 1000)
    this.timer.unref()
  }

  dispose(): void {
    this.monitoring = false
    this.watcher?.close()
    this.watcher = undefined
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

let activeGuard: BoundAuthRuntimeGuard | undefined
let identityRevalidation: RuntimeIdentityRevalidation | undefined

export async function installSharedAuthRuntimeGuard(onRevoked: () => void): Promise<void> {
  const bindingText = process.env.LOOM_INTERNAL_AUTH_BINDING
  if (!bindingText) return
  const binding = AuthBindingSchema.parse(JSON.parse(bindingText))
  const scope = getAuthBuildScope()
  if (process.env.LOOM_INTERNAL_AUTH_SCOPE !== scope) throw new Error(REVOKED)
  const store = await createCurrentUserAuthStore()
  const guard = new BoundAuthRuntimeGuard({ store, binding, service: process.env.LOOM_SERVER_URL ?? '', userId: process.env.ICODE_USER_ID ?? '', onRevoked })
  await guard.assertCurrent()
  const snapshot = await store.readSnapshot()
  if (snapshot.kind !== 'snapshot') throw new Error(REVOKED)
  const context = await store.acquireContext({ storeId: snapshot.snapshot.storeId, revision: snapshot.snapshot.revision })
  if (context.kind !== 'context' || context.context.token !== process.env.LOOM_API_AUTH_TOKEN || context.context.authEpoch !== binding.authEpoch || context.context.credentialId !== binding.credentialId) throw new Error(REVOKED)
  await guard.assertCurrent()
  activeGuard = guard
  guard.startMonitoring()
  const original = globalThis.fetch
  identityRevalidation = new RuntimeIdentityRevalidation({ context: context.context, store, fetchFn: original, assertCurrent: () => guard.assertCurrent() })
  globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
    await guard.assertCurrent()
    const [input, init] = args
    const inheritedSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const signal = inheritedSignal ? AbortSignal.any([inheritedSignal, guard.signal]) : guard.signal
    const response = await original(input, { ...init, signal })
    if (response.status === 401) queueSharedIdentityRevalidation()
    return response
  }, original)
}

export async function assertCurrentSharedAuth(): Promise<void> { await activeGuard?.assertCurrent() }
export function assertCurrentSharedAuthSync(): void { activeGuard?.assertCurrentSync() }
export function sharedAuthAbortSignal(): AbortSignal | undefined { return activeGuard?.signal }
export function queueSharedIdentityRevalidation(): void {
  void identityRevalidation?.verify().catch(() => { /* Unavailable identity service is not evidence of global logout. */ })
}
