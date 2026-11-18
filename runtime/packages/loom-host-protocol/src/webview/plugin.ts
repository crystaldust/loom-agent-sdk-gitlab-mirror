import { z } from "zod"
import {
  PluginInfoSchema,
  MarketplaceInfoSchema,
  AvailablePluginSchema,
} from "../data/plugin.js"
export type { PluginInfo, MarketplaceInfo, AvailablePlugin } from "../data/plugin.js"
export { PluginInfoSchema, MarketplaceInfoSchema, AvailablePluginSchema }

// ===== op 参数（pluginMgr:op 内嵌的 kind 判别 union） =====
const UiScopeSchema = z.enum(["user", "project", "local"])

export const PluginMgrOpArgsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("install"), id: z.string(), scope: UiScopeSchema }),
  z.object({ kind: z.literal("uninstall"), id: z.string(), scope: UiScopeSchema, keepData: z.boolean().optional() }),
  z.object({ kind: z.literal("enable"), id: z.string(), scope: UiScopeSchema.optional() }),
  z.object({ kind: z.literal("disable"), id: z.string(), scope: UiScopeSchema.optional() }),
  z.object({ kind: z.literal("addMarketplace"), source: z.string(), scope: UiScopeSchema, sparse: z.array(z.string()).optional() }),
  z.object({ kind: z.literal("removeMarketplace"), name: z.string() }),
  z.object({ kind: z.literal("refreshMarketplace"), name: z.string().optional() }),
])
export type PluginMgrOpArgs = z.infer<typeof PluginMgrOpArgsSchema>

// ===== Webview → Host =====
export const PluginMgrListSchema = z.object({ type: z.literal("pluginMgr:list") })

export const PluginMgrOpSchema = z.object({
  type: z.literal("pluginMgr:op"),
  opId: z.string(),
  op: PluginMgrOpArgsSchema,
})

export const PluginMgrOpenSettingsSchema = z.object({
  type: z.literal("pluginMgr:openEnabledCommandSources"),
})

// 请求可装清单。CLI 调用 plugin list --available --json 一次返回所有市场，
// 前端按 marketplaceName 分组缓存
export const PluginMgrListAvailableSchema = z.object({
  type: z.literal("pluginMgr:listAvailable"),
})

// ===== Host → Webview =====
export const PluginMgrStateSchema = z.object({
  type: z.literal("pluginMgr:state"),
  plugins: z.array(PluginInfoSchema),
  marketplaces: z.array(MarketplaceInfoSchema),
  loading: z.boolean(),
  error: z.string().optional(),
})

export const PluginMgrOpProgressSchema = z.object({
  type: z.literal("pluginMgr:opProgress"),
  opId: z.string(),
  message: z.string(),
})

// 注意：opDone 有 ok=true / ok=false 两个 TS variant，但 type 字段相同。
// 用 z.discriminatedUnion("type") 在顶层会冲突，所以这里把它压成单 schema，
// error 设为 optional；ok=false 时 error 必有的运行时不变量靠业务代码维护。
export const PluginMgrOpDoneSchema = z.object({
  type: z.literal("pluginMgr:opDone"),
  opId: z.string(),
  ok: z.boolean(),
  error: z.string().optional(), // ok=false 时存在；schema 不强制此跨字段约束
})

export const PluginMgrEnvSchema = z.object({
  type: z.literal("pluginMgr:env"),
  hasWorkspaceFolder: z.boolean(),
  enabledCommandSourcesHasPlugin: z.boolean(),
})

export const PluginMgrAvailableSchema = z.object({
  type: z.literal("pluginMgr:available"),
  items: z.array(AvailablePluginSchema),
  loading: z.boolean(),
  error: z.string().optional(),
})

// ===== 域级 union =====
export const PluginFromWebviewSchema = z.discriminatedUnion("type", [
  PluginMgrListSchema,
  PluginMgrOpSchema,
  PluginMgrOpenSettingsSchema,
  PluginMgrListAvailableSchema,
])
export type PluginFromWebview = z.infer<typeof PluginFromWebviewSchema>

export const PluginFromExtensionSchema = z.discriminatedUnion("type", [
  PluginMgrStateSchema,
  PluginMgrOpProgressSchema,
  PluginMgrOpDoneSchema,
  PluginMgrEnvSchema,
  PluginMgrAvailableSchema,
])
export type PluginFromExtension = z.infer<typeof PluginFromExtensionSchema>
