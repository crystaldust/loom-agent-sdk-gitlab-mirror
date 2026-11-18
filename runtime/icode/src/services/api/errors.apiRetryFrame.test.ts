import { describe, expect, it } from 'bun:test'
import { APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk'

import { toSdkApiRetryFrame } from './errors.js'

/**
 * wire 契约钉死（spec 2026-07-28 §5.4 / review 2026-07-28）：api_retry 帧的
 * 五个字段名与取值是 appServerNormalizer → translator → webview derivePhase
 * 整条链的输入形状。此前只有 watchdogRetryNotice.test.ts 的文本正则守着
 * QueryEngine 分支存在性，字段名 typo（如 retry_delay_ms → retryDelayMs）
 * 正则照样命中——本测试以行为断言补上这半边。
 */
describe('toSdkApiRetryFrame', () => {
  const base = {
    retryAttempt: 1,
    maxRetries: 1,
    retryInMs: 0,
    uuid: 'u-1',
  }

  it('看门狗超时帧：status 缺失 → error_status null + error unknown', () => {
    const frame = toSdkApiRetryFrame(
      { ...base, error: new APIConnectionTimeoutError({ message: 'Stream idle timeout - re-sending as stream' }) },
      's-1',
    )
    expect(frame).toEqual({
      type: 'system',
      subtype: 'api_retry',
      attempt: 1,
      max_retries: 1,
      retry_delay_ms: 0,
      error_status: null,
      error: 'unknown',
      session_id: 's-1',
      uuid: 'u-1',
    })
  })

  it('带 status 的 API 错误按 categorize 分类且 status 透传', () => {
    const err = new APIError(529, undefined, 'overloaded', new Headers())
    const frame = toSdkApiRetryFrame(
      { ...base, retryAttempt: 2, maxRetries: 5, retryInMs: 3000, error: err },
      's-2',
    )
    expect(frame.attempt).toBe(2)
    expect(frame.max_retries).toBe(5)
    expect(frame.retry_delay_ms).toBe(3000)
    expect(frame.error_status).toBe(529)
    expect(frame.error).toBe('rate_limit')
  })
})
