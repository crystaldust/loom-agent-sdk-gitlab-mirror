import { z } from "zod"
import { OutputStyleInfoSchema } from "../data/outputStyle.js"
export type { OutputStyleInfo } from "../data/outputStyle.js"
export { OutputStyleInfoSchema }

// ===== Webview → Host =====
export const SetOutputStyleSchema = z.object({
  type: z.literal("setOutputStyle"),
  name: z.string(),
})

// ===== Host → Webview =====
export const OutputStylesSchema = z.object({
  type: z.literal("outputStyles"),
  data: z.object({
    styles: z.array(OutputStyleInfoSchema),
    current: z.string(),
  }),
})

export const OutputStyleErrorSchema = z.object({
  type: z.literal("outputStyleError"),
  error: z.string(),
})

// ===== 域级 union =====
export const OutputStyleFromWebviewSchema = z.discriminatedUnion("type", [SetOutputStyleSchema])
export type OutputStyleFromWebview = z.infer<typeof OutputStyleFromWebviewSchema>

export const OutputStyleFromExtensionSchema = z.discriminatedUnion("type", [
  OutputStylesSchema,
  OutputStyleErrorSchema,
])
export type OutputStyleFromExtension = z.infer<typeof OutputStyleFromExtensionSchema>
