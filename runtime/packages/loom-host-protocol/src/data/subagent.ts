import { z } from "zod"

export const ToolStatsSchema = z.object({
  readCount: z.number(),
  searchCount: z.number(),
  bashCount: z.number(),
  editFileCount: z.number(),
  linesAdded: z.number(),
  linesRemoved: z.number(),
  otherToolCount: z.number(),
})
export type ToolStats = z.infer<typeof ToolStatsSchema>

const sourceTruncationFields = {
  sourceTruncated: z.boolean().optional(),
  originalBytes: z.number().int().nonnegative().optional(),
}

export const SubagentTimelineEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string(), timestamp: z.number(), ...sourceTruncationFields }),
  z.object({ kind: z.literal("thinking"), text: z.string(), timestamp: z.number(), ...sourceTruncationFields }),
  z.object({
    kind: z.literal("tool_use"),
    toolUseId: z.string(),
    name: z.string(),
    input: z.unknown(),
    inputPreview: z.string().optional(),
    timestamp: z.number(),
    ...sourceTruncationFields,
  }),
  z.object({
    kind: z.literal("tool_result"),
    toolUseId: z.string(),
    content: z.string(),
    isError: z.boolean().optional(),
    timestamp: z.number(),
    ...sourceTruncationFields,
  }),
  z.object({
    kind: z.literal("stats"),
    toolStats: ToolStatsSchema,
    timestamp: z.number(),
  }),
])
export type SubagentTimelineEntry = z.infer<typeof SubagentTimelineEntrySchema>

export const SubagentTimelineUpdateSchema = z.object({
  rootToolUseId: z.string(),
  entries: z.array(SubagentTimelineEntrySchema),
  omittedCount: z.number().int().nonnegative().optional(),
})
export type SubagentTimelineUpdate = z.infer<typeof SubagentTimelineUpdateSchema>
