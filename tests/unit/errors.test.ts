import { describe, expect, it } from 'vitest'
import {
  AgentSdkError,
  isRetryableErrorCode,
  mapRuntimeErrorCode,
  scrubDetailsRecord,
} from '../../src/errors.js'
import type { AgentErrorCode } from '../../src/types.js'

const ALL_ERROR_CODES: AgentErrorCode[] = [
  'invalid_config',
  'runtime_unavailable',
  'protocol_mismatch',
  'domain_knowledge_unavailable',
  'skills_unavailable',
  'session_busy',
  'session_closed',
  'session_not_found',
  'session_recovery_failed',
  'session_persistence_failed',
  'model_auth_error',
  'model_rate_limited',
  'model_timeout',
  'model_request_error',
  'context_length_exceeded',
  'content_filtered',
  'max_output_tokens_exceeded',
  'stream_repetition_detected',
  'stream_interrupted',
  'tool_execution_error',
  'invalid_result_submission',
  'runtime_crashed',
]

describe('private bridge error mapping', () => {
  it('preserves all 22 explicit SDK error codes before inspecting diagnostic text', () => {
    for (const code of ALL_ERROR_CODES) {
      expect(mapRuntimeErrorCode(code, 'Rejected with code 500 or 401')).toBe(code)
    }
    expect(ALL_ERROR_CODES).toHaveLength(22)
  })

  it('maps backend validation and unavailable protocol routes without treating them as model failures', () => {
    expect(mapRuntimeErrorCode('invalid_params', 'Invalid field cwd')).toBe('invalid_config')
    expect(mapRuntimeErrorCode('not_initialized', 'Initialize first')).toBe('protocol_mismatch')
    expect(mapRuntimeErrorCode('unknown_method', 'Unsupported method')).toBe('protocol_mismatch')
    expect(mapRuntimeErrorCode('unknown_thread', 'Missing thread')).toBe('protocol_mismatch')
  })

  it('maps context limit, refusal, max_output_tokens, and repetition errors accurately instead of runtime_crashed', () => {
    expect(mapRuntimeErrorCode(undefined, 'Prompt is too long')).toBe('context_length_exceeded')
    expect(mapRuntimeErrorCode('invalid_request', 'API Error: 400 prompt is too long: 150000 tokens > 128000 maximum')).toBe('context_length_exceeded')
    expect(mapRuntimeErrorCode('context_limit_blocking', 'Context exceeded blocking limit')).toBe('context_length_exceeded')
    expect(mapRuntimeErrorCode(undefined, 'HTTP 413 Request Entity Too Large')).toBe('context_length_exceeded')
    expect(mapRuntimeErrorCode('refusal', 'Output blocked by safety policy')).toBe('content_filtered')
    expect(mapRuntimeErrorCode(undefined, 'content_filter triggered')).toBe('content_filtered')
    expect(mapRuntimeErrorCode('max_output_tokens', 'Response truncated at maxOutputTokens')).toBe('max_output_tokens_exceeded')
    expect(mapRuntimeErrorCode('repetition_loop', 'Detected repeated streaming tokens')).toBe('stream_repetition_detected')
  })

  it('maps HTTP 5xx, auth, rate limit, timeout, and API errors cleanly', () => {
    expect(mapRuntimeErrorCode(undefined, 'API Error: 500 {"error":{"type":"api_error"}}')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('api_error', 'Overloaded')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('authentication_failed', 'Bad key')).toBe('model_auth_error')
    expect(mapRuntimeErrorCode('rate_limit', 'Too many requests')).toBe('model_rate_limited')
    expect(mapRuntimeErrorCode('exit', 'API Error: 500')).toBe('runtime_crashed')
  })

  it('classifies retryability accurately via isRetryableErrorCode and AgentSdkError.retryable', () => {
    const retryableCodes: AgentErrorCode[] = [
      'model_rate_limited',
      'model_timeout',
      'stream_interrupted',
      'stream_repetition_detected',
    ]
    for (const code of ALL_ERROR_CODES) {
      const expected = retryableCodes.includes(code)
      expect(isRetryableErrorCode(code)).toBe(expected)
      expect(new AgentSdkError(code, 'test').retryable).toBe(expected)
    }
  })

  it('scrubs secrets and bounds nested values in diagnostic details', () => {
    const scrubbed = scrubDetailsRecord(
      {
        secret: 'Authorization: Bearer sk-secret-1234567890',
        nested: {
          apiKey: 'sk-secret-1234567890',
          list: ['ok', 'x-api-key: sk-secret-1234567890'],
        },
        long: 'a'.repeat(5000),
      },
      'sk-secret-1234567890',
    )
    expect(scrubbed).toBeDefined()
    expect(JSON.stringify(scrubbed)).not.toContain('sk-secret-1234567890')
    expect((scrubbed?.long as string).length).toBeLessThanOrEqual(4096)
  })
})
