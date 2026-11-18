import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { getRateLimitErrorMessage, isRateLimitErrorMessage } from './rateLimitMessages.js'
import { LOOM_PRODUCT_NAME } from '../constants/product.js'

describe('rate limit message classification', () => {
  const originalApiKey = process.env.LOOM_API_API_KEY
  beforeAll(() => { process.env.LOOM_API_API_KEY = 'test-rate-limit-key' })
  afterAll(() => {
    if (originalApiKey === undefined) delete process.env.LOOM_API_API_KEY
    else process.env.LOOM_API_API_KEY = originalApiKey
  })
  it.each([
    "You've used Array.map correctly; it returns a new array.",
    "You're close to solving this bug.",
    "You've hit your breakpoint; inspect the stack.",
    "You've used 80% of your disk space.",
    "You've hit your session limit in this example, not in the current request.",
    "You're out of extra usage is the text shown by the example.",
    "You've used 80% of your weekly limit\nThis is an example message.",
  ])('keeps ordinary assistant text: %s', text => {
    expect(isRateLimitErrorMessage(text)).toBe(false)
  })

  it.each([
    "You've hit your session limit",
    "You've hit your weekly limit · resets 9pm (Asia/Shanghai)",
    "You've hit your Sonnet limit",
    "You've hit your Opus limit",
    "You've hit your usage limit",
    "You've hit your limit",
    "You've used 80% of your weekly limit",
    `You've used 80% of your session limit · resets 9pm · /upgrade to keep using ${LOOM_PRODUCT_NAME}`,
    "You're close to your extra usage spending limit",
    "You're out of extra usage · resets Sep 18 at 9pm",
    "You're now using extra usage · Your weekly limit resets 9pm",
    "You've hit your limit. If you have feedback about this limit, post in #briarpatch-cc. You can reset your limits with /reset-limits",
  ])('recognizes generated limit messages: %s', text => {
    expect(isRateLimitErrorMessage(text)).toBe(true)
  })

  it.each(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const)(
    'recognizes the production error producer: %s', rateLimitType => {
      const message = getRateLimitErrorMessage({ status: 'rejected', rateLimitType }, 'test-model')
      expect(message).not.toBeNull()
      expect(isRateLimitErrorMessage(message!)).toBe(true)
    },
  )
})
