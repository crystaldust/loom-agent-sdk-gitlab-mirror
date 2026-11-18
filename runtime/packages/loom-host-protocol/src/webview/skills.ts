import { z } from "zod"
import { SlashCommandScopeSchema } from "./slashCommands.js"
import {
  SkillLoadErrorSchema,
  CustomSkillItemSchema,
  RemoteSkillItemSchema,
  CustomSkillsDataSchema,
} from "../data/skills.js"
export type {
  SkillLoadError,
  CustomSkillItem,
  RemoteSkillItem,
  CustomSkillsData,
} from "../data/skills.js"
export {
  SkillLoadErrorSchema,
  CustomSkillItemSchema,
  RemoteSkillItemSchema,
  CustomSkillsDataSchema,
}

// ===== Webview → Host =====
export const LoadCustomSkillsSchema = z.object({ type: z.literal("loadCustomSkills") })
export const OpenCustomSkillSchema = z.object({
  type: z.literal("openCustomSkill"),
  skillMdPath: z.string(),
})
export const DeleteCustomSkillSchema = z.object({
  type: z.literal("deleteCustomSkill"),
  dirName: z.string(),
  displayName: z.string(),
  scope: SlashCommandScopeSchema,
})
export const SyncSkillSchema = z.object({
  type: z.literal("syncSkill"),
  skillName: z.string(),
})
export const SyncConfirmSchema = z.object({
  type: z.literal("syncConfirm"),
  skillName: z.string(),
  confirmed: z.boolean(),
})

// ===== Host → Webview =====
export const SkillLoadErrorsSchema = z.object({
  type: z.literal("skillLoadErrors"),
  data: z.array(SkillLoadErrorSchema),
})
export const CustomSkillsSchema = z.object({
  type: z.literal("customSkills"),
  data: CustomSkillsDataSchema,
})
export const SyncConflictSchema = z.object({
  type: z.literal("syncConflict"),
  skillName: z.string(),
})
export const SyncResultSchema = z.object({
  type: z.literal("syncResult"),
  skillName: z.string(),
  success: z.boolean(),
  error: z.string().optional(),
})

// ===== 域级 union =====
export const SkillsFromWebviewSchema = z.discriminatedUnion("type", [
  LoadCustomSkillsSchema,
  OpenCustomSkillSchema,
  DeleteCustomSkillSchema,
  SyncSkillSchema,
  SyncConfirmSchema,
])
export type SkillsFromWebview = z.infer<typeof SkillsFromWebviewSchema>

export const SkillsFromExtensionSchema = z.discriminatedUnion("type", [
  SkillLoadErrorsSchema,
  CustomSkillsSchema,
  SyncConflictSchema,
  SyncResultSchema,
])
export type SkillsFromExtension = z.infer<typeof SkillsFromExtensionSchema>
