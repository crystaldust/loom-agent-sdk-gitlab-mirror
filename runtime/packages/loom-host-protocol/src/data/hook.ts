import { z } from "zod"

export const HookEventDataSchema = z.object({
  hookId: z.string(),
  hookName: z.string(),
  hookEvent: z.string(),
  status: z.enum(["running", "success", "error"]),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  output: z.string().optional(),
  exitCode: z.number().optional(),
  timestamp: z.number(),
})
export type HookEventData = z.infer<typeof HookEventDataSchema>
