import { z } from "zod"

export const OutputStyleInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: z.string(),
  isForcedByPlugin: z.boolean().optional(),
})
export type OutputStyleInfo = z.infer<typeof OutputStyleInfoSchema>
