/**
 * Per-turn latency profiling — timing 数据 schema。
 *
 * 设计文档: docs/specs/2026-06-04-per-turn-latency-profiling-design.md
 *
 * 边界:
 * - 仅存 metadata（长度/时间戳/工具名/状态），不存 prompt/工具输入参数/输出原文；
 *   例外：工具失败时可存 sanitizeErrorText 后的 errorMessage（512 字符内）。
 * - 时间戳全用 epoch ms（Date.now），便于持久化后跨进程读
 * - ToolCall 拆 awaitingMs（权限等待）+ executingMs（真正执行），无 totalMs 字段避免误读
 */
import { z } from "zod"

export const TurnStatusSchema = z.enum(["running", "completed", "cancelled", "errored"])
export type TurnStatus = z.infer<typeof TurnStatusSchema>

export const TurnErrorCategorySchema = z.enum([
  "idle-timeout",
  "absolute-timeout",
  "cli-exit",
  "protocol",
  "spawn-failed",
  "network",
  "unknown",
])
export type TurnErrorCategory = z.infer<typeof TurnErrorCategorySchema>

export const ToolStatusSchema = z.enum(["ok", "errored", "denied", "cancelled", "pending"])
export type ToolStatus = z.infer<typeof ToolStatusSchema>

export const TokensBreakdownSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number().optional(),
  cacheCreate: z.number().optional(),
})
export type TokensBreakdown = z.infer<typeof TokensBreakdownSchema>

export const ModelCallRecordSchema = z.object({
  callId: z.string(),
  startedAtMs: z.number(),
  // optional：异常路径（没收到任何 partial 就结束）会缺失；正常路径在 markFirstContentChunk 时填
  ttftMs: z.number().optional(),
  endedAtMs: z.number().optional(),
  totalMs: z.number().optional(),
  hadToolUse: z.boolean(),
  outputChars: z.number(),
  tokens: TokensBreakdownSchema.optional(),
})
export type ModelCallRecord = z.infer<typeof ModelCallRecordSchema>

export const ToolCallRecordSchema = z.object({
  useId: z.string(),
  toolName: z.string(),
  startedAtMs: z.number(),
  approvedAtMs: z.number().optional(),
  endedAtMs: z.number().optional(),
  awaitingMs: z.number().optional(),
  executingMs: z.number().optional(),
  status: ToolStatusSchema,
  errorMessage: z.string().optional(),
  // 2026-06-10 二轮验收：轮次详情查看工具交互细节（出入参预览）。
  // 仅内存态 TurnRecord IPC 到 webview 展示；jsonl tool_call 事件不落这两个字段
  // （spec §0-1"工具出入参不落盘"红线不变）。扩展层写入前过 scrubSecrets + 截断。
  inputPreview: z.string().optional(),
  resultPreview: z.string().optional(),
})
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>

export const SubagentRecordSchema = ToolCallRecordSchema.extend({
  agentType: z.string(),
  innerTurnCount: z.number().optional(),
})
export type SubagentRecord = z.infer<typeof SubagentRecordSchema>

export const TurnUserInputSchema = z.object({
  textLength: z.number(),
  imageCount: z.number(),
  /** 首句摘要（scrubSecrets + 80 字符截断），轮次列表人性化展示（2026-06-10 规划 4.3） */
  promptPreview: z.string().optional(),
})
export type TurnUserInput = z.infer<typeof TurnUserInputSchema>

export const TurnRecordSchema = z.object({
  turnId: z.string(),
  tabId: z.string(),
  /** 轮次归属的日志会话 id（2026-06-10 四轮验收：登出结算后同 tab 跨会话的轮次可区分） */
  sessionId: z.string().optional(),
  adeId: z.string().optional(),
  modelName: z.string().optional(),
  startedAtMs: z.number(),
  endedAtMs: z.number().optional(),
  totalMs: z.number().optional(),
  cliRestartedMs: z.number().optional(),
  status: TurnStatusSchema,
  errorCategory: TurnErrorCategorySchema.optional(),
  errorSummary: z.string().optional(),
  userInput: TurnUserInputSchema,
  modelCalls: z.array(ModelCallRecordSchema),
  toolCalls: z.array(ToolCallRecordSchema),
  subagents: z.array(SubagentRecordSchema),
  tokensSum: TokensBreakdownSchema.optional(),
})
export type TurnRecord = z.infer<typeof TurnRecordSchema>
