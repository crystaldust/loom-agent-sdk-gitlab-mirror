import type { AgentErrorCode } from './types.js'

const SDK_ERROR_CODES: Record<AgentErrorCode, true> = {
  invalid_config: true,
  runtime_unavailable: true,
  protocol_mismatch: true,
  domain_knowledge_unavailable: true,
  skills_unavailable: true,
  session_busy: true,
  session_closed: true,
  session_not_found: true,
  session_recovery_failed: true,
  session_persistence_failed: true,
  model_auth_error: true,
  model_rate_limited: true,
  model_timeout: true,
  model_request_error: true,
  stream_interrupted: true,
  tool_execution_error: true,
  invalid_result_submission: true,
  runtime_crashed: true,
}

export class AgentSdkError extends Error {
  readonly code: AgentErrorCode
  override readonly cause?: unknown

  constructor(code: AgentErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'AgentSdkError'
    this.code = code
    if (cause !== undefined) {
      this.cause = cause
    }
  }
}

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function scrubApiKey(text: string, apiKey?: string): string {
  let out = text
  if (apiKey) {
    out = out.split(apiKey).join('[REDACTED]')
  }
  out = out.replace(/(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|x-api-key:\s*[^\s,;]+)/gi, '[REDACTED]')
  return out
}

export function mapRuntimeErrorCode(rawCode?: string, message?: string): AgentErrorCode {
  const code = (rawCode ?? '').toLowerCase()
  const msg = (message ?? '').toLowerCase()
  if (Object.hasOwn(SDK_ERROR_CODES, code)) return code as AgentErrorCode
  if (code === 'invalid_params') return 'invalid_config'
  if (['not_initialized', 'unknown_method', 'unknown_thread', 'thread_exists', 'thread_busy'].includes(code)) {
    return 'protocol_mismatch'
  }
  if (msg.includes('domain_knowledge_unavailable')) {
    return 'domain_knowledge_unavailable'
  }
  if (msg.includes('skills_unavailable')) {
    return 'skills_unavailable'
  }
  if (msg.includes('invalid_result_submission')) {
    return 'invalid_result_submission'
  }
  if (msg.includes('401') || msg.includes('authentication') || msg.includes('invalid api key')) {
    return 'model_auth_error'
  }
  if (msg.includes('429') || msg.includes('rate limit')) {
    return 'model_rate_limited'
  }
  if (msg.includes('timeout') || msg.includes('timed out')) {
    return 'model_timeout'
  }
  if (
    msg.includes('message_stop') ||
    msg.includes('incomplete response') ||
    msg.includes('stream ended') ||
    msg.includes('econnreset') ||
    msg.includes('premature close')
  ) {
    return 'stream_interrupted'
  }
  if (msg.includes('protocol')) {
    return 'protocol_mismatch'
  }
  if (code === 'spawn_failed' || msg.includes('enoent') || msg.includes('eacces')) {
    return 'runtime_unavailable'
  }
  if (code === 'exit') {
    return 'runtime_crashed'
  }
  if (
    msg.includes('400') ||
    msg.includes('invalid_request_error') ||
    msg.includes('model_request_error') ||
    msg.includes('api_error') ||
    msg.includes('api error') ||
    msg.includes('overloaded_error') ||
    msg.includes('internal server error') ||
    /\b(?:http\s*)?(?:500|502|503|504)\b/.test(msg) ||
    code === 'api_error' ||
    code === 'overloaded_error'
  ) {
    return 'model_request_error'
  }
  if (code === 'turn_failed') {
    return msg.includes('model') || msg.includes('api') || msg.includes('socket') || msg.includes('network')
      ? 'model_request_error'
      : 'tool_execution_error'
  }
  return 'runtime_crashed'
}
