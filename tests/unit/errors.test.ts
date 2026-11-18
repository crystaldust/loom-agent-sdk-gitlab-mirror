import { describe, expect, it } from 'vitest'
import { mapRuntimeErrorCode } from '../../src/errors.js'

describe('private bridge error mapping', () => {
  it('preserves explicit SDK error codes before inspecting diagnostic text', () => {
    expect(mapRuntimeErrorCode('invalid_config', 'Rejected configuration')).toBe('invalid_config')
    expect(mapRuntimeErrorCode('model_request_error', 'Rejected body')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('tool_execution_error', 'Tool failed')).toBe('tool_execution_error')
    expect(mapRuntimeErrorCode('model_timeout', 'Timed out at request /jobs/401')).toBe('model_timeout')
  })

  it('maps backend validation and unavailable protocol routes without treating them as model failures', () => {
    expect(mapRuntimeErrorCode('invalid_params', 'Invalid field cwd')).toBe('invalid_config')
    expect(mapRuntimeErrorCode('not_initialized', 'Initialize first')).toBe('protocol_mismatch')
    expect(mapRuntimeErrorCode('unknown_method', 'Unsupported method')).toBe('protocol_mismatch')
    expect(mapRuntimeErrorCode('unknown_thread', 'Missing thread')).toBe('protocol_mismatch')
  })

  it('maps HTTP 5xx and API errors to model_request_error instead of runtime_crashed', () => {
    expect(mapRuntimeErrorCode(undefined, 'API Error: 500 {"error":{"type":"api_error"}}')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('api_error', 'Overloaded')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('exit', 'API Error: 500')).toBe('runtime_crashed')
  })
})
