import { realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { ReviewEnvelopeSchema, ReviewRefSchema, ReviewFilesRequestSchema, SessionChangesBudget, type ReviewFailure, type ReviewRef, type ReviewResult, type TurnReviewUpdated, type ReviewWriterState } from '@loom/host-protocol'
import { openTurnReview } from '../services/turnReview/service.js'
import { openTurnReviewReader } from '../services/turnReview/reader.js'
import type { TurnReviewReader } from '../services/turnReview/reader.js'
import { releaseReviewContinuations } from '../services/turnReview/capture.js'
import type { TurnOutcome, TurnReviewBinding, TurnReviewService } from '../services/turnReview/types.js'

const nonempty = z.string().min(1)
const negotiateSchema = z.object({ subtype: z.literal('review_negotiate'), capability: z.literal('turn-review-v1'), sessionId: nonempty, bindingId: nonempty, cwd: nonempty }).strict()
const fixedSchema = z.object({ ref: z.unknown(), fileId: nonempty.optional(), leaseId: nonempty.optional(), contentId: nonempty.optional(), offset: z.number().int().nonnegative().optional() }).strict()
const sameRef = (a: ReviewRef, b: ReviewRef) => a.scopeKey === b.scopeKey && a.snapshotId === b.snapshotId && a.revision === b.revision
const failure = (code: ReviewFailure['code'], message: string): ReviewResult<never> => ({ ok: false, error: { code, message } })
function parse<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (parsed.success === false) throw new Error(`invalid request: ${parsed.error.message}`)
  return parsed.data
}

/** Permanent print control channel. The host identity, never the CLI UUID, owns history. */
export class TurnReviewControl {
  private service?: TurnReviewService | TurnReviewReader
  private binding?: { sessionId: string; bindingId: string }
  private turns = new Set<string>()
  private leases = new Map<string, { ref: ReviewRef; contentIds: Set<string> }>()
  private cursors = new Map<string, { ref: ReviewRef; offset: number }>()
  private closed = false
  constructor(private readonly options: { cwd: string; configDir: string; emit: (event: TurnReviewUpdated | ReviewWriterState) => void; unsupported?: boolean; readOnly?: boolean }) {}

  beginTurn(turnId: string): TurnReviewBinding | undefined {
    if (!this.service || this.closed || this.options.readOnly) return
    const service = this.service as TurnReviewService
    service.beginTurn(turnId); this.turns.add(turnId)
    return { service, turnId }
  }
  async finishTurn(turnId: string, outcome: TurnOutcome) { if (!this.options.readOnly) await (this.service as TurnReviewService | undefined)?.finishTurn(turnId, outcome) }
  async finishActive(outcome: TurnOutcome) {
    if (this.options.readOnly) return
    const service = this.service as TurnReviewService | undefined
    for (const turnId of this.turns) if (service?.readTurn(turnId)?.snapshot.status === 'updating') await service.finishTurn(turnId, outcome)
  }

  async handle(request: Record<string, unknown>): Promise<ReviewResult<unknown>> {
    try {
      if (this.closed || this.options.unsupported) return failure('UNSUPPORTED', 'turn-review-v1 is not supported')
      if (request.subtype === 'review_negotiate') {
        const input = parse(negotiateSchema, request)
        if (realpathSync(input.cwd) !== realpathSync(this.options.cwd)) return failure('DENIED', 'review cwd differs from process cwd')
        if (this.binding) return this.binding.sessionId === input.sessionId && this.binding.bindingId === input.bindingId ? { ok: true, value: { capability: 'turn-review-v1', producer: this.service!.producer } } : failure('STALE', 'review binding already negotiated')
        const opened = this.options.readOnly
          ? openTurnReviewReader({ sessionId: input.sessionId, cwd: this.options.cwd, configDir: this.options.configDir })
          : openTurnReview({ sessionId: input.sessionId, cwd: this.options.cwd, configDir: this.options.configDir })
        if (opened.available === false) return failure('code' in opened ? opened.code : 'IO', opened.reason)
        this.service = 'reader' in opened ? opened.reader : opened.service
        this.binding = { sessionId: input.sessionId, bindingId: input.bindingId }
        if (!this.options.readOnly) (this.service as TurnReviewService).subscribe(record => {
          const common = { ...this.binding!, turnId: record.turnId, revision: record.snapshot.ref.revision, ref: record.snapshot.ref }
          this.options.emit({ type: 'turn_review_updated', ...common })
          this.options.emit({ type: 'review_writer_state', ...common, pendingExecutions: record.pendingExecutions, active: record.active })
        })
        return { ok: true, value: { capability: 'turn-review-v1', producer: this.service.producer } }
      }
      if (!this.binding || !this.service) return failure('UNSUPPORTED', 'negotiate turn-review-v1 first')
      const { subtype, ...rawEnvelope } = request
      const envelope = parse(ReviewEnvelopeSchema, rawEnvelope)
      if (envelope.owner.kind !== 'session' || envelope.owner.sessionId !== this.binding.sessionId) return failure('DENIED', 'review owner mismatch')
      if (envelope.bindingId !== this.binding.bindingId) return failure('STALE', 'review binding changed')
      if (subtype === 'review_read_turn') {
        const input = parse(z.object({ turnId: nonempty }).strict(), envelope.value)
        const record = this.service.readTurn(input.turnId)
        return record ? { ok: true, value: record.snapshot } : failure('STALE', 'unknown review turn')
      }
      const input = subtype === 'review_list_files' ? parse(ReviewFilesRequestSchema, envelope.value) : parse(fixedSchema, envelope.value)
      const ref = parse(ReviewRefSchema, input.ref)
      // Lease release must remain possible after revision changes.
      if (subtype === 'review_release_lease') {
        const leaseId = (input as z.infer<typeof fixedSchema>).leaseId
        if (!leaseId) return failure('DENIED', 'leaseId is required')
        const lease = this.leases.get(leaseId)
        if (lease && !sameRef(lease.ref, ref)) return failure('STALE', 'lease snapshot changed')
        this.service.releaseLease(leaseId); this.leases.delete(leaseId)
        return { ok: true, value: null }
      }
      // Issued leases pin both sides across metadata revisions. Owner/binding
      // were checked above; the recorded full ref and content set authorize
      // this read, and the store still enforces expiry and object integrity.
      const fixed = input as z.infer<typeof fixedSchema>
      if (subtype === 'review_read_content') {
        if (!fixed.leaseId || !fixed.contentId || fixed.offset === undefined) return failure('DENIED', 'leaseId, contentId and offset are required')
        const lease = this.leases.get(fixed.leaseId)
        if (!lease) return failure('EXPIRED', 'unknown review lease')
        if (!sameRef(lease.ref, ref) || !lease.contentIds.has(fixed.contentId)) return failure('DENIED', 'content does not belong to this detail lease')
        return { ok: true, value: { ...this.service.readChunk(fixed.leaseId, fixed.contentId, fixed.offset), offset: fixed.offset } }
      }
      const turn = this.service.findTurn(ref)
      if (!turn) return failure('STALE', 'review snapshot changed')
      if (subtype === 'review_list_files') {
        const pageInput = parse(ReviewFilesRequestSchema, envelope.value)
        const cursor = pageInput.cursor && this.cursors.get(pageInput.cursor.cursorId)
        if (pageInput.cursor && (!cursor || !sameRef(cursor.ref, ref))) return failure('STALE', 'unknown review cursor')
        const offset = cursor?.offset ?? 0
        const files = turn.files.slice(offset, offset + (pageInput.limit ?? 200))
        const page: { ref: ReviewRef; files: typeof files; omittedFileCount: number; nextCursor?: { ref: ReviewRef; cursorId: string } } = { ref, files, omittedFileCount: turn.snapshot.omittedFileCount }
        // Leave room for the fixed envelope and cursor metadata.
        while (Buffer.byteLength(JSON.stringify(page)) > SessionChangesBudget.MAX_SUMMARY_METADATA_BYTES - 1024 && files.length) files.pop()
        if (!files.length && turn.files.length > offset) return failure('BUDGET', 'review file metadata exceeds page budget')
        if (offset + files.length < turn.files.length) {
          const cursorId = randomUUID(); this.cursors.set(cursorId, { ref, offset: offset + files.length }); page.nextCursor = { ref, cursorId }
        }
        return { ok: true, value: page }
      }
      if (subtype === 'review_read_detail') {
        if (!fixed.fileId) return failure('DENIED', 'fileId is required')
        const detail = this.service.readDetail(turn.turnId, fixed.fileId)
        this.leases.set(detail.leaseId, { ref, contentIds: new Set([detail.before, detail.after].flatMap(side => side.state === 'available' ? [side.contentId] : [])) })
        return { ok: true, value: detail }
      }
      return failure('UNSUPPORTED', 'unknown review control method')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return failure(/budget/i.test(message) ? 'BUDGET' : /expired|lease/i.test(message) ? 'EXPIRED' : /invalid request/.test(message) ? 'DENIED' : 'IO', message)
    }
  }
  async dispose() {
    if (this.closed) return
    this.closed = true
    if (this.service && !this.options.readOnly) await releaseReviewContinuations(this.service as TurnReviewService)
    await this.finishActive('interrupted')
    for (const leaseId of this.leases.keys()) this.service?.releaseLease(leaseId)
    this.leases.clear(); this.cursors.clear(); await this.service?.dispose()
  }
}
