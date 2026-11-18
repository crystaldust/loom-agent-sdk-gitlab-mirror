import { z } from "zod"

export const HistoryItemDataSchema = z.object({
  id: z.string(),
  title: z.string(),
  timestamp: z.number(),
  messageCount: z.number(),
})
export type HistoryItemData = z.infer<typeof HistoryItemDataSchema>
