import { z } from "zod"

// 单一来源：消费方既能拿到 const 数组（filter / iterate），又能拿到 zod schema 和 TS type
export const ALL_COMMAND_SOURCES = [
  "builtin",
  "loom-skill",
  "user-skill",
  "managed-skill",
  "bundled",
  "plugin",
  "plugin-skill",
  "skill", // 向后兼容
  // MCP server 暴露的 prompt 命令（内核 mapCommandSource 产出 'mcp'，两条下发线一致）。
  // 注意它**不是**用户可勾选的命令源：MCP 命令的开关就是 MCP server 自身的启停，
  // 故不进 loom.enabledCommandSources 的默认数组（见 services/loomHostSettings.ts 那条 8 项默认，
  // 以及 tabProvider.getEnabledCommandSources 里对 'mcp' 的强制放行 + 理由）。
  "mcp",
  "acp",
] as const

export const SlashCommandSourceSchema = z.enum(ALL_COMMAND_SOURCES)
export type SlashCommandSource = z.infer<typeof SlashCommandSourceSchema>

export const SlashCommandScopeSchema = z.enum(["project", "user"])
export type SlashCommandScope = z.infer<typeof SlashCommandScopeSchema>

export interface SlashCommandCacheIdentity {
  source?: string
  scope?: string
}

const USER_CACHEABLE_SOURCES = new Set(["loom-skill", "user-skill", "skill"])

export function isGloballyCacheableSlashCommand(
  command: SlashCommandCacheIdentity,
): boolean {
  if (command.scope === "project") return false
  if (command.source === "builtin" || command.source === "bundled") return true
  return command.scope === "user" && USER_CACHEABLE_SOURCES.has(command.source ?? "")
}

export const SlashCommandHookDeclarationSchema = z.object({
  event: z.string(),
  matcher: z.string().optional(),
  command: z.string(),
  type: z.string().optional(),
})
export type SlashCommandHookDeclaration = z.infer<typeof SlashCommandHookDeclarationSchema>

export const SlashCommandInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: SlashCommandSourceSchema,
  argumentHint: z.string().optional(),
  scope: SlashCommandScopeSchema.optional(),
  loadTimeMs: z.number().optional(),
  hooks: z.array(SlashCommandHookDeclarationSchema).optional(),
})
export type SlashCommandInfo = z.infer<typeof SlashCommandInfoSchema>
