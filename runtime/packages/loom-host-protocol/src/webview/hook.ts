import { z } from "zod"
import { HookEventDataSchema } from "../data/hook.js"
export type { HookEventData } from "../data/hook.js"
export { HookEventDataSchema }

// ===== Host → Webview =====
export const HookEventSchema = z.object({
  type: z.literal("hookEvent"),
  data: HookEventDataSchema,
})

// ===== 域级 union =====
export const HookFromWebviewSchema = z.never()
export type HookFromWebview = z.infer<typeof HookFromWebviewSchema>

export const HookFromExtensionSchema = z.discriminatedUnion("type", [HookEventSchema])
export type HookFromExtension = z.infer<typeof HookFromExtensionSchema>
