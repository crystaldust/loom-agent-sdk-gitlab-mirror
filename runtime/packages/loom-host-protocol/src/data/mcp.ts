import { z } from "zod"

export const McpServerHashSchema = z.string().regex(/^[a-f0-9]{64}$/i)

export const McpServerStatusSchema = z.enum(["pending", "connected", "failed", "needs-auth", "disabled"])
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>

export const McpServerToolInfoSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  annotations: z.object({
    readOnly: z.boolean().optional(),
    destructive: z.boolean().optional(),
    openWorld: z.boolean().optional(),
  }).optional(),
})
export type McpServerToolInfo = z.infer<typeof McpServerToolInfoSchema>

export const McpServerInfoSchema = z.object({
  name: z.string(),
  status: McpServerStatusSchema,
  config: z.object({
    type: z.enum(["stdio", "sse", "http", "ws", "sdk", "loom-proxy"]),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    url: z.string().optional(),
  }).optional(),
  tools: z.array(McpServerToolInfoSchema).optional(),
  error: z.string().optional(),
  scope: z.string().optional(),
  oauthUrl: z.string().optional(),
  baseServerHash: McpServerHashSchema.optional(),
  lastUpdatedAt: z.number().optional(),
})
export type McpServerInfo = z.infer<typeof McpServerInfoSchema>

export const McpStatusUpdateSchema = z.object({
  servers: z.array(McpServerInfoSchema),
  lastUpdatedAt: z.number(),
})
export type McpStatusUpdate = z.infer<typeof McpStatusUpdateSchema>

export const McpServerEntrySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stdio"),
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    disabled: z.boolean().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("http"),
    url: z.string(),
    headers: z.record(z.string()).optional(),
    disabled: z.boolean().optional(),
  }).passthrough(),
  z.object({
    type: z.literal("sse"),
    url: z.string(),
    headers: z.record(z.string()).optional(),
    disabled: z.boolean().optional(),
  }).passthrough(),
])
export type McpServerEntry = z.infer<typeof McpServerEntrySchema>

/** MCP server entry 的受管字段全集（跨宿主 SSOT）：mergeServerEntryForSave 用它区分
 *  "受管字段（以表单为准，允许清空）" 与 "未知字段（保留盘上值）"。由 union 各变体的
 *  shape 派生——schema 加字段自动进入此集合，不会漏成"未知字段"导致旧盘上值在保存时
 *  静默复活。Kotlin / C# 的平行副本靠 contract 测试对齐本常量。 */
export const MCP_MANAGED_ENTRY_FIELDS: readonly string[] = Object.freeze([
  ...new Set(McpServerEntrySchema.options.flatMap((option) => Object.keys(option.shape))),
])
