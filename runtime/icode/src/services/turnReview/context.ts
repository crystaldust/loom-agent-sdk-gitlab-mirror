import { AsyncLocalStorage } from 'node:async_hooks'
import type { TurnReviewBinding } from './types.js'

const turnReviewContext = new AsyncLocalStorage<TurnReviewBinding | undefined>()

/** Bind input processing and its async hooks to their originating turn. */
export function runWithTurnReview<T>(binding: TurnReviewBinding | undefined, run: () => T): T {
  // An untracked invocation must not inherit an enclosing turn's binding.
  return turnReviewContext.run(binding ? { ...binding } : undefined, run)
}

export function currentTurnReview(): TurnReviewBinding | undefined {
  return turnReviewContext.getStore()
}
