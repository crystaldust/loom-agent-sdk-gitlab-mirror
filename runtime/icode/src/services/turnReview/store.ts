import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ReviewProducerIdentitySchema, ReviewContentSchema, ReviewFileSchema, ReviewSnapshotSchema, type ReviewProducerIdentity, type ReviewContent, type ReviewFile, type ReviewSnapshot } from '@loom/host-protocol'
import { buildSessionKey, openSessionChangesStore, sessionKeyDigest, StoreError, type ContentLease, type SessionChangesStore } from '../sessionChanges/store.js'
import { SessionChangesBudget } from '../sessionChanges/budget.js'
import { logReviewDiagnostic } from './diagnostics.js'
import type { StoredTurn } from './types.js'

// Kernel uses Zod 4 while the protocol package uses Zod 3; validate at its own boundary.
function protocolSchema<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { path: (string | number)[]; message: string }[] } } }) {
  return z.unknown().transform((value, ctx): T => {
    const parsed = schema.safeParse(value)
    if (parsed.success === true) return parsed.data
    for (const issue of parsed.error.issues) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
    return z.NEVER
  })
}
const contentSchema = protocolSchema<ReviewContent>(ReviewContentSchema)
const fileSchema = protocolSchema<ReviewFile>(ReviewFileSchema)
const snapshotSchema = protocolSchema<ReviewSnapshot>(ReviewSnapshotSchema)
const sideSchema = z.object({ content: contentSchema, mode: z.number().int().nonnegative().optional() }).strict().superRefine((side, ctx) => {
  if (side.content.state === 'available' && side.content.contentId !== side.content.sha256) {
    ctx.addIssue({ code: 'custom', path: ['content', 'contentId'], message: 'contentId must equal the SHA-256 object address' })
  }
})
const turnSchema = z.object({
  turnId: z.string().min(1), snapshot: snapshotSchema,
  mutations: z.array(z.object({ file: fileSchema, before: sideSchema, after: sideSchema, chain: z.array(z.object({ toolUseId: z.string().min(1), path: z.string().min(1), before: z.string().min(1), after: z.string().min(1) }).strict()).min(1), changed: z.boolean() }).strict()).max(SessionChangesBudget.MAX_TRACKED_FILES),
  executions: z.array(z.string().min(1)), outcome: z.enum(['completed', 'failed', 'cancelled', 'timeout', 'interrupted']).optional(),
  frozen: z.boolean(), pool: z.enum(['active', 'history']),
}).strict()
const producerSchema = protocolSchema<ReviewProducerIdentity>(ReviewProducerIdentitySchema)
const manifestSchema = z.object({ version: z.literal(1), sessionKey: z.string().min(1), producer: producerSchema.optional(), turns: z.array(turnSchema) }).strict()
export const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export class TurnReviewOpenError extends Error {
  constructor(readonly code: 'BUSY' | 'STALE' | 'IO', message: string) { super(message) }
}

/** Publish complete marker bytes atomically; never overwrite a corrupt existing marker. */
function environmentIdentity(domain: string, readOnly = false): string {
  if (!readOnly) mkdirSync(domain, { recursive: true })
  const path = join(domain, 'environment.json')
  if (!existsSync(path)) {
    if (readOnly) throw new Error('turn review environment identity missing')
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, environmentId: randomUUID() }), { flag: 'wx', mode: 0o600 })
      try { linkSync(temp, path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    } finally { try { unlinkSync(temp) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error } }
  }
  return z.object({ version: z.literal(1), environmentId: z.string().uuid() }).strict().parse(JSON.parse(readFileSync(path, 'utf8'))).environmentId
}

/** Separate turn index; object/chunk/lock machinery is shared without session baseline semantics. */
export class TurnReviewStore {
  private readonly pools: { active: SessionChangesStore; history: SessionChangesStore }
  private readonly manifestPath: string
  private turns: StoredTurn[]
  private closed = false
  private readonly readOnly: boolean
  private readonly leases = new Map<string, { lease: ContentLease; pool: 'active' | 'history'; sizes: Map<string, number> }>()
  // One backing lease per pool handles object retention/chunk validation. Logical
  // detail leases are accounted below using actual bytes, not legacy estimates.
  private readonly backingLeases = new Map<'active' | 'history', ContentLease>()
  readonly sessionKey: string
  readonly producer: ReviewProducerIdentity
  constructor(input: { sessionId: string; cwd: string; configDir: string }, options: { readOnly?: boolean } = {}) {
    this.readOnly = options.readOnly === true
    this.sessionKey = buildSessionKey(input.sessionId, input.cwd)
    const domain = join(input.configDir, 'turn-review-v1', sessionKeyDigest(this.sessionKey))
    this.manifestPath = join(domain, 'manifest.json')
    if (this.readOnly && !existsSync(this.manifestPath)) throw new TurnReviewOpenError('STALE', 'turn review archive missing')
    const environmentId = environmentIdentity(join(input.configDir, 'turn-review-v1'), this.readOnly)
    if (!this.readOnly) mkdirSync(domain, { recursive: true })
    const active = openSessionChangesStore({ ...input, configDir: join(domain, 'active') }, options)
    if (active.available === false) throw new TurnReviewOpenError(active.code === 'store_in_use' ? 'BUSY' : 'IO', active.reason)
    const history = openSessionChangesStore({ ...input, configDir: join(domain, 'history') }, options)
    if (history.available === false) { active.store.releaseLock(); throw new TurnReviewOpenError(history.code === 'store_in_use' ? 'BUSY' : 'IO', history.reason) }
    this.pools = { active: active.store, history: history.store }
    try {
      const manifest = existsSync(this.manifestPath)
        ? manifestSchema.parse(JSON.parse(readFileSync(this.manifestPath, 'utf8')))
        : { sessionKey: this.sessionKey, turns: [], producer: undefined }
      if (this.readOnly && !existsSync(this.manifestPath)) throw new TurnReviewOpenError('STALE', 'turn review archive missing')
      if (manifest.sessionKey !== this.sessionKey) throw new Error('turn review session identity mismatch')
      if (manifest.producer && manifest.producer.environmentId !== environmentId) throw new Error('turn review environment identity mismatch')
      if (this.readOnly && !manifest.producer) throw new Error('turn review producer identity missing')
      this.producer = manifest.producer ?? { version: 1, environmentId, storeId: randomUUID() }
      this.turns = manifest.turns as StoredTurn[]
      if (new Set(this.turns.map(turn => turn.turnId)).size !== this.turns.length) throw new Error('duplicate turn review identity')
      // Frozen turns can share large objects. Validate each pool's object once,
      // but still check every reference against the verified physical length.
      const verifiedSizes = new Map<string, number>()
      for (const turn of this.turns) {
        if (turn.snapshot.ref.scopeKey !== `${this.sessionKey}:turn:${turn.turnId}`) throw new Error('turn review scope identity mismatch')
        for (const mutation of turn.mutations) if (mutation.file.capturedIdentity && JSON.stringify(mutation.file.capturedIdentity.producer) !== JSON.stringify(this.producer)) throw new Error('turn review captured producer identity mismatch')
        for (const mutation of turn.mutations) for (const side of [mutation.before, mutation.after]) {
          if (side.content.state !== 'available') continue
          const key = `${turn.pool}:${side.content.contentId}`
          if (!verifiedSizes.has(key)) {
            const bytes = this.pools[turn.pool].getObject(side.content.contentId)
            if (!bytes || hashBytes(bytes) !== side.content.sha256) throw new Error('turn review content missing or corrupt')
            verifiedSizes.set(key, bytes.length)
          }
          if (verifiedSizes.get(key) !== side.content.bytes) throw new Error('turn review content length mismatch')
        }
      }
    } catch (error) { this.close(); throw error }
  }
  readTurns(): StoredTurn[] { return structuredClone(this.turns) }
  put(bytes: Uint8Array) { if (this.readOnly) throw new Error('turn review archive is read only'); return this.pools.active.putObject(bytes) }
  get(pool: 'active' | 'history', id: string) { return this.pools[pool].getObject(id) }
  /** Reserve an entire fixed snapshot before publishing any history reference. */
  freeze(turn: StoredTurn): void {
    if (this.readOnly) throw new Error('turn review archive is read only')
    const contents = new Map<string, Uint8Array>()
    for (const mutation of turn.mutations) for (const side of [mutation.before, mutation.after]) {
      if (side.content.state !== 'available') continue
      const bytes = this.pools.active.getObject(side.content.contentId)
      if (!bytes) throw new Error('active content missing during freeze')
      contents.set(side.content.contentId, bytes)
    }
    const retained = this.historyReferences()
    for (const [id, bytes] of contents) retained.set(id, bytes.length)
    if ([...retained.values()].reduce((sum, size) => sum + size, 0) > SessionChangesBudget.MAX_HISTORY_BYTES) throw new Error('history_budget')
    for (const bytes of contents.values()) this.pools.history.putObject(bytes)
    turn.pool = 'history'
  }
  commit(turns: StoredTurn[]): void {
    if (this.readOnly) throw new Error('turn review archive is read only')
    if (this.closed) throw new Error('turn review store closed')
    try {
      const manifest = manifestSchema.parse({ version: 1, sessionKey: this.sessionKey, producer: this.producer, turns })
      // Final admission also protects a retry after a failed publication: its
      // candidate must not bypass leases acquired since the earlier freeze.
      const retained = this.historyReferences(turns)
      if ([...retained.values()].reduce((sum, size) => sum + size, 0) > SessionChangesBudget.MAX_HISTORY_BYTES) throw new StoreError('history_budget', 'budget_exceeded')
      const temp = `${this.manifestPath}.${randomUUID()}.tmp`
      writeFileSync(temp, JSON.stringify(manifest))
      renameSync(temp, this.manifestPath)
    } catch (error) {
      // freeze may have copied objects, but none of its new references were
      // published. Keep the last committed history and valid backing leases.
      try { this.collectPool('history') }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'turn review publication and candidate cleanup failed') }
      throw error
    }
    this.turns = structuredClone(turns)
    // The authoritative manifest is committed. Auxiliary reachability/GC failure
    // must not make the service roll back references whose old objects may be gone.
    for (const pool of ['active', 'history'] as const) {
      try { this.collectPool(pool) }
      catch (error) { logReviewDiagnostic(`Turn review ${pool} maintenance deferred: ${error instanceof Error ? error.message : String(error)}`, 'warn') }
    }
  }
  private collectPool(pool: 'active' | 'history'): void {
    // Reconcile from committed turns before every GC, including failed-candidate
    // cleanup: a previous maintenance attempt may have left this index stale.
    this.pools[pool].commitManifest(previous => ({ ...previous, files: this.turns.filter(turn => turn.pool === pool).flatMap(turn => turn.mutations.flatMap(mutation => [mutation.before, mutation.after].flatMap(side => side.content.state === 'available' ? [{
      fileId: `${turn.turnId}:${mutation.file.fileId}:${side.content.contentId}`, filePath: mutation.file.path,
      baseline: { exists: true as const, contentId: side.content.contentId, totalBytes: side.content.bytes },
      toolUseId: mutation.chain[0]!.toolUseId, capturedAt: 0,
    }] : []))) }))
    this.pools[pool].collectGarbage()
  }
  private pruneLeases() {
    const now = Date.now()
    for (const [id, { lease }] of this.leases) if (lease.expiresAt <= now) this.leases.delete(id)
    this.syncBackingLeases()
  }
  private syncBackingLeases() {
    for (const pool of ['active', 'history'] as const) {
      const logical = [...this.leases.values()].filter(entry => entry.pool === pool)
      if (logical.length === 0) {
        const backing = this.backingLeases.get(pool)
        if (backing) this.pools[pool].releaseLease(backing.leaseId)
        this.backingLeases.delete(pool)
        continue
      }
      let backing = this.backingLeases.get(pool)
      if (!backing) {
        backing = this.pools[pool].openLease(0, [])
        this.backingLeases.set(pool, backing)
      }
      backing.contentIds = new Set(logical.flatMap(entry => [...entry.lease.contentIds]))
      backing.expiresAt = logical.reduce((latest, entry) => Math.max(latest, entry.lease.expiresAt), 0)
    }
  }
  private historyReferences(turns: StoredTurn[] = this.turns): Map<string, number> {
    this.pruneLeases()
    const retained = new Map<string, number>()
    for (const turn of turns.filter(item => item.pool === 'history')) for (const mutation of turn.mutations) for (const side of [mutation.before, mutation.after]) {
      if (side.content.state === 'available') retained.set(side.content.contentId, side.content.bytes)
    }
    for (const entry of this.leases.values()) for (const [id, bytes] of entry.sizes) retained.set(id, bytes)
    return retained
  }
  openLease(pool: 'active' | 'history', revision: number, contentIds: string[]) {
    const retained = this.historyReferences()
    const sizes = new Map<string, number>()
    for (const id of contentIds) {
      const bytes = this.pools[pool].getObject(id)
      if (!bytes) throw new StoreError('turn review content missing', 'object_missing')
      sizes.set(id, bytes.length)
      retained.set(id, bytes.length)
    }
    if ([...retained.values()].reduce((sum, size) => sum + size, 0) > SessionChangesBudget.MAX_HISTORY_BYTES) throw new StoreError('history_budget', 'budget_exceeded')
    const lease: ContentLease = { leaseId: `trl-${randomUUID()}`, sessionKey: this.sessionKey, revision, contentIds: new Set(contentIds), expiresAt: Date.now() + SessionChangesBudget.LEASE_TIMEOUT_MS }
    this.leases.set(lease.leaseId, { lease, pool, sizes })
    try { this.syncBackingLeases() }
    catch (error) { this.leases.delete(lease.leaseId); throw error }
    return structuredClone(lease)
  }
  readChunk(leaseId: string, contentId: string, offset: number, maxBytes: number) {
    this.pruneLeases()
    const entry = this.leases.get(leaseId)
    if (!entry) throw new StoreError('turn review lease expired or unknown', 'lease_unknown')
    if (!entry.lease.contentIds.has(contentId)) throw new StoreError('content not in turn review lease', 'cross_lease_content')
    return this.pools[entry.pool].readChunk(this.backingLeases.get(entry.pool)!, contentId, offset, maxBytes)
  }
  // GC remains at commit boundaries: a writer may have put candidate bytes while
  // awaiting diff, so a reader releasing its lease must not collect those bytes.
  releaseLease(leaseId: string) { this.leases.delete(leaseId); this.pruneLeases() }
  close() { if (!this.closed) { this.closed = true; for (const pool of Object.values(this.pools)) pool.releaseLock() } }
}
