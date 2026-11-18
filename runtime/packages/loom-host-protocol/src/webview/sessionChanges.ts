// 会话净改动域的 webview ↔ host 双向消息 envelope。
//
// 数据载荷（SessionChangesSnapshot 等）SSOT 在 ../data/sessionChanges.ts；本文件只包
// IPC 壳。宿主在每条消息上附加 bindingId（面板绑定身份），过期 binding 双侧丢弃。
import { z } from "zod"
import {
  SessionChangesSnapshotSchema,
  SessionChangesBindingSchema,
} from "../data/sessionChanges.js"
export type {
  SessionChangesSnapshot,
  SessionChangesFile,
  SessionChangesTotals,
  SessionChangesTextStats,
  SessionChangesBinding,
} from "../data/sessionChanges.js"
export {
  SessionChangesSnapshotSchema,
  SessionChangesFileSchema,
  SessionChangesTotalsSchema,
  SessionChangesTextStatsSchema,
  SessionChangesBindingSchema,
  SessionChangesBudget,
} from "../data/sessionChanges.js"

// ===== Host → Webview =====

/**
 * 内核 session_changes typed 事件经宿主 translator 转发。bindingId 在 data 内由 translator
 * 的 injectIfPresent 规则注入（宿主构造 Injection 时携带当前面板绑定）——trivial translator
 * 的固定外壳是 `{ type, data }`，bindingId 放顶层无法由声明式规则产出。
 * bindingId 刻意 optional（协议层）：宿主尚未绑定（sessionChangesBinding 未下发）时
 * translator 注入缺省、字段省略；webview 对缺 bindingId 的快照帧直接丢弃（未绑定会话的
 * 杂音）。绑定态的强约束由 sessionChangesBinding.data.bindingId 必填承载。
 */
export const SessionChangesMessageSchema = z.object({
  type: z.literal("sessionChanges"),
  data: z.object({
    bindingId: z.string().min(1).optional(),
    snapshot: SessionChangesSnapshotSchema,
  }),
})
export type SessionChangesMessage = z.infer<typeof SessionChangesMessageSchema>

/** bootstrap 绑定消息：宿主绑定面板到会话时下发可用性与身份。 */
export const SessionChangesBindingMessageSchema = z.object({
  type: z.literal("sessionChangesBinding"),
  data: SessionChangesBindingSchema,
})
export type SessionChangesBindingMessage = z.infer<typeof SessionChangesBindingMessageSchema>

/**
 * 原生 diff 打开结果回传（按 requestId 配对；单行展示进度和错误）。
 * 刻意保持纯 ZodObject（discriminatedUnion 成员约束，superRefine 会产出 ZodEffects 破坏
 * 判别）；status=error 必须带 error 的约束由 SessionChangesErrorPayloadSchema 的必填性
 * 在宿主构造处保证，webview 渲染层对 status=error 但缺 error 的帧按错误降级处理。
 */
export const SessionFileDiffResultSchema = z.object({
  type: z.literal("sessionFileDiffResult"),
  bindingId: z.string().min(1),
  requestId: z.string().min(1),
  status: z.enum(["opened", "error", "cancelled"]),
  error: z
    .object({
      code: z.string().min(1),
      message: z.string(),
      retryable: z.boolean().optional(),
    })
    .optional(),
})
export type SessionFileDiffResult = z.infer<typeof SessionFileDiffResultSchema>

// ===== Webview → Host =====

/** 手动刷新（面板重新激活 / 用户重试同样走它）。 */
export const RefreshSessionChangesSchema = z.object({
  type: z.literal("refreshSessionChanges"),
  bindingId: z.string().min(1),
  requestId: z.string().min(1),
})
export type RefreshSessionChanges = z.infer<typeof RefreshSessionChangesSchema>

/** 打开原生 diff：身份 + 版本 + 文件三重定位（不信任前端传路径或快照内容）。 */
export const OpenSessionFileDiffSchema = z.object({
  type: z.literal("openSessionFileDiff"),
  bindingId: z.string().min(1),
  requestId: z.string().min(1),
  sessionKey: z.string().min(1),
  storeId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  fileId: z.string().min(1),
})
export type OpenSessionFileDiff = z.infer<typeof OpenSessionFileDiffSchema>

// ===== 域级 union =====

export const SessionChangesFromWebviewSchema = z.discriminatedUnion("type", [
  RefreshSessionChangesSchema,
  OpenSessionFileDiffSchema,
])
export type SessionChangesFromWebview = z.infer<typeof SessionChangesFromWebviewSchema>

export const SessionChangesFromExtensionSchema = z.discriminatedUnion("type", [
  SessionChangesMessageSchema,
  SessionChangesBindingMessageSchema,
  SessionFileDiffResultSchema,
])
export type SessionChangesFromExtension = z.infer<typeof SessionChangesFromExtensionSchema>
