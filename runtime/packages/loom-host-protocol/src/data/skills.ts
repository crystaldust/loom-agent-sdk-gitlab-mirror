import { z } from "zod"
import { SlashCommandScopeSchema } from "./slashCommands.js"

export const SkillLoadErrorSchema = z.object({
  skillName: z.string(),
  source: z.string(),
  file: z.string(),
  message: z.string(),
})
export type SkillLoadError = z.infer<typeof SkillLoadErrorSchema>

export const CustomSkillItemSchema = z.object({
  name: z.string(),
  description: z.string(),
  dirName: z.string(),
  skillDir: z.string(),
  skillMdPath: z.string(),
  scope: SlashCommandScopeSchema,
})
export type CustomSkillItem = z.infer<typeof CustomSkillItemSchema>

export const RemoteSkillItemSchema = z.object({
  name: z.string(),
  description: z.string(),
  availAdeRole: z.string(),
  lastUpdateTimeInMs: z.number(),
  adeNameList: z.array(z.string()),
})
export type RemoteSkillItem = z.infer<typeof RemoteSkillItemSchema>

export const CustomSkillsDataSchema = z.object({
  user: z.array(CustomSkillItemSchema),
  project: z.array(CustomSkillItemSchema),
  remote: z.array(RemoteSkillItemSchema),
  userDir: z.string(),
  projectDir: z.string().optional(),
})
export type CustomSkillsData = z.infer<typeof CustomSkillsDataSchema>
