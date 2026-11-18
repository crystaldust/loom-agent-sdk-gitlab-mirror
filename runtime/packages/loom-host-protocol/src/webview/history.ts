import { z } from "zod"
import { HistoryItemDataSchema } from "../data/history.js"
import {
  SessionForkOriginSchema,
  SessionForkChildSummarySchema,
} from "../data/conversationFork.js"
export type { HistoryItemData } from "../data/history.js"
export type { SessionForkOrigin, SessionForkChildSummary } from "../data/conversationFork.js"
export { HistoryItemDataSchema, SessionForkOriginSchema, SessionForkChildSummarySchema }

// ===== Webview → Host =====
export const NewSessionSchema = z.object({ type: z.literal("newSession") })
export const LoadHistorySchema = z.object({
  type: z.literal("loadHistory"),
  silent: z.boolean().optional(),
})
export const ResumeSessionSchema = z.object({
  type: z.literal("resumeSession"),
  sessionId: z.string(),
})
export const DeleteSessionSchema = z.object({
  type: z.literal("deleteSession"),
  sessionId: z.string(),
})
export const ExportSessionSchema = z.object({
  type: z.literal("exportSession"),
  sessionId: z.string(),
})
export const RenameSessionSchema = z.object({
  type: z.literal("renameSession"),
  sessionId: z.string(),
  title: z.string(),
})
// 「查看日志」：HistoryView / HistoryPanel / ErrorStack 三处发起，宿主打开日志面板并定位该会话。
// sessionId 可选 —— ErrorStack 按钮故意不带（webview 不持有 CLI sessionId），宿主缺省退到当前会话。
export const OpenLogForSessionSchema = z.object({
  type: z.literal("openLogForSession"),
  sessionId: z.string().optional(),
})
export const ForkSessionSchema = z.object({
  type: z.literal("forkSession"),
  anchorMessageId: z.string().min(1),
  requestId: z.string().min(1),
})
export type ForkSessionMessage = z.infer<typeof ForkSessionSchema>

export const OpenForkOriginSchema = z.object({
  type: z.literal("openForkOrigin"),
  sourceSessionId: z.string().min(1),
  sourceAnchorMessageId: z.string().min(1),
})
export type OpenForkOriginMessage = z.infer<typeof OpenForkOriginSchema>

export const OpenForkChildSchema = z.object({
  type: z.literal("openForkChild"),
  childSessionId: z.string().min(1),
})
export type OpenForkChildMessage = z.infer<typeof OpenForkChildSchema>

// ===== Host → Webview =====
export const HistoryListSchema = z.object({
  type: z.literal("historyList"),
  data: z.array(HistoryItemDataSchema),
  silent: z.boolean().optional(),
})

export const SessionForkStateSchema = z.object({
  type: z.literal("sessionForkState"),
  sessionId: z.string().optional(),
  requestId: z.string().optional(),
  status: z.enum(["succeeded", "failed"]).optional(),
  error: z.string().optional(),
  forkOrigin: SessionForkOriginSchema.optional(),
  forkableMessageIds: z.array(z.string()),
  forkChildren: z.array(SessionForkChildSummarySchema),
})
export type SessionForkStateMessage = z.infer<typeof SessionForkStateSchema>

export const ScrollToMessageSchema = z.object({
  type: z.literal("scrollToMessage"),
  messageId: z.string().min(1),
})
export type ScrollToMessageCommand = z.infer<typeof ScrollToMessageSchema>

// ===== 域级 union =====
export const HistoryFromWebviewSchema = z.discriminatedUnion("type", [
  NewSessionSchema,
  LoadHistorySchema,
  ResumeSessionSchema,
  DeleteSessionSchema,
  ExportSessionSchema,
  RenameSessionSchema,
  OpenLogForSessionSchema,
  ForkSessionSchema,
  OpenForkOriginSchema,
  OpenForkChildSchema,
])
export type HistoryFromWebview = z.infer<typeof HistoryFromWebviewSchema>

export const HistoryFromExtensionSchema = z.discriminatedUnion("type", [
  HistoryListSchema,
  SessionForkStateSchema,
  ScrollToMessageSchema,
])
export type HistoryFromExtension = z.infer<typeof HistoryFromExtensionSchema>
