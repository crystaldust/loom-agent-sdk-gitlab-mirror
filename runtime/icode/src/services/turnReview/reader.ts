import type { ReviewFileDetail, ReviewRef, ReviewProducerIdentity } from '@loom/host-protocol'
import { SessionChangesBudget } from '../sessionChanges/budget.js'
import { TurnReviewOpenError, TurnReviewStore } from './store.js'
import type { StoredTurn, TurnRecord } from './types.js'

const sameRef = (a: ReviewRef, b: ReviewRef) => a.scopeKey === b.scopeKey && a.snapshotId === b.snapshotId && a.revision === b.revision

/** Reads immutable archive data; lock acquisition and dead-owner recovery may write coordination metadata. */
export class TurnReviewReader {
  private readonly turns: Map<string, StoredTurn>
  readonly producer: ReviewProducerIdentity
  private closed = false

  constructor(private readonly store: TurnReviewStore) {
    this.turns = new Map(store.readTurns().map(turn => [turn.turnId, turn]))
    this.producer = store.producer
  }

  private turn(turnId: string): StoredTurn {
    if (this.closed) throw new Error('turn review reader closed')
    const turn = this.turns.get(turnId)
    if (!turn) throw new Error('unknown review turn')
    if (!turn.frozen) throw new Error('unfinished review turn cannot be read from archive')
    return turn
  }

  readTurn(turnId: string): TurnRecord | undefined {
    if (!this.turns.has(turnId)) return undefined
    const turn = this.turn(turnId)
    return structuredClone({ turnId, snapshot: turn.snapshot, files: turn.mutations.filter(mutation => mutation.changed).map(mutation => mutation.file), ...(turn.outcome ? { outcome: turn.outcome } : {}) })
  }

  findTurn(ref: ReviewRef): TurnRecord | undefined {
    for (const turn of this.turns.values()) if (sameRef(turn.snapshot.ref, ref)) return this.readTurn(turn.turnId)
    return undefined
  }

  readDetail(turnId: string, fileId: string): ReviewFileDetail {
    const stored = this.turn(turnId)
    const ref = stored.snapshot.ref
    const mutation = stored.mutations.find(item => item.file.fileId === fileId && item.changed)
    if (!mutation) throw new Error('unknown review file')
    const ids = [mutation.before, mutation.after].flatMap(side => side.content.state === 'available' ? [side.content.contentId] : [])
    const lease = this.store.openLease(stored.pool, ref.revision, ids)
    return structuredClone({ ref, fileId, rootId: mutation.file.rootId, path: mutation.file.path, ...(mutation.file.capturedIdentity ? { capturedIdentity: mutation.file.capturedIdentity } : {}), ...(mutation.file.oldPath ? { oldPath: mutation.file.oldPath } : {}), before: mutation.before.content, after: mutation.after.content, ...(mutation.before.mode !== undefined ? { beforeMode: mutation.before.mode } : {}), ...(mutation.after.mode !== undefined ? { afterMode: mutation.after.mode } : {}), leaseId: lease.leaseId })
  }

  readChunk(leaseId: string, contentId: string, offset: number, maxBytes = SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES) {
    if (this.closed) throw new Error('turn review reader closed')
    return this.store.readChunk(leaseId, contentId, offset, maxBytes)
  }

  releaseLease(leaseId: string): void { this.store.releaseLease(leaseId) }
  async dispose(): Promise<void> { if (!this.closed) { this.closed = true; this.store.close() } }
}

export function openTurnReviewReader(input: { sessionId: string; cwd: string; configDir: string }):
  { available: true; reader: TurnReviewReader } | { available: false; reason: string; code: 'BUSY' | 'STALE' | 'IO' } {
  let store: TurnReviewStore | undefined
  try {
    store = new TurnReviewStore(input, { readOnly: true })
    return { available: true, reader: new TurnReviewReader(store) }
  } catch (error) {
    store?.close()
    return { available: false, reason: error instanceof Error ? error.message : String(error), code: error instanceof TurnReviewOpenError ? error.code : 'IO' }
  }
}
