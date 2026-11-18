import { z } from "zod"

/**
 * 专家模式开关（ChatInput 工具栏常驻，spec docs/specs/2026-07-09-expert-mode-kb-exclusive-gating-design.md）。
 * spawn 期 env（LOOM_EXPERT_MODE）：开关 = 知识库能力有无（默认模式无 KB 工具 / 专家模式默认优先查库，
 * spec 2026-08-04-expert-mode-kb-default-first-design.md）；
 * 切换即持久化 loom-host.json 并重启全部 CLI 生效。
 * 三 GUI 宿主均已接入 handler（VSCode expertModeController / IntelliJ LoomAgentRuntime /
 * VS LoomAgentRuntime.Settings，spec 2026-07-09 kb-all-hosts-wiring D3）；协议兼容语义不变：
 * 宿主不发 expertModeState 时 webview 不渲染开关——跨宿主向后兼容。
 */

// ===== Webview → Host =====

export const SetExpertModeSchema = z.object({
  type: z.literal("setExpertMode"),
  enabled: z.boolean(),
})
export type SetExpertMode = z.infer<typeof SetExpertModeSchema>

// ===== Host → Webview =====

export const ExpertModeStateSchema = z.object({
  type: z.literal("expertModeState"),
  enabled: z.boolean(),
})
export type ExpertModeState = z.infer<typeof ExpertModeStateSchema>

// ===== 域级 union =====

export const ExpertModeFromWebviewSchema = z.discriminatedUnion("type", [SetExpertModeSchema])
export type ExpertModeFromWebview = z.infer<typeof ExpertModeFromWebviewSchema>

export const ExpertModeFromExtensionSchema = z.discriminatedUnion("type", [ExpertModeStateSchema])
export type ExpertModeFromExtension = z.infer<typeof ExpertModeFromExtensionSchema>
