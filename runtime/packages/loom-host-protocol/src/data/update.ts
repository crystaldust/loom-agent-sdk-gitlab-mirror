import { z } from "zod"

export const UpdateAvailableSchema = z.object({
  type: z.literal("updateAvailable"),
  version: z.string(),
  notes: z.string(),
})
export type UpdateAvailable = z.infer<typeof UpdateAvailableSchema>
