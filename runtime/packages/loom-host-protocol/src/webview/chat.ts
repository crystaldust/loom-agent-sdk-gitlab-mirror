import { z } from "zod"
import {
  ImageBlockDataSchema,
  ChatMessageDataSchema,
  ToolCardDataSchema,
  ToolCardUpdateDataSchema,
  ThinkingDataSchema,
  FileChangeDataSchema,
  ChangeSummaryDataSchema,
  TaskItemDataSchema,
} from "../data/chat.js"
export type {
  ImageBlockData,
  ChatMessageData,
  ToolCardData,
  ToolCardUpdateData,
  ThinkingData,
  FileChangeData,
  ChangeSummaryData,
  TaskItemData,
} from "../data/chat.js"
export {
  ImageBlockDataSchema,
  ChatMessageDataSchema,
  ToolCardDataSchema,
  ToolCardUpdateDataSchema,
  ThinkingDataSchema,
  FileChangeDataSchema,
  ChangeSummaryDataSchema,
  TaskItemDataSchema,
}

/**
 * Chat 域消息 schema。
 *
 * 设计要点：
 * 1. 用 z.discriminatedUnion("type", [...]) 替代 z.union，运行时报错带明确字段提示
 * 2. TS 类型由 z.infer 反推，禁止手写——单一来源
 * 3. timestamp 一律 z.number()（毫秒时间戳），不接受 Date / ISO string
 * 4. 工具调用 input 这种动态字段用 z.record(z.unknown())，不强行约束
 * 5. 兼容字段未来添加用 .optional()，破坏性变更才升 HOST_PROTOCOL_VERSION major
 */

// ===== Webview → Host =====

export const SendMessageSchema = z.object({
  type: z.literal("sendMessage"),
  text: z.string(),
  images: z.array(ImageBlockDataSchema).optional(),
})
export type SendMessage = z.infer<typeof SendMessageSchema>

export const CancelSchema = z.object({
  type: z.literal("cancel"),
})
export type Cancel = z.infer<typeof CancelSchema>

export const ReadySchema = z.object({
  type: z.literal("ready"),
  /**
   * webview 声明的能力（spec 2026-09-07-composer-diff-summary §7 宿主与 webview 握手）。
   * optional：旧 webview 不带此字段照常解析；宿主仅向声明支持的 webview 发送新域消息
   * （如 session-changes-v1 → sessionChangesBinding / sessionChanges）。已知值见
   * data/sessionChanges.ts 的 KNOWN_WEBVIEW_SESSION_CHANGES_CAPABILITIES（forward-compat：
   * schema 不枚举，未知能力字符串照常通过）。
   */
  capabilities: z.array(z.string()).optional(),
})
export type Ready = z.infer<typeof ReadySchema>

export const RetrySchema = z.object({
  type: z.literal("retry"),
})
export type Retry = z.infer<typeof RetrySchema>

export const ChatHistoryPushSchema = z.object({
  type: z.literal("chatHistoryPush"),
  text: z.string(),
})
export type ChatHistoryPush = z.infer<typeof ChatHistoryPushSchema>

// ===== Host → Webview =====

export const ChatMessageSchema = z.object({
  type: z.literal("chatMessage"),
  data: ChatMessageDataSchema,
})
export type ChatMessage = z.infer<typeof ChatMessageSchema>

export const LoadingSchema = z.object({
  type: z.literal("loading"),
  active: z.boolean(),
})
export type Loading = z.infer<typeof LoadingSchema>

export const ChatSurfaceVisibilitySchema = z.object({
  type: z.literal("chatSurfaceVisibility"),
  active: z.boolean(),
})
export type ChatSurfaceVisibility = z.infer<typeof ChatSurfaceVisibilitySchema>

export const ClearChatSchema = z.object({
  type: z.literal("clearChat"),
})
export type ClearChat = z.infer<typeof ClearChatSchema>

export const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  message: z.string(),
  level: z.enum(["fatal", "transient", "warn"]).optional(),
  timestamp: z.number().optional(),
  origin: z.literal("result").optional(),
  /** 这条 error 是「发送被拒绝」（并发上限 / CLI 未就绪 / busy）。webview 据此回滚刚乐观
   *  渲染的 user 气泡并还原输入框，避免「看着发了其实没发」。仅 webview 发起的发送会带。 */
  sendRejected: z.boolean().optional(),
})
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>

export const ToolCardSchema = z.object({
  type: z.literal("toolCard"),
  data: ToolCardDataSchema,
})
export type ToolCard = z.infer<typeof ToolCardSchema>

export const ToolCardUpdateSchema = z.object({
  type: z.literal("toolCardUpdate"),
  data: ToolCardUpdateDataSchema,
})
export type ToolCardUpdate = z.infer<typeof ToolCardUpdateSchema>

export const ThinkingSchema = z.object({
  type: z.literal("thinking"),
  data: ThinkingDataSchema,
})
export type Thinking = z.infer<typeof ThinkingSchema>

export const ThinkingDeltaSchema = z.object({
  type: z.literal("thinkingDelta"),
  data: z.object({ id: z.string(), delta: z.string() }),
})
export type ThinkingDelta = z.infer<typeof ThinkingDeltaSchema>

export const ChangeSummarySchema = z.object({
  type: z.literal("changeSummary"),
  data: z.array(FileChangeDataSchema),
  // optional 保持旧宿主 / 旧会话兼容；新宿主用它们恢复实时与历史重放的同一时间线语义。
  toolUseId: z.string().optional(),
  timestamp: z.number().optional(),
})
export type ChangeSummary = z.infer<typeof ChangeSummarySchema>

export const ChatHistoryInitSchema = z.object({
  type: z.literal("chatHistoryInit"),
  data: z.array(z.string()),
})
export type ChatHistoryInit = z.infer<typeof ChatHistoryInitSchema>

export const InjectToInputSchema = z.object({
  type: z.literal("injectToInput"),
  text: z.string(),
})
export type InjectToInput = z.infer<typeof InjectToInputSchema>

export const CancelStartedSchema = z.object({
  type: z.literal("cancelStarted"),
})
export type CancelStarted = z.infer<typeof CancelStartedSchema>

export const CancelCompletedSchema = z.object({
  type: z.literal("cancelCompleted"),
  reason: z.enum(["graceful", "forced", "respawn-failed", "inject-failed"]),
  restartMs: z.number().optional(),
  /** Stop 发生在消息尚未提交给 CLI 的准备阶段；webview 应回滚乐观气泡并还原草稿。 */
  sendRejected: z.boolean().optional(),
})
export type CancelCompleted = z.infer<typeof CancelCompletedSchema>

// ===== 域级 union =====

export const ChatFromWebviewSchema = z.discriminatedUnion("type", [
  SendMessageSchema,
  CancelSchema,
  ReadySchema,
  RetrySchema,
  ChatHistoryPushSchema,
])
export type ChatFromWebview = z.infer<typeof ChatFromWebviewSchema>

export const ChatFromExtensionSchema = z.discriminatedUnion("type", [
  ChatMessageSchema,
  LoadingSchema,
  ChatSurfaceVisibilitySchema,
  ClearChatSchema,
  ErrorMessageSchema,
  ToolCardSchema,
  ToolCardUpdateSchema,
  ThinkingSchema,
  ThinkingDeltaSchema,
  ChangeSummarySchema,
  ChatHistoryInitSchema,
  InjectToInputSchema,
  CancelStartedSchema,
  CancelCompletedSchema,
])
export type ChatFromExtension = z.infer<typeof ChatFromExtensionSchema>
