import { z } from "zod"

// 生成期"非消息态"信号 — webview 在"生成中..."副标题展示具体状态，不进聊天流。
// 四 kind：
//   - api_retry: 上游 API 报错、SDK 在退避重试
//   - stall:    长时间无业务输出（保留兼容，P5 由 subactivity 取代）
//   - subactivity: 子活动心跳 —— bash/mcp_tool/subagent/thinking 任意一类源头活动
//   - compacting: 内核正在压缩上下文（压缩期抑制 stall，见下方 CompactingSchema 注释）
//
// 用 discriminatedUnion 强制 kind="subactivity" 时 source/sourceId/elapsedMs/lastActivityAt 必填
// （schema 层 enforce 不靠 emit 处单测兜底）。source 用 z.string() 而非 z.enum()，
// 旧宿主收到新 source 不会 parse fail；已知值在 KNOWN_SUBACTIVITY_SOURCES 单一来源。
const ApiRetrySchema = z.object({
  type: z.literal("generation_status"),
  kind: z.literal("api_retry"),
  timestamp: z.number(),
  messageId: z.string().optional(),
  attempt: z.number().optional(),
  maxRetries: z.number().optional(),
  retryDelayMs: z.number().optional(),
  errorStatus: z.number().nullable().optional(),
  errorCategory: z.string().optional(),
})

/**
 * @deprecated 用 SubactivitySchema (kind="subactivity") 替代。
 * 保留 schema 兼容性：老宿主插件 / 老 CLI 版本仍可发 stall 帧而不报 parse 错。
 * webview 端 useGenerationPhase 在同 messageId 见过 subactivity 后会自动忽略
 * 后续 stall 帧（见 spec §8）。未来所有宿主 + CLI 都迁完后可独立 plan 物理删除。
 */
const StallSchema = z.object({
  type: z.literal("generation_status"),
  kind: z.literal("stall"),
  timestamp: z.number(),
  messageId: z.string().optional(),
  silentMs: z.number().optional(),
  lastBusinessHead: z.string().optional(),
})

const SubactivitySchema = z.object({
  type: z.literal("generation_status"),
  kind: z.literal("subactivity"),
  timestamp: z.number(),
  messageId: z.string().optional(),
  source: z.string(),
  sourceId: z.string(),
  elapsedMs: z.number(),
  lastActivityAt: z.number(),
  bytes: z.number().optional(),
  tokens: z.number().optional(),
  toolsRun: z.number().optional(),
  currentTool: z.string().optional(),
  headPreview: z.string().optional(),
  // 阈值由 adapter 从 vscode 设置注入到每个 subactivity payload；
  // webview 端用以派生 severity（ok/stale/critical）。settings 改了下个 emit 即生效。
  staleThresholdMs: z.number().optional(),
  criticalThresholdMs: z.number().optional(),
})

/**
 * 内核正在压缩上下文（SDK session_status 帧派生）。
 *
 * 为什么进 generationStatus 而不是自成一个 webview 消息域：压缩期唯一会到的帧就是
 * stall，两者共用同一个单槽会互相覆盖。adapter 在压缩期直接抑制 stall 并把本 kind
 * 写进同一个槽，槽的语义因此保持单一，不需要 webview 端再做优先级仲裁。
 *
 * active=false 是显式退出信号：槽里放不下"没有值"，靠再发一帧翻标志位来清。
 */
const CompactingSchema = z.object({
  type: z.literal("generation_status"),
  kind: z.literal("compacting"),
  timestamp: z.number(),
  messageId: z.string().optional(),
  active: z.boolean(),
})

export const GenerationStatusEventSchema = z.discriminatedUnion("kind", [
  ApiRetrySchema,
  StallSchema,
  SubactivitySchema,
  CompactingSchema,
])
export type GenerationStatusEvent = z.infer<typeof GenerationStatusEventSchema>

export const KNOWN_SUBACTIVITY_SOURCES = [
  "bash",
  "mcp_tool",
  "subagent",
  "thinking",
] as const
export type SubactivitySource = (typeof KNOWN_SUBACTIVITY_SOURCES)[number]
