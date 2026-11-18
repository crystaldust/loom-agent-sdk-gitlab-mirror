export type LlmTunnelUnavailableReasonCode =
  | 'capability_unavailable'
  | 'unavailable_mid_flight'
  | 'auth_missing'
  | 'workspace_missing'
  | 'endpoint_invalid'
  | 'unknown'

export type LlmTunnelUnavailableAction =
  | 'retry'
  | 'relogin'
  | 'restart_session'
  | 'open_settings'

export interface LlmTunnelUnavailableDetail {
  type: 'invalid_request_error'
  code: 'llm_tunnel_unavailable'
  message: string
  reason: LlmTunnelUnavailableReasonCode
  suggested_action?: LlmTunnelUnavailableAction
  diagnostic_id: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** SDK APIError.error 与原始 Anthropic error envelope 共用的结构化判据。 */
export function isLlmTunnelUnavailableApiError(error: unknown): boolean {
  if (!isRecord(error) || !isRecord(error.error)) return false
  const body = error.error
  const detail = isRecord(body.error) ? body.error : body
  return detail.code === 'llm_tunnel_unavailable'
}

const REASONS = new Map<
  string,
  [LlmTunnelUnavailableReasonCode, LlmTunnelUnavailableAction]
>([
  ['disabled', ['endpoint_invalid', 'restart_session']],
  ['endpoint missing', ['endpoint_invalid', 'restart_session']],
  ['capability unavailable', ['capability_unavailable', 'retry']],
  ['unavailable mid-flight', ['unavailable_mid_flight', 'retry']],
  ['bearer missing (wss auth required)', ['auth_missing', 'relogin']],
  ['LOOM_WORKSPACE_ID missing (session/new required)', [
    'workspace_missing',
    'restart_session',
  ]],
  ['endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)', [
    'endpoint_invalid',
    'open_settings',
  ]],
])

export function buildLlmTunnelUnavailableDetail(
  rawReason: string,
  diagnosticId: string,
): LlmTunnelUnavailableDetail {
  const known = REASONS.get(rawReason)
  return {
    type: 'invalid_request_error',
    code: 'llm_tunnel_unavailable',
    message: '[llmTunnel] ACP 模型通道不可用，本次请求已中止。',
    reason: known?.[0] ?? 'unknown',
    ...(known && { suggested_action: known[1] }),
    diagnostic_id: diagnosticId,
  }
}
