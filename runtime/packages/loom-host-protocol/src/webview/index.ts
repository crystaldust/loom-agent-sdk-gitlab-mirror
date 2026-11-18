/**
 * Webview ↔ Host IPC contract — IDE-agnostic 入口。
 *
 * Phase 2 状态：增量加入 13 个域。当前域：chat / permission。
 * 后续：auth / files / slashCommands / skills / mcp / memory / token /
 * plugin / hook / subagent / history / outputStyle。详见
 * docs/cross-platform/02-webview-host-protocol-plan.md。
 *
 * 用法：
 *   import { FromWebviewSchema, FromExtensionSchema } from "@loom/host-protocol/webview"
 *   const result = FromWebviewSchema.safeParse(raw)
 *   if (!result.success) { logger.warn(result.error) }
 */

import { z } from "zod"
import { ChatFromWebviewSchema, ChatFromExtensionSchema } from "./chat.js"
import { PermissionFromWebviewSchema, PermissionFromExtensionSchema } from "./permission.js"
import { AuthFromWebviewSchema, AuthFromExtensionSchema } from "./auth.js"
import { FilesFromWebviewSchema, FilesFromExtensionSchema } from "./files.js"
import { SlashCommandsFromWebviewSchema, SlashCommandsFromExtensionSchema } from "./slashCommands.js"
import { SkillsFromWebviewSchema, SkillsFromExtensionSchema } from "./skills.js"
import { PluginFromWebviewSchema, PluginFromExtensionSchema } from "./plugin.js"
import { HistoryFromWebviewSchema, HistoryFromExtensionSchema } from "./history.js"
import { OutputStyleFromWebviewSchema, OutputStyleFromExtensionSchema } from "./outputStyle.js"
import { McpFromWebviewSchema, McpFromExtensionSchema } from "./mcp.js"
import { MemoryFromWebviewSchema, MemoryFromExtensionSchema } from "./memory.js"
import { UpdateFromWebviewSchema, UpdateFromExtensionSchema } from "./update.js"
import { LogQueryFromWebviewSchema, LogQueryFromExtensionSchema } from "./logQuery.js"
import { SettingsFromWebviewSchema, SettingsFromExtensionSchema } from "./settings.js"
import { ExpertModeFromWebviewSchema, ExpertModeFromExtensionSchema } from "./expertMode.js"
// token / hook / subagent / generationStatus / timing 域只有 host → webview，FromWebview 是 z.never()，不展开 .options
import { TokenFromExtensionSchema } from "./token.js"
import { HookFromExtensionSchema } from "./hook.js"
import { SubagentFromExtensionSchema } from "./subagent.js"
import { GenerationStatusFromExtensionSchema } from "./generationStatus.js"
import { TimingFromExtensionSchema } from "./timing.js"
import { NoticeFromWebviewSchema, NoticeFromExtensionSchema } from "./notice.js"
// capabilities 域只有 host → webview，FromWebview 是 z.never()，不展开 .options
import { CapabilitiesFromExtensionSchema } from "./capabilities.js"
import { ModelRoutingFromWebviewSchema, ModelRoutingFromExtensionSchema } from "./modelRouting.js"
import { SessionChangesFromWebviewSchema, SessionChangesFromExtensionSchema } from "./sessionChanges.js"

export * from "./chat.js"
export * from "./permission.js"
export * from "./auth.js"
export * from "./files.js"
export * from "./slashCommands.js"
export * from "./skills.js"
export * from "./plugin.js"
export * from "./history.js"
export * from "./outputStyle.js"
export * from "./mcp.js"
export * from "./memory.js"
export * from "./update.js"
export * from "./logQuery.js"
export * from "./settings.js"
export * from "./expertMode.js"
export * from "./token.js"
export * from "./hook.js"
export * from "./subagent.js"
export * from "./generationStatus.js"
export * from "./timing.js"
export * from "./notice.js"
export * from "./capabilities.js"
export * from "./modelRouting.js"
export * from "./sessionChanges.js"

/**
 * 顶层 union — 把所有域 union 的 .options 展开合并。
 * 加新域：import 新 union → export * from → 把新 union.options 加进 [...] 内。
 */
export const FromWebviewSchema = z.union([
  ...ChatFromWebviewSchema.options,
  ...PermissionFromWebviewSchema.options,
  ...AuthFromWebviewSchema.options,
  ...FilesFromWebviewSchema.options,
  ...SlashCommandsFromWebviewSchema.options,
  ...SkillsFromWebviewSchema.options,
  ...PluginFromWebviewSchema.options,
  ...HistoryFromWebviewSchema.options,
  ...OutputStyleFromWebviewSchema.options,
  ...McpFromWebviewSchema.options,
  ...MemoryFromWebviewSchema.options,
  ...UpdateFromWebviewSchema.options,
  ...LogQueryFromWebviewSchema.options,
  ...SettingsFromWebviewSchema.options,
  ...ExpertModeFromWebviewSchema.options,
  ...ModelRoutingFromWebviewSchema.options,
  ...SessionChangesFromWebviewSchema.options,
])
export type FromWebview = z.infer<typeof FromWebviewSchema>
export type WebviewMessage = FromWebview

export const FromExtensionSchema = z.union([
  ...ChatFromExtensionSchema.options,
  ...PermissionFromExtensionSchema.options,
  ...AuthFromExtensionSchema.options,
  ...FilesFromExtensionSchema.options,
  ...SlashCommandsFromExtensionSchema.options,
  ...SkillsFromExtensionSchema.options,
  ...PluginFromExtensionSchema.options,
  ...HistoryFromExtensionSchema.options,
  ...OutputStyleFromExtensionSchema.options,
  ...McpFromExtensionSchema.options,
  ...MemoryFromExtensionSchema.options,
  ...UpdateFromExtensionSchema.options,
  ...LogQueryFromExtensionSchema.options,
  ...SettingsFromExtensionSchema.options,
  ...ExpertModeFromExtensionSchema.options,
  ...TokenFromExtensionSchema.options,
  ...HookFromExtensionSchema.options,
  ...SubagentFromExtensionSchema.options,
  ...GenerationStatusFromExtensionSchema.options,
  ...TimingFromExtensionSchema.options,
  ...NoticeFromExtensionSchema.options,
  ...CapabilitiesFromExtensionSchema.options,
  ...ModelRoutingFromExtensionSchema.options,
  ...SessionChangesFromExtensionSchema.options,
])
export type FromExtension = z.infer<typeof FromExtensionSchema>
export type ExtensionMessage = FromExtension

/**
 * 运行时校验入口。debug 模式开启即可。
 *
 * 设计：safeParse 而非 parse，永远不抛——校验失败返回 null + log，不阻塞业务。
 * 哲学：协议层是"早期警告系统"而非"硬性 gate"。生产可关。
 */
export function parseFromWebview(raw: unknown): FromWebview | null {
  const r = FromWebviewSchema.safeParse(raw)
  return r.success ? r.data : null
}

export function parseFromExtension(raw: unknown): FromExtension | null {
  const r = FromExtensionSchema.safeParse(raw)
  return r.success ? r.data : null
}
