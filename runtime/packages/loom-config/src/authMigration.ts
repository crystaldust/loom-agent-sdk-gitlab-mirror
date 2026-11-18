import { randomUUID } from 'node:crypto'
import type { AuthIdentity, AuthVersion, MigrationCandidateSummarySchema, PublicAuthSnapshot } from '@loom/host-protocol/auth-store/v1'
import { normalizeAuthService } from '@loom/host-protocol/auth-store/v1'
import { SharedAuthError, type SharedAuthSession, verifyAuthIdentity } from './sharedAuthSession'
import type { AuthSessionRequestOptions } from './authSessionClient'

function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SharedAuthError('operation_result_unknown')
}

export interface LegacyAuthCandidate {
  source: typeof MigrationCandidateSummarySchema._type['sources'][number]
  service: string
  token: string
  /** Only delete this exact legacy value; a newer local login must be retained. */
  clearIfUnchanged(): Promise<void>
}

export interface AuthMigrationChoices {
  version: AuthVersion
  shared: PublicAuthSnapshot
  candidates: typeof MigrationCandidateSummarySchema._type[]
}

/** Hosts provide only their own legacy stores. Tokens remain private while
 * startup seeds an empty shared store or an explicit CLI migration runs. */
export class AuthMigration {
  private readonly choices = new Map<string, { legacy: LegacyAuthCandidate; service: string; identity?: AuthIdentity }>()
  private prepared?: AuthMigrationChoices

  constructor(private readonly session: SharedAuthSession, private readonly fetchFn?: typeof globalThis.fetch) {}

  /** Existing shared state wins. A local login only seeds a new, empty store. */
  async initialize(candidates: LegacyAuthCandidate[], options: AuthSessionRequestOptions = {}): Promise<{ snapshot: PublicAuthSnapshot; cleanupPending: boolean }> {
    assertActive(options.signal)
    this.prepared = undefined
    this.choices.clear()
    for (const legacy of candidates) this.choices.set(randomUUID(), { legacy, service: legacy.service })
    let snapshot = await this.session.refresh(options)
    assertActive(options.signal)
    if (snapshot.state !== 'uninitialized') return { snapshot, cleanupPending: await this.cleanup(options.signal) }
    const version = { storeId: snapshot.storeId, revision: snapshot.revision }
    for (const legacy of candidates) {
      assertActive(options.signal)
      let service: string
      try { service = normalizeAuthService(legacy.service) } catch { continue }
      if (!legacy.token) continue
      const verification = await verifyAuthIdentity(service, legacy.token, this.fetchFn, options.signal)
      assertActive(options.signal)
      snapshot = await this.session.refresh(options)
      assertActive(options.signal)
      if (snapshot.storeId !== version.storeId || snapshot.revision !== version.revision) break
      if (verification.kind !== 'verified') continue
      try { snapshot = await this.session.commitLogin({ service, token: legacy.token, identity: verification.identity }, version, options) }
      catch (error) {
        if (!(error instanceof SharedAuthError) || error.code !== 'version_conflict') throw error
        snapshot = await this.session.refresh(options)
      }
      break
    }
    assertActive(options.signal)
    return { snapshot, cleanupPending: snapshot.state === 'uninitialized' ? false : await this.cleanup(options.signal) }
  }

  async prepare(candidates: LegacyAuthCandidate[]): Promise<AuthMigrationChoices> {
    this.choices.clear()
    const shared = await this.session.refresh()
    const version = { storeId: shared.storeId, revision: shared.revision }
    const summaries = await Promise.all(candidates.map(async legacy => {
      const candidateId = randomUUID()
      let service: string
      try { service = normalizeAuthService(legacy.service) }
      catch { return undefined }
      if (!legacy.token) return undefined
      const verification = await verifyAuthIdentity(service, legacy.token, this.fetchFn)
      this.choices.set(candidateId, { legacy, service, ...(verification.kind === 'verified' ? { identity: verification.identity } : {}) })
      return {
        candidateId, service, sources: [legacy.source] as [LegacyAuthCandidate['source']],
        verification: verification.kind === 'verified' ? 'verified' as const : verification.kind === 'invalid' ? 'invalid' as const : 'unverified' as const,
        ...(verification.kind === 'verified' ? { identity: verification.identity } : {}),
      }
    }))
    // Recheck after network waits. The choices must never approve a superseded login.
    const latest = await this.session.refresh()
    if (latest.storeId !== version.storeId || latest.revision !== version.revision) throw new SharedAuthError('version_conflict')
    this.prepared = { version, shared, candidates: summaries.filter((item): item is NonNullable<typeof item> => item !== undefined) }
    return this.prepared
  }

  async select(candidateId: string): Promise<{ snapshot: PublicAuthSnapshot; cleanupPending: boolean }> {
    const candidate = this.choices.get(candidateId)
    if (!this.prepared || !candidate?.identity) throw new SharedAuthError('migration_required')
    const checked = await verifyAuthIdentity(candidate.service, candidate.legacy.token, this.fetchFn)
    if (checked.kind !== 'verified' || checked.identity.userId !== candidate.identity.userId) throw new SharedAuthError('migration_required')
    // signedOut/invalidated cannot import automatically. This method is an
    // explicit user selection; startup must never call it on its own.
    const snapshot = await this.session.commitLogin({ service: candidate.service, identity: candidate.identity, token: candidate.legacy.token }, this.prepared.version)
    const cleanupPending = await this.cleanup()
    return { snapshot, cleanupPending }
  }

  async useShared(): Promise<{ snapshot: PublicAuthSnapshot; cleanupPending: boolean }> {
    if (!this.prepared) throw new SharedAuthError('migration_required')
    const snapshot = await this.session.refresh()
    if (snapshot.storeId !== this.prepared.version.storeId || snapshot.revision !== this.prepared.version.revision) throw new SharedAuthError('version_conflict')
    // Keeping the shared tombstone is an explicit choice too. No token is copied.
    return { snapshot, cleanupPending: await this.cleanup() }
  }

  async retryCleanup(): Promise<boolean> { return this.cleanup() }

  private async cleanup(signal?: AbortSignal): Promise<boolean> {
    let pending = false
    for (const [id, choice] of this.choices) {
      assertActive(signal)
      try { await choice.legacy.clearIfUnchanged(); this.choices.delete(id) }
      catch { pending = true }
    }
    return pending
  }
}
