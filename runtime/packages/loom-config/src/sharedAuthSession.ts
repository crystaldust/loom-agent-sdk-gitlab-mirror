import { randomUUID } from 'node:crypto'
import {
  normalizeAuthService,
  type AuthBinding,
  type AuthCandidateSchema,
  type AuthContext,
  type AuthStoreCommand,
  type AuthStoreError,
  type AuthVersion,
  type PrivateAuthStoreResponseSchema,
  type PublicAuthSnapshot,
} from '@loom/host-protocol/auth-store/v1'
import { AuthSessionClientError, type AuthSessionClient, type AuthSessionRequestOptions, type AuthSessionDiagnostic } from './authSessionClient'

type Candidate = typeof AuthCandidateSchema._type
type Response = typeof PrivateAuthStoreResponseSchema._type
type SourceClient = Extract<AuthStoreCommand, { command: 'commitLogin' }>['sourceClient']
export type SharedAuthState =
  | { kind: 'ready'; snapshot: PublicAuthSnapshot }
  | { kind: 'unavailable'; error: AuthStoreError }

export class SharedAuthError extends Error {
  constructor(readonly code: AuthStoreError['code'], readonly diagnostic?: AuthSessionDiagnostic) { super(`Shared authentication: ${code}`); this.name = 'SharedAuthError' }
}

function sharedError(error: unknown, writing = false): SharedAuthError {
  if (error instanceof SharedAuthError) return error
  if (error instanceof AuthSessionClientError) {
    return new SharedAuthError(writing && error.code !== 'invalid_request' ? 'operation_result_unknown' : error.code, error.diagnostic)
  }
  return new SharedAuthError(writing ? 'operation_result_unknown' : 'helper_disconnected')
}

function isCanceledRequest(error: SharedAuthError): boolean {
  return error.diagnostic?.event === 'request_failed' && error.diagnostic.stage === 'canceled'
}

type BindingContext = Pick<AuthContext, 'version' | 'authEpoch' | 'credentialId'>
export function authBinding(context: BindingContext): AuthBinding {
  return { storeId: context.version.storeId, authEpoch: context.authEpoch, credentialId: context.credentialId }
}

export function matchesAuthBinding(snapshot: PublicAuthSnapshot, binding: AuthBinding): boolean {
  return snapshot.state === 'active' && snapshot.storeId === binding.storeId
    && snapshot.authEpoch === binding.authEpoch && snapshot.credentialId === binding.credentialId
}

/** One host connection owns the subscription. Secrets are acquired per operation,
 * never included in its public state or observer events. */
export class SharedAuthSession {
  private state: SharedAuthState = { kind: 'unavailable', error: { code: 'helper_disconnected' } }
  private readonly observers = new Set<(state: SharedAuthState) => void>()
  private readonly leases = new Set<{ binding: AuthBinding; controller: AbortController }>()
  private unsubscribe?: () => void
  private starting?: Promise<void>
  private disposed = false
  private eventSerial = 0

  constructor(private readonly client: Pick<AuthSessionClient, 'request' | 'subscribe' | 'dispose' | 'needsReconnect' | 'waitForExit'>, readonly sourceClient: SourceClient,
    private readonly options: { initializeIfMissing?: boolean } = {}) {}

  get current(): SharedAuthState { return this.state }
  get needsReconnect(): boolean { return this.client.needsReconnect }

  async close(): Promise<void> {
    this.dispose()
    await this.client.waitForExit()
  }

  start(options: AuthSessionRequestOptions = {}): Promise<void> {
    if (this.disposed) return Promise.reject(new SharedAuthError('helper_disconnected'))
    if (!this.starting) {
      const starting = this.initialize(options)
      this.starting = starting
      void starting.catch(() => {
        if (this.starting === starting) this.starting = undefined
      })
    }
    return this.starting
  }

  private assertOpen(): void {
    if (this.disposed) throw new SharedAuthError('helper_disconnected')
  }

  private async initialize(options: AuthSessionRequestOptions): Promise<void> {
    const requestedAtEvent = this.eventSerial
    try {
      const capabilities = await this.client.request({ command: 'capabilities' }, options)
      this.assertOpen()
      if (capabilities.kind !== 'capabilities' || capabilities.capabilities.writerVersion < 2) {
        throw new SharedAuthError('unsupported_version')
      }
      this.accept(await this.client.request({ command: this.options.initializeIfMissing === false ? 'readSnapshot' : 'initializeOrRead' }, options))
      this.assertOpen()
      this.unsubscribe = await this.client.subscribe(event => {
        this.eventSerial++
        this.publish(event.type === 'changed'
          ? { kind: 'ready', snapshot: event.snapshot }
          : { kind: 'unavailable', error: event.error })
      }, undefined, options)
      if (this.disposed) { this.unsubscribe(); this.assertOpen() }
    } catch (error) {
      const failure = sharedError(error)
      if (requestedAtEvent === this.eventSerial && (!isCanceledRequest(failure) || this.disposed)) {
        this.publish({ kind: 'unavailable', error: { code: failure.code } })
      }
      throw failure
    }
  }

  observe(observer: (state: SharedAuthState) => void): () => void {
    this.observers.add(observer)
    try { observer(this.state) } catch { /* Observer failure cannot alter admission. */ }
    return () => this.observers.delete(observer)
  }

  private publish(state: SharedAuthState): void {
    if (this.disposed) return
    if (state.kind === 'ready' && this.state.kind === 'ready'
      && state.snapshot.storeId === this.state.snapshot.storeId
      && BigInt(state.snapshot.revision) <= BigInt(this.state.snapshot.revision)) return
    this.state = state
    // Close admission before calling host UI or starting asynchronous cleanup.
    for (const lease of this.leases) {
      if (state.kind !== 'ready' || !matchesAuthBinding(state.snapshot, lease.binding)) lease.controller.abort()
    }
    for (const observer of this.observers) {
      try { observer(state) } catch { /* A host observer cannot keep an old lease alive. */ }
    }
  }

  private accept(response: Response, requestedAtEvent = this.eventSerial): PublicAuthSnapshot {
    this.assertOpen()
    if (response.kind === 'error') throw new SharedAuthError(response.error.code)
    const snapshot = response.kind === 'snapshot' ? response.snapshot : response.kind === 'commit' ? response.result.snapshot : undefined
    if (!snapshot) throw new SharedAuthError('invalid_request')
    if (requestedAtEvent !== this.eventSerial && this.state.kind === 'unavailable') throw new SharedAuthError(this.state.error.code)
    if (requestedAtEvent !== this.eventSerial && this.state.kind === 'ready'
      && this.state.snapshot.storeId !== snapshot.storeId) return this.state.snapshot
    this.publish({ kind: 'ready', snapshot })
    return this.snapshot()
  }

  async refresh(options: AuthSessionRequestOptions = {}): Promise<PublicAuthSnapshot> {
    await this.start(options)
    this.assertOpen()
    const requestedAtEvent = this.eventSerial
    try { return this.accept(await this.client.request({ command: 'readSnapshot' }, options), requestedAtEvent) }
    catch (error) {
      const failure = sharedError(error)
      if (requestedAtEvent === this.eventSerial && (!isCanceledRequest(failure) || this.disposed)) {
        this.publish({ kind: 'unavailable', error: { code: failure.code } })
      }
      throw failure
    }
  }

  snapshot(): PublicAuthSnapshot {
    if (this.state.kind !== 'ready') throw new SharedAuthError(this.state.error.code)
    return this.state.snapshot
  }

  async acquireContext(options: AuthSessionRequestOptions = {}, observedSnapshot?: PublicAuthSnapshot): Promise<AuthContext> {
    try {
      await this.start(options)
      this.assertOpen()
      const snapshot = observedSnapshot ?? await this.refresh(options)
      this.assertOpen()
      if (snapshot.state !== 'active') throw new SharedAuthError(snapshot.state === 'uninitialized' ? 'migration_required' : 'not_authenticated')
      const response = await this.client.request({ command: 'acquireContext', expectedVersion: { storeId: snapshot.storeId, revision: snapshot.revision } }, options)
      this.assertOpen()
      if (response.kind === 'error') throw new SharedAuthError(response.error.code)
      if (response.kind !== 'context') throw new SharedAuthError('invalid_request')
      // A later event can arrive in the same input chunk as the context response.
      if (this.state.kind !== 'ready' || !matchesAuthBinding(this.state.snapshot, authBinding(response.context))) {
        throw new SharedAuthError('binding_mismatch')
      }
      return response.context
    } catch (error) { throw sharedError(error) }
  }

  lease(context: AuthContext): { signal: AbortSignal; dispose(): void } {
    const binding = authBinding(context)
    if (this.state.kind !== 'ready') throw new SharedAuthError(this.state.error.code)
    if (!matchesAuthBinding(this.state.snapshot, binding)) throw new SharedAuthError('binding_mismatch')
    const lease = { binding, controller: new AbortController() }
    this.leases.add(lease)
    return { signal: lease.controller.signal, dispose: () => { this.leases.delete(lease) } }
  }

  commitLogin(candidate: Candidate, expectedVersion: AuthVersion, options: AuthSessionRequestOptions = {}): Promise<PublicAuthSnapshot> {
    return this.mutate({ command: 'commitLogin', candidate, expectedVersion, sourceClient: this.sourceClient, operationId: randomUUID(), attempt: 'initial' }, options)
  }

  async logout(): Promise<PublicAuthSnapshot> {
    const observed = this.state.kind === 'ready' ? this.state.snapshot : undefined
    await this.start()
    const snapshot = observed ?? this.snapshot()
    return this.mutate({ command: 'logout', expectedStoreId: snapshot.storeId, sourceClient: this.sourceClient, operationId: randomUUID(), attempt: 'initial' })
  }

  switchService(service: string, expectedVersion: AuthVersion): Promise<PublicAuthSnapshot> {
    return this.mutate({ command: 'switchService', service: normalizeAuthService(service), expectedVersion, sourceClient: this.sourceClient, operationId: randomUUID(), attempt: 'initial' })
  }

  /** Explicit user recovery only. A damaged record is backed up and replaced
   * with a signed-out store; this never imports a legacy identity. */
  async recover(): Promise<PublicAuthSnapshot> {
    const requestedAtEvent = this.eventSerial
    try {
      this.assertOpen()
      const capabilities = await this.client.request({ command: 'capabilities' })
      this.assertOpen()
      if (capabilities.kind !== 'capabilities' || !capabilities.capabilities.commands.includes('inspectRecovery')
        || !capabilities.capabilities.commands.includes('recoverStore')) throw new SharedAuthError('unsupported_version')
      const inspected = await this.client.request({ command: 'inspectRecovery' })
      this.assertOpen()
      if (inspected.kind === 'error') throw new SharedAuthError(inspected.error.code)
      if (inspected.kind !== 'recovery') throw new SharedAuthError('invalid_request')
      const response = await this.client.request({ command: 'recoverStore', expectedRecovery: inspected.recovery,
        operationId: randomUUID(), sourceClient: this.sourceClient, attempt: 'initial' })
      this.assertOpen()
      if (response.kind === 'error') throw new SharedAuthError(response.error.code)
      if (response.kind !== 'commit') throw new SharedAuthError('invalid_request')
      // An existing subscription can already have delivered the recovery or a
      // later store. Keep that observer and its newer state instead of bootstrapping again.
      if (requestedAtEvent !== this.eventSerial) return this.accept(response, requestedAtEvent)
      this.unsubscribe?.()
      this.unsubscribe = undefined
      this.starting = undefined
      await this.start()
      return this.snapshot()
    } catch (error) {
      const failure = sharedError(error, true)
      if (requestedAtEvent === this.eventSerial) this.publish({ kind: 'unavailable', error: { code: failure.code } })
      throw failure
    }
  }

  /** Call only after auth/info rejected this exact service and credential. */
  invalidate(context: BindingContext & Pick<AuthContext, 'service'>): Promise<PublicAuthSnapshot> {
    return this.mutate({ command: 'invalidate', expectedBinding: authBinding(context), evidence: { domain: context.service, source: 'identityEndpoint', reason: 'unauthenticated' }, sourceClient: this.sourceClient, operationId: randomUUID(), attempt: 'initial' })
  }

  private async mutate(command: AuthStoreCommand, options: AuthSessionRequestOptions = {}): Promise<PublicAuthSnapshot> {
    await this.start(options)
    // Unknown results are surfaced. Neither transport reconnection nor UI retry
    // creates a second initial mutation with the same operation identity.
    const requestedAtEvent = this.eventSerial
    try { return this.accept(await this.client.request(command, options), requestedAtEvent) }
    catch (error) {
      const failure = sharedError(error, true)
      if (!(error instanceof SharedAuthError) && requestedAtEvent === this.eventSerial) this.publish({ kind: 'unavailable', error: { code: failure.code } })
      throw failure
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.publish({ kind: 'unavailable', error: { code: 'helper_disconnected' } })
    this.disposed = true
    this.unsubscribe?.()
    this.leases.clear()
    this.observers.clear()
    this.client.dispose()
  }
}

export { verifyAuthIdentity, type IdentityVerification } from './authIdentity'
