import type { ReviewContent, ReviewFile, ReviewFileDetail, ReviewSnapshot, ReviewRef, ReviewProducerIdentity, ReviewCapturedIdentity } from '@loom/host-protocol'

export type MutationSide = { exists: false } | { exists: true; bytes: Uint8Array; mode: number } | { exists: 'unknown'; reason: string }
export type TurnOutcome = 'completed' | 'failed' | 'cancelled' | 'timeout' | 'interrupted'
export type MutationIdentity = { rootId: string; fileId: string; path: string; capturedIdentity?: ReviewCapturedIdentity }
export type TurnMutation = MutationIdentity & {
  turnId: string
  toolUseId: string
  before: MutationSide
  after: MutationSide
  /** A proven move includes the overwritten destination as a separate mutation. */
  oldPath?: string
}
export type StoredSide = { content: ReviewContent; mode?: number }
export type StoredMutation = {
  file: ReviewFile
  before: StoredSide
  after: StoredSide
  chain: { toolUseId: string; path: string; before: string; after: string }[]
  /** Preserve chain continuity even for a net-zero intermediate state. */
  changed: boolean
}
export type TurnRecord = {
  turnId: string
  snapshot: ReviewSnapshot
  files: ReviewFile[]
  outcome?: TurnOutcome
}
export type StoredTurn = {
  turnId: string
  snapshot: ReviewSnapshot
  mutations: StoredMutation[]
  executions: string[]
  outcome?: TurnOutcome
  frozen: boolean
  pool: 'active' | 'history'
}
export type TurnReviewBinding = { service: TurnReviewService; turnId: string }
/** Process-local reservation; never serialize into task state or transport. */
export type TurnReviewContinuation = { binding: TurnReviewBinding; ready: Promise<void>; release(outcome: 'completed' | 'failed' | 'cancelled'): Promise<void> }
export interface TurnReviewService {
  readonly producer: ReviewProducerIdentity
  subscribe(listener: (record: TurnRecord & { pendingExecutions: number; active: boolean }) => void): () => void
  findTurn(ref: ReviewRef): TurnRecord | undefined
  beginTurn(turnId: string): void
  recordMutation(mutation: TurnMutation): void
  markGap(turnId: string, reason: string): void
  finishTurn(turnId: string, outcome: TurnOutcome): Promise<void>
  readTurn(turnId: string): TurnRecord | undefined
  identifyPath(filePath: string): MutationIdentity
  prepareExecution(turnId: string, toolUseId: string, tracking: 'captured' | 'readOnly' | 'untracked'): Promise<void>
  finishExecution(turnId: string, toolUseId: string, outcome: 'completed' | 'failed' | 'cancelled'): Promise<void>
  readDetail(turnId: string, fileId: string): ReviewFileDetail
  readChunk(leaseId: string, contentId: string, offset: number, maxBytes?: number): { contentId: string; base64: string; totalBytes: number; nextOffset: number | null }
  releaseLease(leaseId: string): void
  flush(): Promise<void>
  dispose(): Promise<void>
}
