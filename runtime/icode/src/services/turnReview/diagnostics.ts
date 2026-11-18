import { logForDebugging } from '../../utils/debug.js'

/** Review diagnostics are best effort, including synchronous debug-file writes. */
export function logReviewDiagnostic(message: string, level: 'warn' | 'error'): void {
  try { logForDebugging(message, { level }) }
  catch { /* Storage diagnostics must not change tool results or poison the review queue. */ }
}
