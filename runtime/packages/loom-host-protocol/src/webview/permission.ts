import { z } from "zod"
import {
  PermissionRequestDataSchema,
  PermissionModeTypeSchema,
} from "../data/permission.js"
export type { PermissionRequestData, PermissionModeType } from "../data/permission.js"
export { PermissionRequestDataSchema, PermissionModeTypeSchema }

// ===== Webview → Host =====
export const PermissionResponseSchema = z.object({
  type: z.literal("permissionResponse"),
  requestId: z.string(),
  decision: z.enum(["allow", "deny", "always_allow"]),
  permissionSuggestions: z.array(z.record(z.unknown())).optional(),
  updatedInput: z.record(z.unknown()).optional(),
  userModified: z.boolean().optional(),
})
export type PermissionResponse = z.infer<typeof PermissionResponseSchema>

export const SetPermissionModeSchema = z.object({
  type: z.literal("setPermissionMode"),
  mode: PermissionModeTypeSchema,
})
export type SetPermissionMode = z.infer<typeof SetPermissionModeSchema>

// ===== Host → Webview =====
export const PermissionRequestSchema = z.object({
  type: z.literal("permissionRequest"),
  data: PermissionRequestDataSchema,
})
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>

// 撤掉一张仍在等用户点的审批卡。两个来源：ACP `$/cancel_request`（VSCode 远程会话），以及
// app-server 的 `permission_cancel` typed 事件（内核放弃该审批 → codegen translator 直出本消息）。
// data 信封形状是 codegen 的输出约定（`{type, data:{...}}`），不是随手加的一层——扁平形状无法由
// translator-map 生成，就得给三宿主各手写一份撤卡代码，正是塌缩架构要消除的东西。
export const PermissionCancelRequestSchema = z.object({
  type: z.literal("permissionCancelRequest"),
  data: z.object({ requestId: z.string() }),
})
export type PermissionCancelRequest = z.infer<typeof PermissionCancelRequestSchema>

export const PermissionModeMsgSchema = z.object({
  type: z.literal("permissionMode"),
  data: PermissionModeTypeSchema,
})
export type PermissionModeMsg = z.infer<typeof PermissionModeMsgSchema>

export const PermissionModeResultSchema = z.object({
  type: z.literal("permissionModeResult"),
  success: z.boolean(),
  mode: PermissionModeTypeSchema.optional(),
  error: z.string().optional(),
  epoch: z.number().optional(),
})
export type PermissionModeResult = z.infer<typeof PermissionModeResultSchema>

export const ClearPermissionQueueSchema = z.object({
  type: z.literal("clearPermissionQueue"),
})
export type ClearPermissionQueue = z.infer<typeof ClearPermissionQueueSchema>

export const InterruptPendingSchema = z.object({
  type: z.literal("interruptPending"),
})
export type InterruptPending = z.infer<typeof InterruptPendingSchema>

// ===== 域级 union =====
export const PermissionFromWebviewSchema = z.discriminatedUnion("type", [
  PermissionResponseSchema,
  SetPermissionModeSchema,
])
export type PermissionFromWebview = z.infer<typeof PermissionFromWebviewSchema>

export const PermissionFromExtensionSchema = z.discriminatedUnion("type", [
  PermissionRequestSchema,
  PermissionCancelRequestSchema,
  PermissionModeMsgSchema,
  PermissionModeResultSchema,
  ClearPermissionQueueSchema,
  InterruptPendingSchema,
])
export type PermissionFromExtension = z.infer<typeof PermissionFromExtensionSchema>
