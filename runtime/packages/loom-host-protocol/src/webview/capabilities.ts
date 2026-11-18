import { z } from "zod"
import { AdeCapabilitiesDataSchema } from "../data/capabilities.js"
export type { AdeCapabilitiesData, KnownMultimodalSupport } from "../data/capabilities.js"
export { AdeCapabilitiesDataSchema, KNOWN_MULTIMODAL_SUPPORT } from "../data/capabilities.js"

// ===== Host → Webview =====
/**
 * ade_capabilities 事件的 webview envelope（spec 2026-08-04-multimodal-client-orchestration §5）。
 *
 * 由 translator-map 的 trivial 条目 codegen 产出（`{ type, data }` 是 trivial translator 的固定外壳），
 * 每 turn 起点一帧 + 运行中降级补发；webview 幂等收敛，据此门控附图入口。
 */
export const AdeCapabilitiesMessageSchema = z.object({
  type: z.literal("adeCapabilities"),
  data: AdeCapabilitiesDataSchema,
})
export type AdeCapabilitiesMessage = z.infer<typeof AdeCapabilitiesMessageSchema>

export const ImageContextMessageSchema = z.object({
  type: z.literal("imageContext"),
  data: z.object({
    sourceMessageId: z.string(),
    toolUseId: z.string().optional(),
    status: z.string(),
    text: z.string(),
    errorCode: z.string().optional(),
  }),
})

// ===== 域级 union =====
// capabilities 域只有 host → webview 一个方向；webview → host 暂无消息，用 z.never 占位
export const CapabilitiesFromWebviewSchema = z.never()
export type CapabilitiesFromWebview = z.infer<typeof CapabilitiesFromWebviewSchema>

export const CapabilitiesFromExtensionSchema = z.discriminatedUnion("type", [AdeCapabilitiesMessageSchema, ImageContextMessageSchema])
export type CapabilitiesFromExtension = z.infer<typeof CapabilitiesFromExtensionSchema>
