/**
 * turn 生命周期映射：state_update(idle).stopReason → v1 result 事件（spec §7.5）。
 *
 * v2 下 session/prompt 响应只是受理 ACK，turn 终态一律经 state_update(idle) 报告；
 * durationMs 由调用方（InboundTranslator）计时传入。
 */
import type { AppServerV1 } from "@loom/host-protocol"

type ServerEvent = AppServerV1.ServerEvent

/** spec §7.5 stopReason → result 映射表。未知值原样透传 subtype 且按错误处理（v1 subtype 本就 forward-compat）。 */
export function stopReasonToResult(
  stopReason: string | null | undefined,
  durationMs: number,
): ServerEvent {
  const base = { type: "result" as const, durationMs }
  switch (stopReason) {
    case "end_turn":
    case null:
    case undefined:
      // idle 未报 stopReason = 未结束活动工作（规范：Omitted or null both mean not reporting）——
      // 但走到这里说明调用方判定 turn 在飞，按正常收束处理
      return { ...base, subtype: "success", isError: false }
    case "cancelled":
      return { ...base, subtype: "cancelled", isError: false }
    case "refusal":
      return { ...base, subtype: "refusal", isError: true }
    case "max_tokens":
      return { ...base, subtype: "max_tokens", isError: true }
    case "max_turn_requests":
      return { ...base, subtype: "max_turn_requests", isError: true }
    default:
      return { ...base, subtype: stopReason, isError: true }
  }
}

/** state_update(idle).usage（unstable_end_turn_token_usage 白名单，spec §10）→ v1 api_usage。字段不齐时返回 null。 */
export function idleUsageToApiUsage(
  usage:
    | {
        inputTokens?: number
        outputTokens?: number
        cachedReadTokens?: number | null
        cachedWriteTokens?: number | null
      }
    | null
    | undefined,
): ServerEvent | null {
  if (!usage || typeof usage.inputTokens !== "number" || typeof usage.outputTokens !== "number") {
    return null
  }
  return {
    type: "api_usage",
    usage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(typeof usage.cachedReadTokens === "number"
        ? { cacheReadInputTokens: usage.cachedReadTokens }
        : {}),
      ...(typeof usage.cachedWriteTokens === "number"
        ? { cacheCreationInputTokens: usage.cachedWriteTokens }
        : {}),
    },
  }
}
