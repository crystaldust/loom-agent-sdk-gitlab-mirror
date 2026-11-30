import { describe, expect, it } from 'vitest'
import {
  AgentSdkError,
  isRetryableErrorCode,
  mapRuntimeErrorCode,
  scrubApiKey,
  scrubDetailsRecord,
  scrubToolOutput,
  ToolOutputRedactor,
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
    const cyclic: Record<string, unknown> = { label: 'root' }
    cyclic.self = cyclic
    const err = new Error('Boom with Bearer abcDEF123+/== and {"x-api-key": "custom-secret-val"}')
    const scrubbed = scrubDetailsRecord(
      {
        secret: 'Authorization: Bearer sk-secret-1234567890',
        accessToken: 'raw-access-token',
        inputTokens: 1200,
        outputTokens: 340,
        maxContextTokens: 64000,
        preTokens: 50000,
        nested: {
          apiKey: 'sk-secret-1234567890',
          list: ['ok', 'x-api-key: sk-secret-1234567890'],
          err,
          cyclic,
        },
        long: 'a'.repeat(5000),
      },
      'sk-secret-1234567890',
    )
    expect(scrubbed).toBeDefined()
    expect(JSON.stringify(scrubbed)).not.toContain('sk-secret-1234567890')
    expect(JSON.stringify(scrubbed)).not.toContain('raw-access-token')
    expect(JSON.stringify(scrubbed)).not.toContain('abcDEF123+/==')
    expect(JSON.stringify(scrubbed)).not.toContain('custom-secret-val')
    // Numeric token metrics must NOT be redacted
    expect(scrubbed.inputTokens).toBe(1200)
    expect(scrubbed.outputTokens).toBe(340)
    expect(scrubbed.maxContextTokens).toBe(64000)
    expect(scrubbed.preTokens).toBe(50000)
    // Error instances serialize name/message instead of collapsing to {}
    const nested = scrubbed.nested as Record<string, unknown>
    expect(nested.err).toMatchObject({ name: 'Error' })
    expect((nested.err as { message: string }).message).toContain('Boom with')
    // Cycles are broken cleanly with [CIRCULAR]
    expect((nested.cyclic as Record<string, unknown>).self).toBe('[CIRCULAR]')
    expect((scrubbed.long as string).length).toBeLessThanOrEqual(4096)
    expect(scrubApiKey('{"x-api-key":"my-key-123"}')).not.toContain('my-key-123')
    expect(scrubApiKey('Bearer AbCdEfGh+/==')).not.toContain('AbCdEfGh+/==')
  })

  it('avoids false-positive HTTP status and tool failure misclassifications in mapRuntimeErrorCode', () => {
    // Bare numbers that are NOT HTTP statuses must not trigger model error codes
    expect(mapRuntimeErrorCode(undefined, 'Error at offset 16401')).toBe('runtime_crashed')
    expect(mapRuntimeErrorCode(undefined, 'Operation took 4290ms')).toBe('runtime_crashed')
    expect(mapRuntimeErrorCode(undefined, 'Syntax error at line 413')).toBe('runtime_crashed')
    expect(mapRuntimeErrorCode(undefined, 'Assertion failed at line 500')).toBe('runtime_crashed')

    // Contextual HTTP statuses still classify accurately
    expect(mapRuntimeErrorCode(undefined, 'API Error: 401 unauthorized')).toBe('model_auth_error')
    expect(mapRuntimeErrorCode(undefined, 'HTTP 429 Too Many Requests')).toBe('model_rate_limited')
    expect(mapRuntimeErrorCode(undefined, 'HTTP status 413 Payload Too Large')).toBe('context_length_exceeded')
    expect(mapRuntimeErrorCode(undefined, 'status code: 503 Service Unavailable')).toBe('model_request_error')

    // turn_failed tool errors stay tool_execution_error instead of runtime_unavailable/model_timeout/model_auth_error/protocol_mismatch
    expect(mapRuntimeErrorCode('turn_failed', 'ENOENT: no such file or directory')).toBe('tool_execution_error')
    expect(mapRuntimeErrorCode('turn_failed', 'Bash command timed out after 30s')).toBe('tool_execution_error')
    expect(mapRuntimeErrorCode('turn_failed', 'git push: authentication failed')).toBe('tool_execution_error')
    expect(mapRuntimeErrorCode('turn_failed', 'git protocol error: unexpected EOF')).toBe('tool_execution_error')

    // invalid_request and api_error stay inside model error domain
    expect(mapRuntimeErrorCode('invalid_request', 'timeout must be positive')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('invalid_request', 'unsupported protocol parameter')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('api_error', 'TLS protocol error')).toBe('model_request_error')
  })
})
it('masks recognized credential formats split across Bash output frames', () => {
  const redactor = new ToolOutputRedactor('configured-key')
  const parts = [
    'line 1\nBea', 'rer synthetic-', 'credential\nline 2\nx-api-',
    'key: "another-', 'fixture"\nline 3\nsk-', 'fictional', '-token\n',
  ]
  expect(parts.map(part => redactor.push('bash-1', part)).join('')).toBe('line 1\n[REDACTED]\nline 2\n[REDACTED]\nline 3\n[REDACTED]\n')
  expect(redactor.push('bash-1', 'partial output without a line break')).toBe('partial output without a line break')
})

it('bounds an overlong credential and clears output state at tool completion', () => {
  const redactor = new ToolOutputRedactor('configured-key')
  expect(redactor.push('bash-1', 'Bearer ' + 'p'.repeat(5000))).toBe('[REDACTED]')
  expect(redactor.push('bash-1', 'remaining-secret\n')).toBe('')
  expect(redactor.push('bash-2', 'parallel output\n')).toBe('parallel output\n')
  redactor.finish('bash-1')
  expect(redactor.push('bash-1', 'next command\n')).toBe('next command\n')
})

it('keeps overlapping credential forms private across all chunk boundaries', () => {
  const cases = [
    ['different-model-key', '"X-Api-Key"\t=\n"fictional-token"\n'],
    ['different-model-key', 'Bearer synthetic-foox-api-key:another-fixture-value\n'],
    ['synthetic-', 'Bearer synthetic-fixture-value\n'],
  ]
  for (const [apiKey, text] of cases) {
    expect(scrubToolOutput(text, apiKey)).toBe('[REDACTED]\n')
    for (let index = 0; index <= text.length; index++) {
      const redactor = new ToolOutputRedactor(apiKey)
      const output = redactor.push('bash', text.slice(0, index)) + redactor.push('bash', text.slice(index))
      expect(output).toBe('[REDACTED]\n')
    }
  }
})
