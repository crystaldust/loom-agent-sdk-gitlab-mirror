// error_notice 协议 SSOT（data 层）。
//
// 关系说明（避免与 webview 层混淆）：
// - 本文件是 error_notice 领域对象的「参考 schema」+ 已知值常量（KNOWN_ERROR_CODES /
//   KNOWN_ERROR_SEVERITIES）的单一来源；`code`/`severity` 一律 z.string() 走 forward-compat，
//   已知值只在常量里枚举，不进 schema enum，老宿主收到新值不 parse fail。
// - 面向 IPC 的「宿主 → webview」消息 envelope 在 `../webview/notice.ts`（ErrorNoticeMessageSchema，
//   `type:"errorNotice"`）。那里 timestamp 是 optional，因为由扩展层 translator 在 post 时注入；
//   本 data schema 的 timestamp 视为领域对象必备字段。两者刻意分层，不是重复定义。
// - 当前消费者：`test/integration/error-notice-parity.test.ts` 把本文件作为跨宿主字段契约
//   （Phase 1b 的 Kotlin/C# 镜像须覆盖 code/severity 等）。运行时校验后续按需接入。
import { z } from "zod"

/** 已知错误码（forward-compat：schema 用 z.string()，新值不进 enum，老宿主不 parse fail）。 */
export const KNOWN_ERROR_CODES = [
  "content_filter",
  "auth_expired",
  "llm_tunnel_internal_error",
  "model_routing_stale",
  "model_routing_not_applied",
  "model_routing_invalid",
  "model_routing_guard_unavailable",
  "client_upgrade_required",
] as const
export type KnownErrorCode = (typeof KNOWN_ERROR_CODES)[number]

/** 已知严重度。同样不进 schema enum。 */
export const KNOWN_ERROR_SEVERITIES = ["info", "warning", "critical"] as const
export type KnownErrorSeverity = (typeof KNOWN_ERROR_SEVERITIES)[number]

/** 内核 → 宿主的结构化 UI-intent 通知（错误 / 鉴权失效）。data 层，无 IPC envelope。 */
export const ErrorNoticeEventSchema = z.object({
  type: z.literal("error_notice"),
  code: z.string(), // forward-compat，不用 z.enum
  severity: z.string(), // forward-compat
  message: z.string(),
  suggestedAction: z.string().optional(),
  timestamp: z.number(),
  messageId: z.string().optional(),
  terminal: z.boolean().optional(),
  diagnosticId: z.string().optional(),
  retryable: z.boolean().optional(),
})
export type ErrorNoticeEvent = z.infer<typeof ErrorNoticeEventSchema>
