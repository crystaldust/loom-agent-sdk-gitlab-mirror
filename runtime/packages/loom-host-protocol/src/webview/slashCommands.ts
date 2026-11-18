import { z } from "zod"
import {
  ALL_COMMAND_SOURCES,
  SlashCommandSourceSchema,
  SlashCommandScopeSchema,
  SlashCommandHookDeclarationSchema,
  SlashCommandInfoSchema,
} from "../data/slashCommands.js"
export type {
  SlashCommandSource,
  SlashCommandScope,
  SlashCommandHookDeclaration,
  SlashCommandInfo,
} from "../data/slashCommands.js"
export {
  ALL_COMMAND_SOURCES,
  SlashCommandSourceSchema,
  SlashCommandScopeSchema,
  SlashCommandHookDeclarationSchema,
  SlashCommandInfoSchema,
}

// ===== Webview → Host =====
export const ReloadCommandsSchema = z.object({ type: z.literal("reloadCommands") })

// ===== Host → Webview =====
export const SlashCommandsSchema = z.object({
  type: z.literal("slashCommands"),
  data: z.array(SlashCommandInfoSchema),
})

// ===== 域级 union =====
export const SlashCommandsFromWebviewSchema = z.discriminatedUnion("type", [ReloadCommandsSchema])
export type SlashCommandsFromWebview = z.infer<typeof SlashCommandsFromWebviewSchema>

export const SlashCommandsFromExtensionSchema = z.discriminatedUnion("type", [SlashCommandsSchema])
export type SlashCommandsFromExtension = z.infer<typeof SlashCommandsFromExtensionSchema>
