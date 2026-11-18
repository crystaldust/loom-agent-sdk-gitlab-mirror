import { z } from "zod"

export const PermissionRequestDataSchema = z.object({
  requestId: z.string(),
  toolName: z.string(),
  input: z.record(z.unknown()),
  toolUseId: z.string(),
  permissionSuggestions: z.array(z.record(z.unknown())).optional(),
})
export type PermissionRequestData = z.infer<typeof PermissionRequestDataSchema>

export const PermissionModeTypeSchema = z.enum(["default", "acceptEdits", "plan", "bypassPermissions"])
export type PermissionModeType = z.infer<typeof PermissionModeTypeSchema>

/**
 * 交互式工具：can_use_tool 通道复用，但语义不是"权限审批"而是"AI 向用户索取 payload"
 * （AskUserQuestion 拿用户回答；ExitPlanMode/ExitPlanModeV2 拿用户审批后的计划退出）。
 *
 * 切 bypassPermissions 时对在飞 permission 全部裸 allow 会让这些工具 fail-OPEN：
 * - AskUserQuestion → answers={} 静默成功，模型读到空答案继续幻觉
 * - ExitPlanMode → inputPlan=undefined → fallback 从磁盘读 plan → 等同无审批退出 plan 模式
 *
 * flushInFlightPermissions 用这个集合区分：交互式工具走 deny（让 AI 重新征求或保持 plan），
 * 普通权限工具按原语义放行。SSOT 在此，三宿主（VSCode / IntelliJ / VS）共用。
 */
export const INTERACTIVE_TOOL_NAMES = [
  "AskUserQuestion",
  "ExitPlanMode",
  "ExitPlanModeV2",
] as const
export type InteractiveToolName = (typeof INTERACTIVE_TOOL_NAMES)[number]

export function isInteractiveTool(toolName: string): boolean {
  return (INTERACTIVE_TOOL_NAMES as readonly string[]).includes(toolName)
}
