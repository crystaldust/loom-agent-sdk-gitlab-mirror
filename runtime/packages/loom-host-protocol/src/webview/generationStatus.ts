import { z } from "zod"
import { GenerationStatusEventSchema } from "../data/generationStatus.js"
export type { GenerationStatusEvent } from "../data/generationStatus.js"
export { GenerationStatusEventSchema }
export { KNOWN_SUBACTIVITY_SOURCES } from "../data/generationStatus.js"
export type { SubactivitySource } from "../data/generationStatus.js"

// ===== Host → Webview =====
export const GenerationStatusSchema = z.object({
  type: z.literal("generationStatus"),
  payload: GenerationStatusEventSchema,
  tabId: z.string(),
})

// ===== 域级 union =====
// generationStatus 域只有 host → webview 一个方向；webview → host 暂无消息，用 z.never 占位
export const GenerationStatusFromWebviewSchema = z.never()
export type GenerationStatusFromWebview = z.infer<typeof GenerationStatusFromWebviewSchema>

export const GenerationStatusFromExtensionSchema = z.discriminatedUnion("type", [GenerationStatusSchema])
export type GenerationStatusFromExtension = z.infer<typeof GenerationStatusFromExtensionSchema>
