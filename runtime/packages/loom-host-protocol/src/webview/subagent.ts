import { z } from "zod"
import {
  ToolStatsSchema,
  SubagentTimelineEntrySchema,
  SubagentTimelineUpdateSchema,
} from "../data/subagent.js"
export type {
  ToolStats,
  SubagentTimelineEntry,
  SubagentTimelineUpdate,
} from "../data/subagent.js"
export { ToolStatsSchema, SubagentTimelineEntrySchema, SubagentTimelineUpdateSchema }

// ===== Host → Webview =====
export const SubagentTimelineUpdateMsgSchema = z.object({
  type: z.literal("subagentTimelineUpdate"),
  data: SubagentTimelineUpdateSchema,
})

export const SubagentTimelineEndSchema = z.object({
  type: z.literal("subagentTimelineEnd"),
  data: z.object({ rootToolUseId: z.string() }),
})

// ===== 域级 union =====
export const SubagentFromWebviewSchema = z.never()
export type SubagentFromWebview = z.infer<typeof SubagentFromWebviewSchema>

export const SubagentFromExtensionSchema = z.discriminatedUnion("type", [
  SubagentTimelineUpdateMsgSchema,
  SubagentTimelineEndSchema,
])
export type SubagentFromExtension = z.infer<typeof SubagentFromExtensionSchema>
