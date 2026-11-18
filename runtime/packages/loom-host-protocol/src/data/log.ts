import { z } from "zod"
import {
  TokensBreakdownSchema,
  ToolStatusSchema,
  TurnStatusSchema,
  TurnErrorCategorySchema,
} from "./timing"

// 日志红线：prompt 原文、文件内容、凭证 token 不落盘。错误诊断例外字段
// errorMessage/errorDetail/network_detail(on-error) 只能写 sanitizeErrorText 处理后的截断文本。
const Base = z.object({ ts: z.number().finite().int().nonnegative(), sessionId: z.string() })

export const LogEventSchema = z.discriminatedUnion("type", [
  Base.extend({
    type: z.literal("session_begin"),
    tabId: z.string(),
    adeId: z.string().optional(),
    modelName: z.string().optional(),
    cliVersion: z.string().optional(),
    loomVersion: z.string().optional(),
    userId: z.string().optional(),
    os: z.string().optional(),
    nodeVersion: z.string().optional(),
    // P0 Task 0.5 / 1.1：LogIndex 派生 cwd，SessionStore 互通 linkedChatSessionId
    cwd: z.string().optional(),
    title: z.string().optional(),
    linkedChatSessionId: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("session_end"),
    reason: z.enum(["tab-closed", "cli-exit", "process-shutdown"]),
  }),
  Base.extend({
    type: z.literal("turn_begin"),
    turnId: z.string(),
    textLength: z.number().finite(),
    imageCount: z.number().finite().int().nonnegative(),
    // 2026-06-10 规划 4.3：用户输入首句摘要（scrubSecrets + 80 字符截断后落盘），
    // 轮次列表人性化展示用；报文全量采集裁决后 prompt 已在 bodyPreview，无新红线
    promptPreview: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("turn_end"),
    turnId: z.string(),
    status: TurnStatusSchema,
    totalMs: z.number().finite(),
    errorCategory: TurnErrorCategorySchema.optional(),
    errorSummary: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("model_call"),
    turnId: z.string(),
    callId: z.string(),
    phase: z.enum(["begin", "ttft", "end"]),
    startedAtMs: z.number().finite().optional(),
    endedAtMs: z.number().finite().optional(),
    ttftMs: z.number().finite().optional(),
    outputChars: z.number().finite().optional(),
    hadToolUse: z.boolean().optional(),
    tokens: TokensBreakdownSchema.optional(),
    // P1 Task 1.3：归属字段，主 agent 默认 "main"，subagent 区间内的 model_call 为 "subagent"
    agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
    parentToolUseId: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("tool_call"),
    turnId: z.string(),
    useId: z.string(),
    toolName: z.string(),
    status: ToolStatusSchema,
    phase: z.enum(["begin", "approved", "end"]),
    awaitingMs: z.number().finite().optional(),
    executingMs: z.number().finite().optional(),
    // 2026-06-10 错误诊断：status=errored 且 phase=end 时写，sanitizeErrorText 截断 512
    errorMessage: z.string().optional(),
    // 2026-06-10 二轮验收裁决（spec §0-6 修订）：工具出入参预览落盘，历史会话可回看。
    // 写盘前必须过 scrubSecrets + 2KB 截断（timingTabAdapter.toIoPreview 是唯一写入口）。
    // begin 带 inputPreview；end 带 inputPreview + resultPreview
    inputPreview: z.string().optional(),
    resultPreview: z.string().optional(),
    // P1 Task 1.3：subagent 内部触发的 tool_call 标 "subagent"，主线为 "main"
    agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
    parentToolUseId: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("subagent"),
    turnId: z.string(),
    useId: z.string(),
    agentType: z.string(),
    phase: z.enum(["begin", "end"]),
    innerTurnCount: z.number().finite().int().nonnegative().optional(),
    status: ToolStatusSchema.optional(),
    executingMs: z.number().finite().optional(),
    errorMessage: z.string().optional(),
    // 同 tool_call：出入参预览落盘（scrubSecrets + 2KB 截断后），2026-06-10 裁决 §0-6 修订
    inputPreview: z.string().optional(),
    resultPreview: z.string().optional(),
    // P1 Task 1.3：subagent 自身用 parentToolUseId 指向触发它的 Agent tool use（与
    // useId 同源；冗余字段语义化对齐 trace_request / model_call / tool_call）
    parentToolUseId: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("permission"),
    turnId: z.string(),
    toolUseId: z.string(),
    decision: z.enum(["allow", "deny", "timeout"]),
    // 决策时刻的实际权限模式（"default" / "acceptEdits" / "bypassPermissions" / "plan"）。
    // 老宿主曾硬编码 "default"；2026-06-25 起按实际写入。
    mode: z.string(),
    // 遗留字段：早期约定即"用户等待时长 ms"，但 callsite 长期硬编码 0。新代码改写 awaitingMs，
    // latencyMs 保留为兼容镜像（同值），待消费方迁移完毕后清掉。
    latencyMs: z.number().finite(),
    // 用户从看到弹窗到给出 decision 的真实等待时长（ms）。auto-flush（如 bypassPermissions 切换
    // 触发的 in-flight 放行）也写真实排队时长。老宿主无此字段（optional 保后向兼容）。
    awaitingMs: z.number().finite().int().nonnegative().optional(),
  }),
  Base.extend({
    type: z.literal("trace_request"),
    turnId: z.string().optional(),
    agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
    parentToolUseId: z.string().optional(),
    traceId: z.string(),
    method: z.string(),
    urlHost: z.string(),
    urlPath: z.string(),
    statusCode: z.number().finite().int().nonnegative().optional(),
    latencyMs: z.number().finite(),
    attempt: z.number().finite().int().nonnegative(),
    errorKind: z.enum(["timeout", "network", "http-4xx", "http-5xx", "abort", "unknown"]).optional(),
    // HTTP 4xx/5xx 时为响应 body 前 512 字符；fetch 异常时为 exception message。均过 sanitizeErrorText
    errorDetail: z.string().optional(),
  }),
  // 2026-06-10 规划 2.1：内核报文 ↔ 宿主轮次的精确关联。内核 emitKernelTrace 落盘
  // 的 trace_request/network_detail 无 turnId（内核没有宿主轮次概念）；宿主收到
  // kernel_trace stdout 事件时手里同时有 traceId 与当前 turnId，补写本事件，
  // 展示层即可精确 join（老会话无此事件时回退时间窗启发式）
  Base.extend({
    type: z.literal("trace_link"),
    traceId: z.string(),
    turnId: z.string(),
    agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
    parentToolUseId: z.string().optional(),
  }),
  Base.extend({
    type: z.literal("cli_event"),
    level: z.enum(["info", "warn", "error"]),
    message: z.string(),
    meta: z.unknown().optional(),
  }),
  Base.extend({
    type: z.literal("cli_lifecycle"),
    phase: z.enum(["spawn", "ready", "idle-timeout", "absolute-timeout", "exit"]),
    exitCode: z.number().finite().int().optional(),
    signal: z.string().optional(),
    meta: z.object({ restartMs: z.number().finite().optional() }).optional(),
  }),
  Base.extend({
    type: z.literal("user_action"),
    action: z.enum(["send", "interrupt", "clear", "mode-switch", "slash-command", "expert-mode-switch"]),
    meta: z.object({
      command: z.string().optional(),
      mode: z.string().optional(),
      // expert-mode-switch：切换目标值 + 是否被在途 turn gate 拦截（spec 2026-07-16-expert-toggle-turn-safety-design.md §4.3）
      enabled: z.boolean().optional(),
      blocked: z.boolean().optional(),
    }).optional(),
  }),
  // 受控详情事件：summary/debug 仅按白名单采集；on-error 为错误诊断必采路径，
  // 绕过 capturePolicy/白名单但必须经 sanitizeErrorText + 2KB 截断 + ErrorFloodGate 限流。
  Base.extend({
    type: z.literal("network_detail"),
    turnId: z.string().optional(),
    agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
    parentToolUseId: z.string().optional(),
    traceId: z.string(),
    capturePolicy: z.enum(["metadata", "summary", "debug", "on-error"]),
    redactionVersion: z.number().int(),
    /** 事件级：request / response 任一被截断即 true。⚠️ 展示单侧正文时别用它 —— 响应体超限会
     *  连带把请求体标成「已截断」。单侧用下面各自的 truncated（老日志无此字段，回落本字段）。 */
    truncated: z.boolean(),
    request: z.object({
      method: z.string(),
      urlHost: z.string(),
      urlPath: z.string(),
      headersRedacted: z.record(z.string()).optional(),
      bodyPreview: z.string().optional(),
      bodySizeBytes: z.number().int().nonnegative().optional(),
      bodySha256: z.string().optional(),
      contentType: z.string().optional(),
      /** 本侧 bodyPreview 是否被切掉尾巴。optional：老宿主/老日志没有，消费方回落事件级 truncated */
      truncated: z.boolean().optional(),
    }),
    response: z.object({
      statusCode: z.number().int().nonnegative().optional(),
      headersRedacted: z.record(z.string()).optional(),
      bodyPreview: z.string().optional(),
      bodySizeBytes: z.number().int().nonnegative().optional(),
      bodySha256: z.string().optional(),
      contentType: z.string().optional(),
      /** 本侧 bodyPreview 是否被切掉尾巴。optional：老宿主/老日志没有，消费方回落事件级 truncated */
      truncated: z.boolean().optional(),
    }).optional(),
  }),
])

export type LogEvent = z.infer<typeof LogEventSchema>
