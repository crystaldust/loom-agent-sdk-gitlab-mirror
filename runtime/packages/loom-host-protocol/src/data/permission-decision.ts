import { z } from "zod"

/**
 * 权限决策的 behavior 枚举。
 *  - allow：本次允许
 *  - deny：本次拒绝（host 可附带 message 说明原因）
 *  - always_allow：host 层语义"始终允许"，具体落实由 host 决定
 *    （loomx 走 session 内白名单；loom-vscode 走 permissionSuggestions 写规则）
 */
export const PermissionDecisionBehaviorSchema = z.enum([
  "allow",
  "deny",
  "always_allow",
])
export type PermissionDecisionBehavior = z.infer<
  typeof PermissionDecisionBehaviorSchema
>

/**
 * 权限决策载荷（不含 sessionId / requestId 等消息壳字段，仅决策本身）。
 *  - behavior：必填
 *  - message：deny 时附带原因
 *  - updatedInput：non-deny 时透传给 SDK；让 CLI 用用户编辑过的 input 继续执行
 *    （典型来源：Edit 弹窗内用户修改了 new_string）
 */
export const PermissionDecisionDataSchema = z.object({
  behavior: PermissionDecisionBehaviorSchema,
  message: z.string().optional(),
  updatedInput: z.record(z.unknown()).optional(),
})
export type PermissionDecisionData = z.infer<typeof PermissionDecisionDataSchema>
