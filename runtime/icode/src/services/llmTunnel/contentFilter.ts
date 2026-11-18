import type { OpenAiUsage } from './types.js'

export const CONTENT_FILTER_ERROR_TYPE = 'tunnel_content_filter'

/** 兼容上游的内容安全结束原因，保留原值供诊断使用。 */
export function isContentFilterFinishReason(reason: unknown): reason is 'content_filter' | 'sensitive' {
  return reason === 'content_filter' || reason === 'sensitive'
}

/** 已开工具块不能作为拒绝响应提交；用不可重试的错误跨 SDK 中止该响应。 */
export class ContentFilterError extends Error {
  readonly status = 400
  readonly type = CONTENT_FILTER_ERROR_TYPE
  readonly usage: OpenAiUsage | undefined
  constructor(usage?: unknown) {
    super('[llmTunnel] content_filter: tool calls were not committed')
    this.name = 'ContentFilterError'
    this.usage = validatedUsage(usage)
  }

  toDetail(): Record<string, unknown> {
    return { type: this.type, message: this.message, ...(this.usage && { usage: this.usage }) }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validatedUsage(value: unknown): OpenAiUsage | undefined {
  if (!isRecord(value)) return undefined
  const result: OpenAiUsage = {}
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  if (valid(value.prompt_tokens)) result.prompt_tokens = value.prompt_tokens
  if (valid(value.completion_tokens)) result.completion_tokens = value.completion_tokens
  if (isRecord(value.prompt_tokens_details) && valid(value.prompt_tokens_details.cached_tokens)) {
    result.prompt_tokens_details = { cached_tokens: value.prompt_tokens_details.cached_tokens }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function findDetail(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  if (value.type === CONTENT_FILTER_ERROR_TYPE) return value
  const nested = value.error
  if (!isRecord(nested)) return undefined
  if (nested.type === CONTENT_FILTER_ERROR_TYPE) return nested
  if (isRecord(nested.error) && nested.error.type === CONTENT_FILTER_ERROR_TYPE) return nested.error
  return undefined
}

function contentFilterDetail(error: unknown): Record<string, unknown> | undefined {
  if (!isRecord(error)) return undefined
  if (error.cause instanceof ContentFilterError) return error.cause.toDetail()
  const detail = findDetail(error)
  if (detail) return detail
  if (typeof error.message !== 'string') return undefined
  // 仅解析完整结构化 SDK 错误，不用散文中的标记片段判定内容策略。
  try { return findDetail(JSON.parse(error.message)) } catch { return undefined }
}

export function isContentFilterApiError(error: unknown): boolean {
  return contentFilterDetail(error) !== undefined
}

export function contentFilterUsage(error: unknown): OpenAiUsage | undefined {
  return validatedUsage(contentFilterDetail(error)?.usage)
}
