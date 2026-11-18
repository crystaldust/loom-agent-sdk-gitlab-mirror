import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { logReviewDiagnostic } from './diagnostics.js'
import type { MutationSide, TurnMutation, TurnReviewBinding, TurnReviewContinuation, TurnReviewService } from './types.js'

const continuations = new Set<TurnReviewContinuation>()
const closingServices = new WeakSet<TurnReviewService>()
export async function releaseReviewContinuations(service: TurnReviewService): Promise<void> {
  closingServices.add(service)
  await Promise.all([...continuations].filter(origin => origin.binding.service === service).map(origin => origin.release('cancelled')))
}

export function reserveReviewContinuation(binding: TurnReviewBinding | undefined): TurnReviewContinuation | undefined {
  if (!binding || closingServices.has(binding.service)) return
  const reservation = reserveReviewActivity(binding)
  const origin: TurnReviewContinuation = { binding, ready: reservation.then(() => undefined), release: async outcome => { try { await (await reservation)(outcome) } finally { continuations.delete(origin) } } }
  continuations.add(origin)
  return origin
}

export type ReviewCapture = { binding: TurnReviewBinding; mutation: Omit<TurnMutation, 'after'>; filePath: string; recorded: boolean }
/** Reservation happens before the first await, so parent completion cannot race initialization. */
export async function reserveReviewActivity(binding: TurnReviewBinding | undefined): Promise<(outcome: 'completed' | 'failed' | 'cancelled') => Promise<void>> {
  const token = `agent:${randomUUID()}`
  let released = false
  if (binding) {
    // A child can invoke captured writers before it releases this reservation.
    // Its failed/cancelled outcome cannot be treated like a proven read-only tool.
    try { await binding.service.prepareExecution(binding.turnId, token, 'captured') }
    catch (error) { reportReviewGap(binding, `agent_prepare: ${String(error)}`) }
  }
  return async outcome => {
    if (released || !binding) return
    released = true
    try { await binding.service.finishExecution(binding.turnId, token, outcome) }
    catch (error) { reportReviewGap(binding, `agent_finish: ${String(error)}`) }
  }
}
export function reportReviewGap(binding: TurnReviewBinding | undefined, reason: string): void {
  if (!binding) return
  logReviewDiagnostic(`Turn review coverage gap: ${reason}`, 'warn')
  try { binding.service.markGap(binding.turnId, reason) }
  catch (error) { logReviewDiagnostic(`Turn review gap recording failed: ${String(error)}`, 'error') }
}

/** Called immediately before the actual writer, using the validated raw read (never re-encoded text). */
export function beginReviewCapture(binding: TurnReviewBinding | undefined, filePath: string, toolUseId: string, exists: boolean, rawBytes: Uint8Array | undefined): ReviewCapture | undefined {
  if (!binding) return undefined
  try {
    const before: MutationSide = !exists ? { exists: false } : rawBytes === undefined
      ? { exists: 'unknown', reason: 'raw_baseline_missing' }
      : { exists: true, bytes: Buffer.from(rawBytes), mode: statSync(filePath).mode }
    if (before.exists === 'unknown') reportReviewGap(binding, before.reason)
    return { binding, filePath, recorded: false, mutation: { turnId: binding.turnId, toolUseId, ...binding.service.identifyPath(filePath), before } }
  } catch (error) { reportReviewGap(binding, `capture_before: ${String(error)}`); return undefined }
}

/** Register writer-owned bytes in the same synchronous segment, before any asynchronous observer. */
export function completeReviewCapture(capture: ReviewCapture | undefined, bytes: Uint8Array): void {
  if (!capture || capture.recorded) return
  try {
    if (capture.mutation.capturedIdentity && JSON.stringify(capture.binding.service.identifyPath(capture.filePath).capturedIdentity) !== JSON.stringify(capture.mutation.capturedIdentity)) throw new Error('external capture path identity changed during write')
    capture.binding.service.recordMutation({ ...capture.mutation, after: { exists: true, bytes, mode: statSync(capture.filePath).mode } })
    capture.recorded = true
  } catch (error) { reportReviewGap(capture.binding, `capture_after: ${String(error)}`); failReviewCapture(capture) }
}
export function failReviewCapture(capture: ReviewCapture | undefined): void {
  if (!capture || capture.recorded) return
  capture.recorded = true
  try { capture.binding.service.recordMutation({ ...capture.mutation, after: { exists: 'unknown', reason: 'writer_failed_after_image_unproven' } }) }
  catch (error) { reportReviewGap(capture.binding, `capture_failed: ${String(error)}`) }
}
