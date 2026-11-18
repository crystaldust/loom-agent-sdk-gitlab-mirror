/**
 * 服务端 -32052（多模态未配置）在客户端内部的**机器可读**载体。
 *
 * 形态链路：adeworker 抛 `LLMMultimodalNotConfiguredError`（JSON-RPC -32052，
 * `data={reason:"not_configured", detail:"<中文引导>"}`）→ tunnelFetch 合成一个 HTTP 422
 * 响应（不可重试，见 tunnelFetch 的 multimodalErrorResponse 注释）→ SDK 把 422 抛成 APIError，
 * 此时实例身份已丢、只剩响应体 JSON 折进 `error.message`。
 *
 * 所以回读只能匹配响应体里的 type/reason 片段 —— 与 gatewayError.ts 的
 * `isGatewayApiError` 同款约束与同款做法：钉 JSON 字段片段，不匹配人读文案
 * （spec §7「判别键是 code + data.reason，客户端不做 message 文案匹配」）。
 * 旧 -32050 的已知拒图文案只在隧道边界识别并归一化，内部恢复仍消费相同 type/reason。
 */

/** 合成 422 响应体的 error.type（机器可读标记，文案可随时改不影响判定）。 */
export const MULTIMODAL_ERROR_TYPE = 'multimodal_error'

/** -32052 reason：多模态辅助模型未配置。 */
export const MULTIMODAL_REASON_NOT_CONFIGURED = 'not_configured'

/** -32052 reason：主请求基座模型不支持图片输入（spec 2026-11-09 §3.2）。 */
export const MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED = 'base_model_unsupported'

/** 旧上游 400/422 的明确图片能力拒绝。尺寸、格式和普通参数错误不在白名单内。 */
export function legacyBaseModelUnsupportedDetail(status: number, body: unknown): string | undefined {
  if (status !== 400 && status !== 422) return undefined
  let message: unknown = body
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const error = 'error' in body ? body.error : body
    message = error !== null && typeof error === 'object' && !Array.isArray(error) && 'message' in error
      ? error.message : undefined
  }
  if (typeof message !== 'string') return undefined
  const explicitRejection = /\bnot (?:a )?multimodal model\b/i.test(message)
    || /\bis not a multimodal\b/i.test(message)
    || /\bmodel (?:does not|doesn't) support (?:images?|image inputs?|vision|multimodal)\s*(?:[.!?,;:"'}\]]|$)/i.test(message)
    || /\bimages?(?: inputs?)? (?:is|are) not supported (?:by|for) (?:this|the|current|selected) model\s*(?:[.!?,;:"'}\]]|$)/i.test(message)
    || message.includes('当前模型不支持图片/多模态识别')
  return explicitRejection ? message : undefined
}

/**
 * SDK 侧回读：这个错误是不是"ADE 未配置多模态"？
 *
 * 只认 not_configured：其它 reason（如 base_model_unsupported 或服务端后续扩展）
 * 不该套用"未配置辅助多模态模型"的进程级 sticky 降级。
 */
export function isMultimodalNotConfiguredApiError(e: unknown): boolean {
  const msg = (e as { message?: unknown } | null)?.message
  return (
    typeof msg === 'string' &&
    msg.includes(`"type":"${MULTIMODAL_ERROR_TYPE}"`) &&
    msg.includes(`"reason":"${MULTIMODAL_REASON_NOT_CONFIGURED}"`)
  )
}

/**
 * SDK 侧回读：这个错误是不是"当前基座模型不支持图片输入"（-32052 reason=base_model_unsupported）？
 */
export function isMultimodalBaseModelUnsupportedApiError(e: unknown): boolean {
  const msg = (e as { message?: unknown } | null)?.message
  return (
    typeof msg === 'string' &&
    msg.includes(`"type":"${MULTIMODAL_ERROR_TYPE}"`) &&
    msg.includes(`"reason":"${MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED}"`)
  )
}

/**
 * SDK 侧回读：是否为结构化多模态 -32052 错误（含 not_configured 与 base_model_unsupported）。
 * 供流式收口（claude.ts）识别并跳过看门狗重试 / 非流式回退。
 */
export function isMultimodalApiError(e: unknown): boolean {
  return (
    isMultimodalNotConfiguredApiError(e) ||
    isMultimodalBaseModelUnsupportedApiError(e)
  )
}
