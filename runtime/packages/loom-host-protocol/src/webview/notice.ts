import { z } from "zod"

/** host → webview 的错误 / 通知 banner 意图消息（与现有 chat `error` 消息并存）。 */
export const ErrorNoticeMessageSchema = z.object({
  type: z.literal("errorNotice"),
  code: z.string(),
  severity: z.string(),
  message: z.string(),
  suggestedAction: z.string().optional(),
  timestamp: z.number().optional(),
  terminal: z.boolean().optional(),
  diagnosticId: z.string().optional(),
  retryable: z.boolean().optional(),
})
export type ErrorNoticeMessage = z.infer<typeof ErrorNoticeMessageSchema>

// ===== 域级 union =====
// notice 域只有 host → webview 一个方向；webview → host 暂无消息，用 z.never 占位
export const NoticeFromWebviewSchema = z.never()
export type NoticeFromWebview = z.infer<typeof NoticeFromWebviewSchema>

export const NoticeFromExtensionSchema = z.discriminatedUnion("type", [ErrorNoticeMessageSchema])
export type NoticeFromExtension = z.infer<typeof NoticeFromExtensionSchema>
