import { z } from "zod"
import { ApiUsageEventSchema, TokenUsageEventSchema } from "../data/token.js"
export type { ApiUsageEvent, ApiUsageData, TokenUsageEvent } from "../data/token.js"
export { ApiUsageEventSchema, TokenUsageEventSchema }

// ===== Host → Webview =====
export const TokenUsageSchema = z.object({
  type: z.literal("token:usage"),
  payload: TokenUsageEventSchema,
  tabId: z.string(),
})

export const ApiUsageSchema = z.object({
  type: z.literal("api:usage"),
  payload: ApiUsageEventSchema,
  tabId: z.string(),
})

// ===== 域级 union =====
// token 域目前只有 host → webview 一个方向；webview → host 暂无消息，用 z.never 占位
export const TokenFromWebviewSchema = z.never()
export type TokenFromWebview = z.infer<typeof TokenFromWebviewSchema>

export const TokenFromExtensionSchema = z.discriminatedUnion("type", [TokenUsageSchema, ApiUsageSchema])
export type TokenFromExtension = z.infer<typeof TokenFromExtensionSchema>
