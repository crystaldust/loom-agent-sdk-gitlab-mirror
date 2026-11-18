import { LlmTunnelRpcError } from './tunnelClient.js'
import { matchesTunnelApiError } from './failureClass.js'

export const LLM_TUNNEL_INTERNAL_RPC_CODE = -32603
export const LLM_TUNNEL_INTERNAL_ERROR_TYPE = 'llm_tunnel_internal_error'
export const LLM_TUNNEL_INTERNAL_ERROR_MESSAGE =
  '模型服务内部错误（LLM Tunnel -32603）。连接已建立，并非本机断网。'
export const LLM_TUNNEL_INTERNAL_NOTICE_MESSAGE =
  '模型服务内部错误（LLM Tunnel -32603）。连接已建立，并非本机断网；可重试，持续出现时请提供诊断 ID。'

const DIAGNOSTIC_ID_PATTERN = /^[0-9a-f]{32}$/i

export interface LlmTunnelInternalErrorDetail {
  type: typeof LLM_TUNNEL_INTERNAL_ERROR_TYPE
  message: typeof LLM_TUNNEL_INTERNAL_ERROR_MESSAGE
  diagnostic_id?: string
}

export interface ExtractedLlmTunnelInternalError {
  diagnosticId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function diagnosticId(value: unknown): string | undefined {
  return typeof value === 'string' && DIAGNOSTIC_ID_PATTERN.test(value) ? value : undefined
}

export function isLlmTunnelInternalRpcError(error: unknown): error is LlmTunnelRpcError {
  return error instanceof LlmTunnelRpcError && error.rpcCode === LLM_TUNNEL_INTERNAL_RPC_CODE
}

/** SDK 边界后的失败类判定：覆盖进程内实例、cause 与 SSE error message 三种既有包装。 */
export function isLlmTunnelInternalApiError(error: unknown): boolean {
  return matchesTunnelApiError(LLM_TUNNEL_INTERNAL_ERROR_TYPE, isLlmTunnelInternalRpcError, error)
}

export function buildLlmTunnelInternalErrorDetail(traceId: string): LlmTunnelInternalErrorDetail {
  const id = diagnosticId(traceId)
  return {
    type: LLM_TUNNEL_INTERNAL_ERROR_TYPE,
    message: LLM_TUNNEL_INTERNAL_ERROR_MESSAGE,
    ...(id ? { diagnostic_id: id } : {}),
  }
}

export function extractLlmTunnelInternalError(error: unknown): ExtractedLlmTunnelInternalError | null {
  const candidates: unknown[] = []
  const addCandidates = (value: unknown): void => {
    candidates.push(value)
    if (!isRecord(value)) return
    candidates.push(value.error)
    if (isRecord(value.error)) candidates.push(value.error.error)
  }
  addCandidates(error)

  // SSE event:error 穿过 Anthropic SDK 后，部分消费入口只在 Error.message 保留完整 JSON。
  // 只解析完整 JSON 对象，不匹配散文或字符串片段，避免把人读文案冒充结构化错误。
  const message = isRecord(error) ? error.message : undefined
  if (typeof message === 'string') {
    const trimmed = message.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        addCandidates(JSON.parse(trimmed))
      } catch {
        // 非法 JSON 维持不匹配；错误展示不得因诊断提取再次抛错。
      }
    }
  }

  for (const candidate of candidates) {
    if (!isRecord(candidate) || candidate.type !== LLM_TUNNEL_INTERNAL_ERROR_TYPE) continue
    const id = diagnosticId(candidate.diagnostic_id)
    return id ? { diagnosticId: id } : {}
  }
  return null
}
