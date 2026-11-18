// app-server 协议 v1 — ServerNotification 事件 union（北极星 Phase 2c/6）。
//
// daemon 在 turn 执行中流出的 typed 事件（`{ method:"event", params: ServerNotification }`）。
// 形状对齐内核 @loom/icode-sdk 的 Message union（稳定已知），是 daemon 产出 → 跨语言宿主 client
// （Phase 5/6）→ 共享 webview 的契约。每条带 threadId（多会话路由）。
//
// codegen-able 子集：顶层 discriminatedUnion("type", ...) → Kotlin sealed class @JsonSubTypes /
// C# 多态 record；成员均纯 object + literal + string/number/boolean/optional + record。
// 可扩展值（result subtype / error code / source）用 z.string() + 注释枚举已知值（forward-compat）。
import { z } from "zod"
import { ConversationForkCheckpointSchema } from "../../data/conversationFork.js"

/** 标记「小数语义」的 number 字段:codegen 据此 emit Kotlin `Double` / C# `double`(而非默认 `Long`/`long`)。
 *  v1 默认 number 为整数(ms/计数/状态码);带小数语义的(秒、比例)必须经 fractionalNumber(),
 *  否则 typed 宿主反序列化小数会抛(C# `long` / Kotlin `Long` 无法承载浮点)。
 *  注意:用法 `fractionalNumber().optional()`——`.describe()` 必须在 `.optional()` 之前,
 *  description 才落在内层 ZodNumber 的 _def 上(codegen 的 unwrap 取内层后读 description)。 */
export const FRACTIONAL_NUMBER_DESCRIPTION = "loom:fractional"
export const fractionalNumber = () => z.number().describe(FRACTIONAL_NUMBER_DESCRIPTION)

/** 用户附件或工具图片的解析终态；只携带文本，来源标识用于持久化与迟到事件隔离。 */
export const ImageContextEventSchema = z.object({
  type: z.literal("image_context"),
  sourceMessageId: z.string(),
  toolUseId: z.string().optional(),
  status: z.string(), // parsed / failed / cancelled；未知值由消费者忽略
  text: z.string(),
  errorCode: z.string().optional(),
})

export const AssistantTextEventSchema = z.object({
  type: z.literal("assistant_text"),
  text: z.string(),
  messageId: z.string(),
})

export const AssistantThinkingEventSchema = z.object({
  type: z.literal("assistant_thinking"),
  text: z.string(),
  messageId: z.string(),
  blockIndex: z.number(),
})

export const PartialAssistantTextEventSchema = z.object({
  type: z.literal("partial_assistant_text"),
  messageId: z.string(),
  blockIndex: z.number(),
  delta: z.string(),
  accumulated: z.string(),
})

export const PartialAssistantThinkingEventSchema = z.object({
  type: z.literal("partial_assistant_thinking"),
  messageId: z.string(),
  blockIndex: z.number(),
  delta: z.string(),
  accumulated: z.string(),
})

export const ToolUseEventSchema = z.object({
  type: z.literal("tool_use"),
  toolUseId: z.string(),
  name: z.string(),
  input: z.record(z.unknown()), // 任意工具入参 → codegen 为 Map<String,Any?> / Dictionary<string,object>
  parentToolUseId: z.string().optional(),
  // ACP 富展示透传（spec docs/specs/2026-07-02-acp-dialect-codec-design.md §4 子方案 b2）：
  // title/kind/locations/diff 等语义化展示信息。opaque record（对齐 token_usage.data 先例，
  // 嵌套 object 会破 Kotlin/C# codegen）；只加 optional = v1 additive，老宿主/老 webview 忽略。
  presentation: z.record(z.unknown()).optional(),
})

export const ToolResultEventSchema = z.object({
  type: z.literal("tool_result"),
  toolUseId: z.string(),
  result: z.string(),
  isError: z.boolean(),
})

export const ToolProgressEventSchema = z.object({
  type: z.literal("tool_progress"),
  toolUseId: z.string(),
  chunk: z.string(),
  toolName: z.string().optional(),
  elapsedTimeSeconds: fractionalNumber().optional(), // SDK messageNormalizer 实际产出字段（raw.elapsed_time_seconds，浮点秒 → Double/double）
  totalBytes: z.number().optional(), // SDK messageNormalizer 实际产出字段（raw.total_bytes）
  // 内核 appServerNormalizer.ts 实际 emit 但 schema 缺：raw 字段透传（Bash 输出行数 / Task 任务 id /
  // 截断标记 / subagent 工具运行计数 / token 计数 / 当前工具名）。归一化器历史性地塞了进去，schema
  // 落地 forward-compat 闭环（typed 宿主反序列化要么字段不知道丢、要么静默 schema-fail —— v1 全 optional
  // 加进来，老消费者忽略、新消费者按需读，对齐 cross-host 不变式）。
  totalLines: z.number().optional(), // raw.total_lines（Bash 行计数等）
  taskId: z.string().optional(), // raw.task_id（subagent / task tool）
  truncated: z.boolean().optional(), // raw.truncated（工具输出被截断）
  toolsRun: z.number().optional(), // raw.tools_run（subagent 累计工具计数）
  tokens: z.number().optional(), // raw.tokens（subagent 累计 token）
  currentTool: z.string().optional(), // raw.current_tool（subagent 当前工具名）
})

export const ResultEventSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(), // forward-compat: success / error_max_turns / error_during_execution
  durationMs: z.number(),
  isError: z.boolean(),
  numTurns: z.number().optional(),
  forkCheckpoint: ConversationForkCheckpointSchema.optional(),
})

export const ApiRetryEventSchema = z.object({
  type: z.literal("api_retry"),
  attempt: z.number().optional(),
  maxRetries: z.number().optional(),
  retryDelayMs: fractionalNumber().optional(),
  errorStatus: z.number().nullable().optional(),
  errorCategory: z.string().optional(),
})

export const TurnErrorEventSchema = z.object({
  type: z.literal("error"),
  code: z.string(), // forward-compat: spawn_failed / protocol / exit / timeout / unknown
  message: z.string(),
  fatal: z.boolean(),
})

// daemon 在 default 权限模式下请求宿主审批某次工具调用（北极星 Phase 2c 子片 5.5）。宿主据此弹审批 UI，
// 用 permission/respond（{threadId, requestId, decision: allow/deny/allow-always}）回填。requestId 关联本次请求。
export const PermissionRequestEventSchema = z.object({
  type: z.literal("permission_request"),
  requestId: z.string(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: z.record(z.unknown()), // 工具入参 → codegen 为 Map<String,Any?> / Dictionary<string,object>
  // 内核 hasPermissionsToUseTool 'ask' 分支返回的 PermissionUpdate[]。宿主弹窗据此生成「始终允许」的
  // updatedPermissions（permission/respond.updatedPermissions）；丢掉它 → always_allow 仅本次放行、规则不落盘。
  // 形状与 PermissionRespondParams.updatedPermissions 对偶（宿主侧 permissionSuggestions，内核容错解析）。
  permissionSuggestions: z.array(z.record(z.unknown())).optional(),
})

// permission_cancel：`permission_request` 的对偶终态——内核已经不再等这条审批（子任务/轮次被中断、
// 宿主回填超时），就地按 deny 收尾。宿主据此撤掉审批 UI（bugs#1365 续）。
//
// 为什么必须有它：审批是请求-响应对，请求方放弃时若无撤销信令，响应方无法区分「还在等」与「已放弃」。
// 缺了它，子任务中途结束留下的审批卡会一直躺在宿主队列里——用户点掉一张，下一张长相几乎相同的补位，
// 表现为「点了允许卡片不消失」，而真正在等的那条被埋在死卡后面，turn 盲等（bugs#1365 现场日志：
// 22 条审批响应里 20 条打在宿主已不再跟踪的 requestId 上）。
//
// 不变式：一条 requestId 的终态唯一——宿主 permission/respond 或内核 permission_cancel，必达其一；
// cancel 发出后再收到 respond 是合法 no-op（内核 pendingPermissions 已 delete，回填直接落空）。
export const PermissionCancelEventSchema = z.object({
  type: z.literal("permission_cancel"),
  requestId: z.string(),
  // 失效原因（forward-compat：宿主不分支，仅日志/诊断）。已知值：aborted（turn/子任务中断）/ timeout。
  reason: z.string(),
})

// system_init：turn 开始时内核发出的初始化元数据（session id / 模型名 / 工具清单 / 斜杠命令）。
// 对应 SDK Message { type: "system_init" }。
export const SystemInitEventSchema = z.object({
  type: z.literal("system_init"),
  sessionId: z.string(),
  model: z.string(),
  tools: z.array(z.string()),
  slashCommands: z.array(z.record(z.unknown())), // SlashCommand 形状不透明 → codegen 为 Map[]
})

// subagent_update：子 agent 的 timeline 增量更新。entries 是不透明 payload（SubagentTimelineEntry[]）。
// 对应 SDK Message { type: "subagent_update"; rootToolUseId: string; entries: SubagentTimelineEntry[] }。
export const SubagentUpdateEventSchema = z.object({
  type: z.literal("subagent_update"),
  rootToolUseId: z.string(),
  entries: z.array(z.record(z.unknown())), // SubagentTimelineEntry 不透明 → codegen Map[]
  omittedCount: z.number().int().nonnegative().optional(),
})

// hook_event：hook 执行状态事件（running / success / error）。data 是不透明 HookEvent payload。
// 对应 SDK Message { type: "hook_event"; data: HookEvent }。
export const HookEventEventSchema = z.object({
  type: z.literal("hook_event"),
  data: z.record(z.unknown()), // HookEvent 不透明 → codegen Map<String,Any?>
})

// task_notification：后台任务完成通知（命令转后台、run_in_background 任务结束）。
// 对应 SDK Message { type: "task_notification"; toolUseId?: string; taskId: string; ... }。
export const TaskNotificationEventSchema = z.object({
  type: z.literal("task_notification"),
  taskId: z.string(),
  status: z.string(), // forward-compat: success / error / running
  toolUseId: z.string().optional(),
  outputFile: z.string().optional(),
  summary: z.string().optional(),
})

// token_usage：token 使用量上报。
// 对应 SDK Message { type: "token_usage"; data: TokenUsageEvent }（嵌套 data）。
// data 字段为 opaque 透传（内核 TokenUsageEvent 含 sessionId/current/threshold/warning/byRole/costUsd 等），
// codegen → Kotlin Map<String,Any?> / C# Dictionary<string,object?>。
export const TokenUsageEventSchema = z.object({
  type: z.literal("token_usage"),
  data: z.record(z.unknown()), // 内核 TokenUsageEvent(sessionId/current/threshold/warning/byRole/costUsd…), opaque 透传
})

// api_usage：真实 API usage 上报。
// 对应 SDK Message { type: "api_usage"; usage: ApiUsageData; model?: string }。
// usage 使用 camelCase，区别于内核原始 SSE 的 snake_case。
export const ApiUsageDataSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheCreationInputTokens: z.number().optional(),
  cacheReadInputTokens: z.number().optional(),
})

export const ApiUsageEventSchema = z.object({
  type: z.literal("api_usage"),
  usage: ApiUsageDataSchema,
  model: z.string().optional(),
})

// subactivity：子活动心跳（工具运行中 / streaming / thinking 等阶段信号）。
// 对应 SDK Message { type: "subactivity"; source: SubactivitySource; sourceId: string; ... }。
// source 用 z.string() forward-compat（已知值：bash / mcp_tool / subagent / thinking）。
export const SubactivityEventSchema = z.object({
  type: z.literal("subactivity"),
  source: z.string(), // forward-compat: bash / mcp_tool / subagent / thinking
  elapsedMs: z.number(),
  lastActivityAt: z.number(),
  sourceId: z.string().optional(),
  messageId: z.string().optional(),
  bytes: z.number().optional(),
  tokens: z.number().optional(),
  toolsRun: z.number().optional(),
  currentTool: z.string().optional(),
  headPreview: z.string().optional(),
  staleThresholdMs: z.number().optional(),
  criticalThresholdMs: z.number().optional(),
  // 内核 appServerNormalizer.ts tick payload 实际 emit 但 schema 缺：subagent 嵌套子工具 → 父 source 关联
  // （SubactivityTracker 同形）。typed 宿主反序列化前丢，老消费者忽略、新消费者按需读（forward-compat 闭环）。
  parentSourceId: z.string().optional(),
})

// error_notice：内核推送的错误通知（非 turn error，而是 UI 可显示的诊断信息）。
// 对应 SDK Message { type: "error_notice"; code: string; severity: string; ... }。
export const ErrorNoticeEventSchema = z.object({
  type: z.literal("error_notice"),
  code: z.string(), // forward-compat: auth_expired / rate_limited / ...
  severity: z.string(), // forward-compat: info / warning / error
  message: z.string(),
  suggestedAction: z.string().optional(),
  messageId: z.string().optional(),
  terminal: z.boolean().optional(),
  diagnosticId: z.string().optional(),
  retryable: z.boolean().optional(),
})

// session_status：内核会话级状态帧（setSDKStatus 回调，见 iCode cli/print.ts）。
// 目前唯一取值是 compact 期间的 "compacting"，压缩结束发 status=null。
// status 刻意用 z.string().nullable() 而非 z.literal 联合：内核侧是 union、后续可能扩值，
// 宿主按 === "compacting" 判定天然对未知值不命中，比在协议层拒收更耐漂移。
// permissionMode 可选：权限模式变更走同一帧且 status 恒为 null，宿主靠该字段把它与
// 「压缩结束」区分开——缺了它，压缩期间切一次权限模式就会被误判成压缩已结束。
export const SessionStatusEventSchema = z.object({
  type: z.literal("session_status"),
  status: z.string().nullable(),
  permissionMode: z.string().optional(),
})

// kernel_trace：内核 HTTP 调用元数据（实时 UI 用，traceableHttp 发出）。
// 对应 SDK Message { type: "kernel_trace"; traceId: string; method: string; ... }。
export const KernelTraceEventSchema = z.object({
  type: z.literal("kernel_trace"),
  traceId: z.string(),
  method: z.string(),
  urlHost: z.string(),
  urlPath: z.string(),
  latencyMs: z.number(),
  attempt: z.number(),
  startedAtMs: z.number(),
  statusCode: z.number().optional(),
  errorKind: z.string().optional(), // forward-compat: timeout / network / http-4xx / http-5xx / abort / unknown
  errorDetail: z.string().optional(),
})

// ade_capabilities：ADE 能力快照（spec 2026-08-04-multimodal-client-orchestration §5）。
// 内核在每个 turn 起点 force emit 一帧当前能力，运行中降级（sticky unsupported）时补 emit；
// webview 幂等收敛，据此门控附图入口。
// multimodal 取值 supported / unsupported / unknown；用 z.string() 而非 literal 联合，
// 对齐 error_notice.code / session_status.status 的 forward-compat 惯例（老宿主收到新值不 parse fail）。
export const AdeCapabilitiesEventSchema = z.object({
  type: z.literal("ade_capabilities"),
  multimodal: z.string(), // forward-compat: supported / unsupported / unknown
})

// session_changes：会话净差异快照（spec 2026-09-07-composer-diff-summary §6.2/§6.3）。
// 空闲期（turn 之外）也会推送：TS client 必须走常驻 thread 订阅（不走 turn 队列），
// IntelliJ / VS 复用常驻 thread 回调。会话路由用外层 ServerNotification.threadId。
// snapshot 形状 SSOT 在 data/sessionChanges.ts 的 SessionChangesSnapshotSchema；wire 层走
// opaque record（对齐 hook_event.data / token_usage.data 先例：宿主 translator 整块透传、
// 不重算行数，codegen → Map<String,Any?> / Dictionary<string,object>，宿主端消息 schema 再校验）。
export const SessionChangesEventSchema = z.object({
  type: z.literal("session_changes"),
  snapshot: z.record(z.unknown()),
})

export const TurnAcceptedEventSchema = z.object({
  type: z.literal("turn_accepted"),
  logId: z.string(),
  runId: z.string(),
})

export const TurnFinishedEventSchema = z.object({
  type: z.literal("turn_finished"),
  runId: z.string(),
  status: z.string(), // completed / failed / cancelled / interrupted
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  persistenceFailed: z.boolean().optional(),
  persistenceError: z.string().optional(),
})

/**
 * 一条 turn 事件（discriminated on `type`）。新增成员属 v1 additive，老宿主经 parseServerEventLenient 宽松解析。
 *
 * 本 union 描述归一化后的视图（assistant_text / tool_use / ...），是 daemon 产出 typed 事件的 wire 契约（Phase 6）。
 * 宿主 client 用 parseServerEventLenient 解析，遇未知 type 得到 { type: "__unknown__", ...原样 } 优雅忽略。
 */
export const ServerEventSchema = z.discriminatedUnion("type", [
  ImageContextEventSchema,
  AssistantTextEventSchema,
  AssistantThinkingEventSchema,
  PartialAssistantTextEventSchema,
  PartialAssistantThinkingEventSchema,
  ToolUseEventSchema,
  ToolResultEventSchema,
  ToolProgressEventSchema,
  ResultEventSchema,
  ApiRetryEventSchema,
  TurnErrorEventSchema,
  PermissionRequestEventSchema,
  PermissionCancelEventSchema,
  SystemInitEventSchema,
  SubagentUpdateEventSchema,
  HookEventEventSchema,
  TaskNotificationEventSchema,
  TokenUsageEventSchema,
  ApiUsageEventSchema,
  SubactivityEventSchema,
  ErrorNoticeEventSchema,
  SessionStatusEventSchema,
  KernelTraceEventSchema,
  AdeCapabilitiesEventSchema,
  SessionChangesEventSchema,
  TurnAcceptedEventSchema,
  TurnFinishedEventSchema,
])
export type ServerEvent = z.infer<typeof ServerEventSchema>

// 未知顶层 type 的宽松兜底（forward-compat：v1 additive 新增事件不崩旧 typed 宿主）。
export const UnknownServerEventSchema = z.object({ type: z.literal("__unknown__") }).passthrough()
export type UnknownServerEvent = z.infer<typeof UnknownServerEventSchema>

/** 宽松解析：已知 type → typed；未知 type → {type:"__unknown__", ...原样}。绝不 throw。
 * 已知 type 但 payload 不合法 → 保留原 type（不变成 __unknown__），让上层按未知忽略。 */
export function parseServerEventLenient(
  raw: unknown
): z.infer<typeof ServerEventSchema> | z.infer<typeof UnknownServerEventSchema> {
  const r = ServerEventSchema.safeParse(raw)
  if (r.success) return r.data
  // 判断 type 是否已知：已知 type 但 payload 非法 → 返回原对象（保留原 type，不掩盖真实 bug）
  const rawType = (raw as Record<string, unknown>)?.type
  if (typeof rawType === "string" && (KNOWN_SERVER_EVENT_TYPES as readonly string[]).includes(rawType)) {
    return raw as z.infer<typeof UnknownServerEventSchema>
  }
  // 未知 type → 统一标记为 __unknown__
  return { ...(raw as object), type: "__unknown__" } as z.infer<typeof UnknownServerEventSchema>
}

/** daemon → 宿主的事件通知 params：threadId 路由 + 一条 typed 事件。 */
export const ServerNotificationSchema = z.object({
  threadId: z.string(),
  event: ServerEventSchema,
})
export type ServerNotification = z.infer<typeof ServerNotificationSchema>

/** 宽松解析 ServerNotification：未知 event type 不失败，threadId 缺失返回 null。绝不 throw。 */
export function parseServerNotificationLenient(
  raw: unknown
): { threadId: string; event: ServerEvent | UnknownServerEvent } | null {
  const obj = raw as { threadId?: unknown; event?: unknown }
  if (typeof obj?.threadId !== "string") return null
  return { threadId: obj.threadId, event: parseServerEventLenient(obj.event) }
}

/** 已知事件 type（forward-compat 参考；schema 用 literal 成员，新增走 additive）。 */
export const KNOWN_SERVER_EVENT_TYPES = [
  "image_context",
  "assistant_text",
  "assistant_thinking",
  "partial_assistant_text",
  "partial_assistant_thinking",
  "tool_use",
  "tool_result",
  "tool_progress",
  "result",
  "api_retry",
  "error",
  "permission_request",
  "permission_cancel",
  "system_init",
  "subagent_update",
  "hook_event",
  "task_notification",
  "token_usage",
  "api_usage",
  "subactivity",
  "error_notice",
  "session_status",
  "kernel_trace",
  "ade_capabilities",
  "session_changes",
  "turn_accepted",
  "turn_finished",
] as const
export type KnownServerEventType = (typeof KNOWN_SERVER_EVENT_TYPES)[number]
