import { z } from "zod"
import {
  McpServerStatusSchema,
  McpServerToolInfoSchema,
  McpServerInfoSchema,
  McpStatusUpdateSchema,
  McpServerEntrySchema,
  McpServerHashSchema,
} from "../data/mcp.js"
export type {
  McpServerStatus,
  McpServerToolInfo,
  McpServerInfo,
  McpStatusUpdate,
  McpServerEntry,
} from "../data/mcp.js"
export {
  McpServerStatusSchema,
  McpServerToolInfoSchema,
  McpServerInfoSchema,
  McpStatusUpdateSchema,
  McpServerEntrySchema,
  McpServerHashSchema,
}

// ===== Webview → Host =====
export const McpReadySchema = z.object({ type: z.literal("mcp:ready") })
export const McpSetActiveTabSchema = z.object({
  type: z.literal("mcp:setActiveTab"),
  tab: z.enum(["servers", "tools", "config"]),
})
export const McpSetDisabledSchema = z.object({
  type: z.literal("mcp:setDisabled"),
  name: z.string(),
  disabled: z.boolean(),
  baseServerHash: McpServerHashSchema,
})
export const McpReconnectServerSchema = z.object({
  type: z.literal("mcp:reconnectServer"),
  name: z.string(),
})
export const McpOpenOAuthUrlSchema = z.object({
  type: z.literal("mcp:openOAuthUrl"),
  url: z.string(),
})
export const McpLoadServerSchema = z.object({
  type: z.literal("mcp:loadServer"),
  name: z.string(),
})
const McpSaveNewServerSchema = z.object({
  type: z.literal("mcp:saveServer"),
  originalName: z.undefined().optional(),
  name: z.string(),
  entry: McpServerEntrySchema,
  baseServerHash: McpServerHashSchema.optional(),
})
const McpSaveExistingServerSchema = z.object({
  type: z.literal("mcp:saveServer"),
  originalName: z.string(),
  name: z.string(),
  entry: McpServerEntrySchema,
  baseServerHash: McpServerHashSchema,
})
export const McpSaveServerSchema = z.union([McpSaveNewServerSchema, McpSaveExistingServerSchema])
export const McpDeleteServerSchema = z.object({
  type: z.literal("mcp:deleteServer"),
  name: z.string(),
  baseServerHash: McpServerHashSchema,
})
export const McpReloadSchema = z.object({
  type: z.literal("mcp:reload"),
  silent: z.boolean().optional(),
})

// ===== Host → Webview =====
export const McpSnapshotSchema = z.object({
  type: z.literal("mcp:snapshot"),
  data: McpStatusUpdateSchema,
  configPath: z.string(),
})
export const McpToastSchema = z.object({
  type: z.literal("mcp:toast"),
  level: z.enum(["info", "error"]),
  message: z.string(),
})
const McpEditServerEntryDataSchema = z.object({
  type: z.literal("mcp:editServerData"),
  name: z.string(),
  entry: McpServerEntrySchema,
  baseServerHash: McpServerHashSchema,
})
const McpEditServerMissingDataSchema = z.object({
  type: z.literal("mcp:editServerData"),
  name: z.string(),
  entry: z.null(),
})
const McpEditServerErrorDataSchema = z.object({
  type: z.literal("mcp:editServerData"),
  name: z.string(),
  error: z.string(),
})
export const McpEditServerDataSchema = z.union([
  McpEditServerEntryDataSchema,
  McpEditServerMissingDataSchema,
  McpEditServerErrorDataSchema,
])

// ===== 域级 union =====
export const McpFromWebviewSchema = z.union([
  McpReadySchema,
  McpSetActiveTabSchema,
  McpSetDisabledSchema,
  McpReconnectServerSchema,
  McpOpenOAuthUrlSchema,
  McpLoadServerSchema,
  McpSaveServerSchema,
  McpDeleteServerSchema,
  McpReloadSchema,
])
export type McpFromWebview = z.infer<typeof McpFromWebviewSchema>

export const McpFromExtensionSchema = z.union([
  McpSnapshotSchema,
  McpToastSchema,
  McpEditServerDataSchema,
])
export type McpFromExtension = z.infer<typeof McpFromExtensionSchema>
