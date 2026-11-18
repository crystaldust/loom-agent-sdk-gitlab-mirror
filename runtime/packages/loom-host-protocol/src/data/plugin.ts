import { z } from "zod"

// ===== plugin/marketplace 数据载荷（passthrough：上游字段未来可加，schema 不报错） =====
// 与 src/plugins/schemas.ts 中 PluginInfoSchema / MarketplaceInfoSchema 对齐。
// 如改字段，两侧同步改（src/plugins/schemas.ts 用于 runtime 解析 CLI 输出，
// 此处用于 webview 协议消息体校验）。

export const PluginInfoSchema = z.object({
  id: z.string(),
  version: z.string(),
  scope: z.enum(["user", "project", "local", "session"]),
  enabled: z.boolean(),
  installPath: z.string(),
  installedAt: z.string().optional(),
  lastUpdated: z.string().optional(),
  projectPath: z.string().optional(),
  mcpServers: z.record(z.unknown()).optional(),
  errors: z.array(z.string()).optional(),
}).passthrough()
export type PluginInfo = z.infer<typeof PluginInfoSchema>

export const MarketplaceInfoSchema = z.object({
  name: z.string(),
  source: z.enum(["github", "git", "url", "directory", "file"]),
  repo: z.string().optional(),
  url: z.string().optional(),
  path: z.string().optional(),
  installLocation: z.string().optional(),
}).passthrough()
export type MarketplaceInfo = z.infer<typeof MarketplaceInfoSchema>

// CLI plugin list --available --json 返回的 available[] 元素载荷
// 与 src/plugins/schemas.ts 的 AvailablePluginSchema 对齐
export const AvailablePluginSchema = z.object({
  pluginId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  marketplaceName: z.string(),
  version: z.string().optional(),
  installCount: z.number().optional(),
}).passthrough()
export type AvailablePlugin = z.infer<typeof AvailablePluginSchema>
