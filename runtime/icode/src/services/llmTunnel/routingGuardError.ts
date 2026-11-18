import { LlmTunnelRpcError } from './tunnelClient.js'

export const MODEL_ROUTING_RPC_CODES = {
  model_routing_stale: -32060,
  model_routing_not_applied: -32061,
  model_routing_invalid: -32062,
  model_routing_guard_unavailable: -32063,
  client_upgrade_required: -32064,
} as const

export type ModelRoutingGuardErrorType = keyof typeof MODEL_ROUTING_RPC_CODES

const DEFAULTS: Record<ModelRoutingGuardErrorType, {
  message: string
  retryable: boolean
  status: number
  suggestedAction: string
}> = {
  model_routing_stale: {
    message: '模型路由版本已更新，本轮未执行；请重载会话后显式重试。',
    retryable: true,
    status: 409,
    suggestedAction: 'reload_model_route',
  },
  model_routing_not_applied: {
    message: '模型路由尚未在 Worker 生效，本轮未执行；请稍后重试。',
    retryable: true,
    status: 409,
    suggestedAction: 'retry',
  },
  model_routing_invalid: {
    message: '模型路由版本无效，本轮未执行；请刷新 ADE 配置。',
    retryable: false,
    status: 409,
    suggestedAction: 'refresh_ade',
  },
  model_routing_guard_unavailable: {
    message: '模型路由校验服务暂不可用，本轮未执行；请稍后重试。',
    retryable: true,
    status: 503,
    suggestedAction: 'retry',
  },
  client_upgrade_required: {
    message: '当前客户端未携带模型路由版本，请升级客户端后重试。',
    retryable: false,
    status: 426,
    suggestedAction: 'upgrade_client',
  },
}

export interface ModelRoutingGuardErrorDetail {
  type: ModelRoutingGuardErrorType
  message: string
  retryable: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function modelRoutingGuardTypeForRpcCode(code: number | undefined): ModelRoutingGuardErrorType | undefined {
  return (Object.entries(MODEL_ROUTING_RPC_CODES) as Array<[ModelRoutingGuardErrorType, number]>)
    .find(([, value]) => value === code)?.[0]
}

export function isModelRoutingGuardRpcError(error: unknown): error is LlmTunnelRpcError {
  return error instanceof LlmTunnelRpcError && modelRoutingGuardTypeForRpcCode(error.rpcCode) !== undefined
}

export function buildRoutingGuardErrorDetail(
  type: ModelRoutingGuardErrorType,
  message?: string,
): ModelRoutingGuardErrorDetail {
  const defaults = DEFAULTS[type]
  return {
    type,
    message: message?.trim() || defaults.message,
    retryable: defaults.retryable,
  }
}

export function routingGuardDetailFromRpc(error: LlmTunnelRpcError): ModelRoutingGuardErrorDetail | null {
  const type = modelRoutingGuardTypeForRpcCode(error.rpcCode)
  if (!type) return null
  const data = isRecord(error.rpcData) ? error.rpcData : undefined
  const message = typeof data?.detail === 'string'
    ? data.detail
    : typeof data?.message === 'string'
      ? data.message
      : error.message
  return buildRoutingGuardErrorDetail(type, message)
}

export function routingGuardHttpStatus(type: ModelRoutingGuardErrorType): number {
  return DEFAULTS[type].status
}

export function routingGuardSuggestedAction(type: ModelRoutingGuardErrorType): string {
  return DEFAULTS[type].suggestedAction
}

export function extractRoutingGuardError(error: unknown): ModelRoutingGuardErrorDetail | null {
  const candidates: unknown[] = []
  const add = (value: unknown): void => {
    candidates.push(value)
    if (!isRecord(value)) return
    candidates.push(value.error)
    if (isRecord(value.error)) candidates.push(value.error.error)
  }
  add(error)
  const message = isRecord(error) ? error.message : undefined
  if (typeof message === 'string') {
    const trimmed = message.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try { add(JSON.parse(trimmed)) } catch { /* structured extraction is best-effort */ }
    }
  }
  for (const candidate of candidates) {
    if (!isRecord(candidate) || typeof candidate.type !== 'string') continue
    if (!(candidate.type in MODEL_ROUTING_RPC_CODES)) continue
    const type = candidate.type as ModelRoutingGuardErrorType
    return buildRoutingGuardErrorDetail(
      type,
      typeof candidate.message === 'string' ? candidate.message : undefined,
    )
  }
  return null
}
