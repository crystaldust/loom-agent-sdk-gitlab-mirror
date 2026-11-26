import { afterEach, expect, it, vi } from 'vitest'
import { RunBudget } from '../../examples/electron/run-budget.js'

afterEach(() => vi.useRealTimers())

it('charges active time only and expires once after interaction resumes', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const expire = vi.fn()
  const budget = new RunBudget(300_000, expire)
  vi.advanceTimersByTime(100_000)
  budget.pause()
  budget.pause()
  vi.advanceTimersByTime(300_000)
  expect(expire).not.toHaveBeenCalled()
  budget.resume()
  vi.advanceTimersByTime(199_999)
  expect(budget.exceeded).toBe(false)
  vi.advanceTimersByTime(1)
  expect(budget.exceeded).toBe(true)
  budget.resume()
  vi.advanceTimersByTime(300_000)
  expect(expire).toHaveBeenCalledOnce()
})

it('clears a finished budget while paused and stays finished', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const expire = vi.fn()
  const budget = new RunBudget(300_000, expire)
  budget.pause()
  budget.finish()
  budget.resume()
  vi.advanceTimersByTime(300_000)
  expect(expire).not.toHaveBeenCalled()
})
