/**
 * 权限链路映射（spec §7.2 / §7.5）：
 * - 入站 session/request_permission → v1 permission_request 事件
 * - 宿主决策（PermissionDecision 形状）→ RequestPermissionResponse outcome
 */
import type { AppServerV1 } from "@loom/host-protocol"
import type { PermissionOption, RequestPermissionParams } from "../wire/schemas"
import { deriveToolName } from "../inbound/aggregator"

type ServerEvent = AppServerV1.ServerEvent

/**
 * v2 权限请求（title 必填 + subject 可选）→ v1 permission_request 事件。
 * subject.toolCall 缺省时按 title 合成通用权限卡（spec §7.2）。
 * requestId 由调用方合成（JSON-RPC request id 的字符串化，AcpSession 负责关联）。
 *
 * 注意：input 只放工具真实入参，不塞展示文案（PermissionDialog 会原样渲染 input，
 * 魔法键会以垃圾 JSON 形式漏进权限卡）。v2 的 title/description 展示文案 Phase 3 经
 * permission 事件的 optional presentation 字段归位（对齐 tool_use b2 模式，spec §7.2）。
 */
export function permissionRequestToV1(
  params: RequestPermissionParams,
  requestId: string,
): ServerEvent {
  const toolCall = params.subject?.type === "tool_call" ? params.subject.toolCall : undefined
  const rawInput = toolCall && "rawInput" in toolCall ? toolCall.rawInput : undefined
  const input =
    typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : {}
  return {
    type: "permission_request",
    requestId,
    toolName: toolCall ? deriveToolName(toolCall) : params.title || "acp_permission",
    toolUseId: toolCall?.toolCallId ?? `acp-perm-${requestId}`,
    input,
  }
}

/** 宿主决策形状（对齐 SDK PermissionDecision：无 allow-always 字面量，由 updatedPermissions 派生，spec §7.5 通道说明） */
export interface HostPermissionDecision {
  behavior: "allow" | "deny"
  updatedInput?: Record<string, unknown>
  updatedPermissions?: unknown[]
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" }

/**
 * 决策 → outcome（spec §7.5 表）：
 * - allow + updatedPermissions 非空 → allow_always（回落 allow_once）
 * - allow → allow_once（回落任意 allow 类）
 * - deny → reject_once（回落 reject_always；全缺 → cancelled）
 * - ACP 无 updatedInput 回填语义：decision.updatedInput 忽略（调用方记日志）
 */
export function decisionToOutcome(
  decision: HostPermissionDecision,
  options: PermissionOption[],
): PermissionOutcome {
  const byKind = (kind: string) => options.find((o) => o.kind === kind)
  if (decision.behavior === "allow") {
    const wantsAlways = Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length > 0
    const pick =
      (wantsAlways ? byKind("allow_always") : undefined) ??
      byKind("allow_once") ??
      byKind("allow_always")
    if (pick) return { outcome: "selected", optionId: pick.optionId }
    return { outcome: "cancelled" }
  }
  const pick = byKind("reject_once") ?? byKind("reject_always")
  if (pick) return { outcome: "selected", optionId: pick.optionId }
  return { outcome: "cancelled" }
}
