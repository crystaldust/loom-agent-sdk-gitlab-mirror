import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  AuthCandidateSchema, AuthContextSchema, AuthVersionSchema, getAuthStoreCompatibility, projectPublicAuthSnapshot,
  AuthRecoverySchema, AuthStoreRecordSchema, type AuthRecovery, type AuthBinding, type AuthChange, type AuthContext, type AuthStoreCommand, type AuthStoreError, type AuthStoreResponse, type AuthVersion,
} from '@loom/host-protocol/auth-store/v1'
import {
  authVersionsEqual, commitAuthLogin, initializeAuthRecord, invalidateAuthRecord, logoutAuthRecord, switchAuthService,
  type AuthMutationMetadata, type AuthTransitionResult,
} from '@loom/host-protocol/auth-store/v1/transitions'
import { AuthStoreFailure, errorCode, readEnvelope, writeEnvelope, type AuthStoreEnvelope } from './disk'
import { SealedAuthPayloadSchema, type AuthStorePlatform, type SealedAuthPayload } from './platform'
import { readRecoverableRecord } from './recovery'
import { AuthInitializationWitness } from './initializationWitness'

type SourceClient = AuthChange['sourceClient']
type MutationRequest = { operationId: string; sourceClient?: SourceClient; attempt: Extract<AuthStoreCommand, { command: 'logout' }>['attempt'] }
type ContextResponse = { kind: 'context'; context: AuthContext } | { kind: 'error'; error: AuthStoreError }

export class AuthStore {
  private observedState = false
  readonly statePath: string
  readonly lockPath: string
  private readonly initializationWitness?: AuthInitializationWitness
  constructor(readonly directory: string, private readonly platform: AuthStorePlatform, private readonly sourceClient: SourceClient = 'loom-cli',
    options: { initializationWitnessPath?: string } = {}) {
    if (!isAbsolute(directory)) throw new Error('Auth store directory must be absolute')
    this.statePath = join(directory, 'session-v1.json')
    this.lockPath = join(directory, 'session-v1.lock')
    if (options.initializationWitnessPath) this.initializationWitness = new AuthInitializationWitness(options.initializationWitnessPath, platform)
  }

  private metadata(operationId: string, sourceClient = this.sourceClient): AuthMutationMetadata {
    return { authEpoch: randomUUID(), sourceClient, operationId, changedAt: new Date().toISOString() }
  }

  private async safely(action: () => Promise<AuthStoreResponse>): Promise<AuthStoreResponse> {
    try { return await action() } catch (error) { return { kind: 'error', error: { code: errorCode(error) } } }
  }

  private async locked<T>(action: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.directory), { recursive: true, mode: 0o700 })
    return this.platform.withExclusiveLock(this.lockPath, action)
  }

  private async readExisting(): Promise<AuthStoreEnvelope> {
    const envelope = await readEnvelope(this.statePath)
    this.observedState = true
    // Lock ordering is auth -> metadata. Standalone reads only acquire metadata
    // during upgrade backfill; they never acquire the auth lock afterwards.
    await this.initializationWitness?.ensure()
    return envelope
  }

  async initializeOrRead(): Promise<AuthStoreResponse> {
    return this.safely(() => this.locked(async () => {
      let envelope: AuthStoreEnvelope
      try { envelope = await this.readExisting() } catch (error) {
        if (!(error instanceof AuthStoreFailure) || error.code !== 'store_missing' || this.observedState) throw error
        if (await this.initializationWitness?.exists()) throw error
        // A crash after this monotonic write must fail closed on the next start.
        await this.initializationWitness?.ensure()
        envelope = { envelopeVersion: 1, state: initializeAuthRecord({ storeId: randomUUID(), ...this.metadata(randomUUID()) }), receipts: [] }
        await writeEnvelope(this.statePath, envelope, true, this.platform)
        this.observedState = true
      }
      return { kind: 'snapshot', snapshot: projectPublicAuthSnapshot(envelope.state) }
    }))
  }

  async readSnapshot(): Promise<AuthStoreResponse> {
    return this.safely(async () => ({ kind: 'snapshot', snapshot: projectPublicAuthSnapshot((await this.readExisting()).state) }))
  }

  async queryOperation(operationId: string): Promise<AuthStoreResponse> {
    return this.safely(async () => {
      const envelope = await this.readExisting()
      const receipt = envelope.receipts.find(receipt => receipt.operationId === operationId)
      return receipt ? { kind: 'commit', result: receipt } : { kind: 'error', error: { code: 'operation_result_unknown' } }
    })
  }

  async inspectRecovery(): Promise<AuthStoreResponse> {
    return this.safely(async () => ({ kind: 'recovery', recovery: (await readRecoverableRecord(this.statePath)).recovery }))
  }

  async recoverStore(input: MutationRequest & { expectedRecovery: AuthRecovery }): Promise<AuthStoreResponse> {
    if (input.attempt === 'retry') return this.queryOperation(input.operationId)
    if (input.attempt !== 'initial') return { kind: 'error', error: { code: 'invalid_request' } }
    return this.safely(() => this.locked(async () => {
      // A duplicate initial request may only return its existing receipt. It
      // cannot turn a completed recovery into another state-library reset.
      try {
        const previous = await this.readExisting()
        const receipt = previous.receipts.find(receipt => receipt.operationId === input.operationId)
        if (receipt) return { kind: 'commit', result: receipt }
      } catch (error) {
        if (!(error instanceof AuthStoreFailure) || !['store_corrupt', 'store_missing'].includes(error.code)) throw error
      }
      const expected = AuthRecoverySchema.safeParse(input.expectedRecovery)
      if (!expected.success) throw new AuthStoreFailure('invalid_request')
      const current = await readRecoverableRecord(this.statePath)
      if (current.recovery.reason !== expected.data.reason || current.recovery.fingerprint !== expected.data.fingerprint) throw new AuthStoreFailure('version_conflict')
      await this.initializationWitness?.ensure()
      if (current.bytes) {
        try { await this.platform.commitAtomically(join(this.directory, `session-v1.corrupt-${input.operationId}.json`), current.bytes, true) }
        finally { current.bytes.fill(0) }
      }
      const initial = initializeAuthRecord({ storeId: randomUUID(), ...this.metadata(input.operationId, input.sourceClient) })
      // Recovery is a signed-out library, not first installation. Persist this
      // distinction so a restart cannot silently reimport an old local token.
      const state = AuthStoreRecordSchema.parse({ ...initial, state: 'signedOut', change: { ...initial.change, reason: 'logout' } })
      const result = { operationId: input.operationId, outcome: 'committed', snapshot: projectPublicAuthSnapshot(state) } as const
      await writeEnvelope(this.statePath, { envelopeVersion: 1, state, receipts: [result] }, current.recovery.reason === 'store_missing', this.platform)
      this.observedState = true
      return { kind: 'commit', result }
    }))
  }

  private async mutate(request: MutationRequest, transition: (envelope: AuthStoreEnvelope) => AuthTransitionResult): Promise<AuthStoreResponse> {
    const { operationId } = request
    if (request.attempt === 'retry') return this.queryOperation(operationId)
    if (request.attempt !== 'initial') return { kind: 'error', error: { code: 'invalid_request' } }
    return this.safely(() => this.locked(async () => {
      const envelope = await this.readExisting()
      const receipt = envelope.receipts.find(receipt => receipt.operationId === operationId)
      if (receipt) return { kind: 'commit', result: receipt }
      if (!getAuthStoreCompatibility(envelope.state).writable) throw new AuthStoreFailure('unsupported_version')
      const result = transition(envelope)
      if (result.kind === 'error') return { kind: 'error', error: result.error }
      const committed = {
        operationId, outcome: result.kind === 'changed' ? 'committed' : 'unchanged', snapshot: projectPublicAuthSnapshot(result.record),
      } as const
      await writeEnvelope(this.statePath, { ...envelope, state: result.record, receipts: [...envelope.receipts, committed].slice(-128) }, false, this.platform)
      return { kind: 'commit', result: committed }
    }))
  }

  async commitLogin(input: MutationRequest & { expectedVersion: AuthVersion; candidate: Extract<AuthStoreCommand, { command: 'commitLogin' }>['candidate'] }): Promise<AuthStoreResponse> {
    if (input.attempt === 'retry') return this.queryOperation(input.operationId)
    if (input.attempt !== 'initial') return { kind: 'error', error: { code: 'invalid_request' } }
    return this.safely(async () => {
      // A retry of a known receipt does not invoke the vault again.
      const previous = await this.readExisting()
      const receipt = previous.receipts.find(receipt => receipt.operationId === input.operationId)
      if (receipt) return { kind: 'commit', result: receipt }
      if (!getAuthStoreCompatibility(previous.state).writable) throw new AuthStoreFailure('unsupported_version')
      if (!authVersionsEqual(previous.state, input.expectedVersion)) throw new AuthStoreFailure('version_conflict')
      const parsedCandidate = AuthCandidateSchema.safeParse(input.candidate)
      if (!parsedCandidate.success) throw new AuthStoreFailure('invalid_request')
      const candidate = parsedCandidate.data
      const credentialId = randomUUID()
      let sealedCredential: string
      try { sealedCredential = await this.platform.seal({ service: candidate.service, userId: candidate.identity.userId, credentialId, token: candidate.token }) }
      catch { throw new AuthStoreFailure('credential_unavailable') }
      return this.mutate(input, envelope => commitAuthLogin({
        current: envelope.state, expectedVersion: input.expectedVersion, metadata: this.metadata(input.operationId, input.sourceClient),
        prepared: { service: candidate.service, identity: candidate.identity, credentialId, sealedCredential },
      }))
    })
  }

  async logout(input: MutationRequest & { expectedStoreId: string }): Promise<AuthStoreResponse> {
    return this.mutate(input, envelope => logoutAuthRecord({ current: envelope.state, expectedStoreId: input.expectedStoreId, metadata: this.metadata(input.operationId, input.sourceClient) }))
  }

  async switchService(input: MutationRequest & { expectedVersion: AuthVersion; service: string }): Promise<AuthStoreResponse> {
    return this.mutate(input, envelope => switchAuthService({ current: envelope.state, metadata: this.metadata(input.operationId, input.sourceClient), expectedVersion: input.expectedVersion, service: input.service }))
  }

  async invalidate(input: MutationRequest & { expectedBinding: AuthBinding; evidence: Extract<AuthStoreCommand, { command: 'invalidate' }>['evidence'] }): Promise<AuthStoreResponse> {
    return this.mutate(input, envelope => invalidateAuthRecord({ current: envelope.state, metadata: this.metadata(input.operationId, input.sourceClient), expectedBinding: input.expectedBinding, evidence: input.evidence }))
  }

  async acquireContext(expectedVersion: AuthVersion): Promise<ContextResponse> {
    try {
      const { state } = await this.readExisting()
      const version = AuthVersionSchema.parse({ storeId: state.storeId, revision: state.revision })
      if (!authVersionsEqual(version, expectedVersion)) throw new AuthStoreFailure('version_conflict')
      if (state.state !== 'active') throw new AuthStoreFailure('not_authenticated')
      let payload: SealedAuthPayload
      try { payload = SealedAuthPayloadSchema.parse(await this.platform.unseal(state.sealedCredential)) }
      catch { throw new AuthStoreFailure('credential_unavailable') }
      if (payload.service !== state.service || payload.userId !== state.identity.userId || payload.credentialId !== state.credentialId) throw new AuthStoreFailure('credential_unavailable')
      const latest = await this.readExisting()
      if (!authVersionsEqual(latest.state, version)) throw new AuthStoreFailure('version_conflict')
      return { kind: 'context', context: AuthContextSchema.parse({ version, authEpoch: state.authEpoch, credentialId: state.credentialId, service: state.service, identity: state.identity, token: payload.token }) }
    } catch (error) { return { kind: 'error', error: { code: errorCode(error) } } }
  }
}
