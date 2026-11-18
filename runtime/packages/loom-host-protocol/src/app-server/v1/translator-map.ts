// translator-map.ts —— events.ts → webview payload 的映射 SSOT（协议层）。
//
// 本文件是 Phase 2.1/2.2 可生成 translator 的单一来源真相。
// 每条 TrivialEntry 描述「typed ServerEvent 字段 → webview payload 字段」的声明式规则；
// HandwrittenEntry 标记需人工函数实现的事件（含复合逻辑 / 副作用 / 安全脱敏）。
//
// ─────────────────────────────────────────────────────────────────────
// 【codegen 产生的有意宿主差异（Phase 4 golden diff 预期，非 bug）】
//
//   (a) assistant_text.isStreaming:false 将被 codegen 添加到 IntelliJ（IntelliJ 当前省略该字段）
//       —— 有意收敛：typed 映射表显式声明 const false，生成代码应产出。
//
//   (b) task_notification 的 stopped/killed/cancelled → "cancelled" switchMap 将被 codegen
//       添加到 IntelliJ（IntelliJ 当前对所有非 error 状态映射为 "completed"）
//       —— 有意收敛：映射表是语义 SSOT，IntelliJ 旧行为是遗漏，生成代码应修正。
//
//   (c) task_notification 的 result 字段：原生宿主（IntelliJ/VS）移除旧的 default "(no output)" 兜底
//       —— task_notification 的 result 映射 copyIfPresent(summary)，无 summary 时省略 result 字段。
//       不同于 tool_result 有 fallback default "(no output)"，task_notification 无此兜底。
//       原生宿主旧行为如有 default 兜底，属遗漏，生成代码应修正为 copyIfPresent（无 summary 省略字段）。
//
//   (d) task_notification 的 isError 字段：原生宿主（IntelliJ/VS）统一输出 boolean 类型
//       —— isError: status === "failed"（等价于 status === "error"，因 failed 是唯一 → "error" 的状态）。
//       旧原生宿主如以 string 输出或省略 isError，属遗漏，生成代码应修正为 boolean。
//
//   (e) api_retry.errorCategory 空串过滤：原生宿主（IntelliJ/VS）移除旧的 blank 过滤守卫
//       —— errorCategory 映射为 copyIfPresent，SDK 层面缺省不发则字段省略，不需要宿主再过滤空串。
//       旧原生宿主如有 `if (errorCategory.isNotBlank())` 守卫，属多余，生成代码应修正为 copyIfPresent（无条件复制）。
//
//   注（2026-06-23 审计订正）：(b)(c)(d) 的「IntelliJ 旧行为是遗漏 / 旧原生宿主如有 default 兜底」措辞不准——
//   IntelliJ/VS 旧版本根本无 task_notification→toolCardUpdate 路径（旧 raw 翻译把它路由到 handleSystem 早退）。
//   故 (b)(c)(d) 对 native 是「净新增能力」而非「修正既有 payload」；语义仍以本映射表为 SSOT。
//   (a)(e) 是对既有行为的真收敛，措辞无误。
//
// ─────────────────────────────────────────────────────────────────────
// 【逐行推导对照表】 — 由逐行阅读以下 8 个 translator 文件得出
//   src/adapter/translators/assistantTranslator.ts
//   src/adapter/translators/toolTranslator.ts
//   src/adapter/translators/taskNotificationTranslator.ts
//   src/adapter/translators/tokenUsageTranslator.ts
//   src/adapter/translators/subactivityTranslator.ts
//   src/adapter/translators/apiRetryTranslator.ts
//   src/adapter/translators/hookTranslator.ts
//   src/adapter/translators/permissionTranslator.ts
//   + parity-check against:
//   intellij/src/main/kotlin/.../LoomServerEventTranslator.kt
//   visual-studio/Agent/Cli/LoomServerEventTranslator.cs
//
// ── assistant_text ────────────────────────────────────────────────────
//   id              rename  messageId
//   role            const   "assistant"
//   content         rename  text
//   isStreaming     const   false
//   timestamp       inject  timestamp
//   emitOn: ALL_HOSTS
//
// ── assistant_thinking ───────────────────────────────────────────────
//   id              template  ["thinking-", {field:messageId}, "-", {field:blockIndex}]
//   content         rename    text
//   isStreaming     const     false
//   timestamp       inject    timestamp
//   emitOn: ALL_HOSTS
//   Note: IntelliJ/VS guard isBlank(text) — expressed as guard dropIfMissing:["text"]
//         not strictly in schema (text is required string), but retained for parity.
//         VSCode translator always emits (no isBlank guard in TS).
//         Decision: no guard — keep trivial for codegen; blank-guard is defensive only.
//
// ── partial_assistant_text ───────────────────────────────────────────
//   id              rename  messageId
//   role            const   "assistant"
//   content         rename  accumulated   ← key diff from assistant_text (uses accumulated, not text)
//   isStreaming     const   true
//   timestamp       inject  timestamp
//   emitOn: ALL_HOSTS   ← 2026-07-21 三宿主逐 token 流式（IntelliJ/VS dispatcher 已接线）
//
// ── partial_assistant_thinking ───────────────────────────────────────
//   id              template  ["thinking-", {field:messageId}, "-", {field:blockIndex}]
//   content         rename    accumulated
//   isStreaming     const     true
//   timestamp       inject    timestamp
//   emitOn: ALL_HOSTS   ← 同上
//
// ── tool_use ─────────────────────────────────────────────────────────
//   toolUseId       copy    toolUseId
//   toolName        rename  name
//   input           copy    input
//   status          const   "running"
//   timestamp       inject  timestamp
//   emitOn: ALL_HOSTS
//   postProcess: emitChangeSummaryIfFileEdit on ALL_HOSTS
//
// ── tool_result ──────────────────────────────────────────────────────
//   toolUseId       copy     toolUseId
//   status          ternary  isError → "error" / "completed"
//   result          fallback result, default "(no output)"
//   isError         copy     isError
//   timestamp       inject   timestamp
//   emitOn: ALL_HOSTS
//
// ── tool_progress ────────────────────────────────────────────────────
//   toolUseId       copy    toolUseId
//   result          rename  chunk
//   (no timestamp — IntelliJ/VS parity: progress update has no timestamp)
//   emitOn: ALL_HOSTS
//
// ── api_retry ────────────────────────────────────────────────────────
//   kind            const           "api_retry"
//   timestamp       inject          timestamp
//   attempt         copyIfPresent   attempt
//   maxRetries      copyIfPresent   maxRetries
//   retryDelayMs    copyIfPresent   retryDelayMs
//   errorStatus     copyIfPresent   errorStatus
//   errorCategory   copyIfPresent   errorCategory
//   messageId       injectIfPresent currentMessageId
//   emitOn: ALL_HOSTS
//   Note: generationStatus envelope (type="generationStatus", kind="api_retry") wraps these.
//   Note: messageId 由 IntelliJ/VS 宿主从自持的 _currentMessageId/_currentMessageId 注入，
//         VSCode dispatch 不传 currentMessageId → 字段省略。两端当前行为均保留。
//
// ── hook_event ───────────────────────────────────────────────────────
//   data            passthrough  data   ← entire opaque HookEvent map passed through
//   emitOn: ALL_HOSTS
//   Note: payloadType "hookEvent"; data is opaque Record<string,unknown> → passthrough
//   Note（2026-06-23）: 整块透传依赖内核已归一化 data；若 SDK HookEvent 未来加字段会原样透传到 webview
//         （当前字段集由内核 normalizeHookEvent 固定，见 packages/icode-sdk types HookEvent）。
//
// ── task_notification ────────────────────────────────────────────────
//   guard: dropIfMissing ["toolUseId","outputFile"]  ← null-return if missing (both TS + Kotlin + CS)
//   toolUseId            copy       toolUseId
//   status               switchMap  status: {failed→"error",stopped→"cancelled",killed→"cancelled",cancelled→"cancelled"}, default "completed"
//   isError              equals     status=="failed"  ← real TS: `isError: status === "error"`;
//                                   since only "failed" maps to "error", equals("failed") is equivalent.
//                                   Uses new "equals" primitive (boolean, not string).
//   result               copyIfPresent  summary
//   backgroundOutputFile rename         outputFile
//   timestamp            inject         timestamp
//   emitOn: ALL_HOSTS
//
// ── token_usage (handwritten) ────────────────────────────────────────
//   → output key is "payload" (not "data"); non-trivial sessionId fallback logic:
//     resolvedSessionId = event.data.sessionId && event.data.sessionId !== "unknown"
//                         ? event.data.sessionId : (injection.configSessionId ?? "unknown")
//   → typed/non-empty guards on costUsd/cacheHitRate/byRole (conditional spread).
//   Cannot be expressed as declarative rules → handwritten.
//
// ── subactivity ──────────────────────────────────────────────────────
//   kind            const           "subactivity"
//   timestamp       inject          timestamp
//   source          copy            source
//   sourceId        copyIfPresent   sourceId
//   elapsedMs       copy            elapsedMs
//   lastActivityAt  copy            lastActivityAt
//   messageId       copyIfPresent   messageId          ← from event (SDK may include it)
//   messageId       injectIfPresent currentMessageId   ← per-host: IntelliJ/VS inject own _currentMessageId;
//                                                        VSCode dispatch omits → field absent
//   bytes           copyIfPresent   bytes
//   tokens          copyIfPresent   tokens
//   toolsRun        copyIfPresent   toolsRun
//   currentTool     copyIfPresent   currentTool
//   headPreview     copyIfPresent   headPreview
//   staleThresholdMs    inject      staleThresholdMs   ← host-injected threshold (not from event)
//   criticalThresholdMs inject      criticalThresholdMs
//   emitOn: ALL_HOSTS
//   Note: staleThresholdMs/criticalThresholdMs are injected from host settings, not from event.
//         IntelliJ/VS omit them (no threshold injection in native hosts).
//   Note: messageId 由 IntelliJ/VS 宿主从自持的 _currentMessageId 注入（typed 世界 daemon
//         不在 subactivity 帧里带 messageId），VSCode dispatch 不传 currentMessageId → 省略。
//
// ── permission_request ───────────────────────────────────────────────
//   requestId               copy  requestId
//   toolName                copy  toolName
//   toolUseId               copy  toolUseId
//   input                   copy  input
//   permissionSuggestions   copyIfPresent  permissionSuggestions
//   emitOn: ["intellij","vs"]   ← VSCode routes via canUseTool callback (not postMessage path)
//
// ── permission_cancel ────────────────────────────────────────────────
//   requestId               copy  requestId
//   emitOn: ["intellij","vs"]   ← same rationale as permission_request
//   Note: `reason` is kernel-side diagnosis only; hosts do not branch on it → not mapped.
//
// ── result (handwritten) ─────────────────────────────────────────────
//   Multi-output: always emits loading{active:false} + conditionally emits error payload.
//   Uses injected errorMessages with dynamic string construction (errCliResultMaxTurns fn).
//   Cannot be expressed as declarative rules → handwritten.
//
// ── error (handwritten) ──────────────────────────────────────────────
//   Conditional null return (code="protocol" → drop). Multi-case code→category switchMap.
//   Appends retryHint to message string (conditional string concat).
//   fatal→"fatal"/"transient" level mapping plus injection of errorMessages strings.
//   Cannot be cleanly expressed declaratively → handwritten.
//
// ── kernel_trace (handwritten) ────────────────────────────────────────
//   headPreview is a template combining method, urlHost, urlPath, and a derived status
//   (statusCode ?? errorKind ?? "pending") — arithmetic expression not in Rule set.
//   lastActivityAt = startedAtMs + latencyMs — arithmetic expression not in Rule set.
//   → handwritten.
//
// ── error_notice (handwritten) ────────────────────────────────────────
//   auth_expired code triggers onAuthExpired() side-effect (no webview post).
//   message passes through scrubSecrets() sanitization.
//   suppressAuthExpiredTextMatcher flag management (IntelliJ).
//   Cannot be expressed declaratively → handwritten.
//
// ── session_status (handwritten) ──────────────────────────────────────
//   status="compacting" → generationStatus{kind:"compacting", active:true}
//   status=null WITHOUT permissionMode → active:false
//   status=null WITH permissionMode → no emit (that frame is a permission-mode change,
//     not the end of compaction; treating it as the end would let a mid-compaction mode
//     switch snap the stall banner back and re-arm the short wedge threshold)
//   Cannot be expressed declaratively (no dropIfPresent guard) → handwritten.
//
// ── system_init (handwritten) ─────────────────────────────────────────
//   Side-effects: updates slash command list, MCP status, session metadata.
//   IntelliJ/VS: feeds into commandTranslator/mcpTranslator sub-handlers.
//   → handwritten.
//
// ── subagent_update (handwritten) ─────────────────────────────────────
//   Throttled fan-out to subagent timeline (100ms trailing flush in VSCode SDK layer).
//   → handwritten.
//
// ── ade_capabilities ─────────────────────────────────────────────────
//   multimodal      copy    multimodal
//   timestamp       inject  timestamp
//   emitOn: ALL_HOSTS
//   Note: payloadType "adeCapabilities"；webview 幂等收敛（每 turn 起点一帧快照 + 降级补发），
//         无副作用、无状态 → trivial 可生成。
// ─────────────────────────────────────────────────────────────────────

/** 宿主标识符。VSCode 扩展 / IntelliJ 插件 / Visual Studio 扩展。 */
export type HostId = "vscode" | "intellij" | "vs"
export const ALL_HOSTS: HostId[] = ["vscode", "intellij", "vs"]

/**
 * 声明式转换原语 union（封闭集，Phase 2.1/2.2 定稿）。
 *
 * 原语说明：
 *  copy            — target = event[from]（字段名相同时也可用，语义明确）
 *  rename          — target = event[from]（字段改名）
 *  const           — target = 固定字面量值
 *  inject          — target = injection[key]（宿主注入对象里的 key，必须存在）
 *  injectIfPresent — target = injection[key]（injection[key] != null 时才产出该字段；
 *                    VSCode 不传 currentMessageId → 字段省略；IntelliJ/VS 传 → 字段在）
 *  equals          — target = (event[from] === value)，产出 boolean（不是字符串）。
 *                    专为 isError: status === "failed" 类场景设计，避免 switchMap 产出
 *                    字符串 "true"/"false" 再靠 codegen 二次转型。集合封闭后不再扩展。
 *  ternary         — target = event[from] truthy ? whenTrue : whenFalse（字符串值）
 *  switchMap       — target = cases[event[from]] ?? default（枚举映射，default 必填）
 *  fallback        — target = event[from] || default（空/falsy 时用 default）
 *  copyIfPresent   — target = event[from]（undefined 时省略该字段）
 *  template        — target = parts 拼接（field 引 event 字段，literal 是字面量字符串）
 *  passthrough     — target = event[from]（整块透传，不解构，通常是 opaque record/map）
 */
export type Rule =
  | { target: string; op: "copy"; from: string }
  | { target: string; op: "rename"; from: string }
  | { target: string; op: "const"; value: string | number | boolean }
  | { target: string; op: "inject"; key: string }
  | { target: string; op: "injectIfPresent"; key: string }
  | { target: string; op: "equals"; from: string; value: string }
  | { target: string; op: "ternary"; from: string; whenTrue: string; whenFalse: string }
  | { target: string; op: "switchMap"; from: string; cases: Record<string, string>; default: string }
  | { target: string; op: "fallback"; from: string; default: string }
  | { target: string; op: "copyIfPresent"; from: string }
  | { target: string; op: "template"; parts: Array<{ field: string } | { literal: string }> }
  | { target: string; op: "passthrough"; from: string }

/** 声明式可生成 translator 条目。 */
export interface TrivialEntry {
  event: string // events.ts 的 type literal
  kind: "trivial"
  payloadType: string // 输出 payload 的 type 判别值，如 "chatMessage"
  emitOn: HostId[] // 哪些宿主产此事件
  guard?: { dropIfMissing: string[] } // 所列字段全在（非 null/undefined/empty）才产 payload
  rules: Rule[]
  postProcess?: { fn: string; on: HostId[] } // 如 changeSummary fan-out
}

/** 不可生成、需人工函数实现的条目。 */
export interface HandwrittenEntry {
  event: string
  kind: "handwritten"
  fn: string // 函数名（SSOT，供 codegen 生成桩 / 测试桩）
}

export type MapEntry = TrivialEntry | HandwrittenEntry

/**
 * 事件完整映射表（覆盖 KNOWN_SERVER_EVENT_TYPES 全集，gen-translators 的覆盖闸 enforce）。
 *
 * 顺序与 KNOWN_SERVER_EVENT_TYPES 一致，方便对照。
 * trivial / handwritten 条数以 tests/unit/translator-map.test.ts 的断言为准（此处不写死，防漂移）。
 */
export const TRANSLATOR_MAP: MapEntry[] = [
  // ─── assistant_text ──────────────────────────────────────────────
  {
    event: "assistant_text",
    kind: "trivial",
    payloadType: "chatMessage",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "id", op: "rename", from: "messageId" },
      { target: "role", op: "const", value: "assistant" },
      { target: "content", op: "rename", from: "text" },
      { target: "isStreaming", op: "const", value: false },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── assistant_thinking ──────────────────────────────────────────
  {
    event: "assistant_thinking",
    kind: "trivial",
    payloadType: "thinking",
    emitOn: ALL_HOSTS,
    rules: [
      {
        target: "id",
        op: "template",
        parts: [
          { literal: "thinking-" },
          { field: "messageId" },
          { literal: "-" },
          { field: "blockIndex" },
        ],
      },
      { target: "content", op: "rename", from: "text" },
      { target: "isStreaming", op: "const", value: false },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── partial_assistant_text ─────────────────────────────────────
  // 2026-07-21 三宿主开逐 token 流式：daemon 恒产 stream_event（appServerTurnRunner
  // includePartialMessages=true）且 normalizer 合帧（review F9）；IntelliJ/VS 手写 dispatcher
  // 已接线生成翻译（review F1）；渲染层三宿主共享 webview-ui，同 id upsert 打字链。
  {
    event: "partial_assistant_text",
    kind: "trivial",
    payloadType: "chatMessage",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "id", op: "rename", from: "messageId" },
      { target: "role", op: "const", value: "assistant" },
      { target: "content", op: "rename", from: "accumulated" }, // accumulated, not text!
      { target: "isStreaming", op: "const", value: true },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── partial_assistant_thinking ─────────────────────────────────
  // 同上：2026-07-21 三宿主开逐 token 流式（id 与终态 assistant_thinking 同模板，流式块被终态收口）
  {
    event: "partial_assistant_thinking",
    kind: "trivial",
    payloadType: "thinking",
    emitOn: ALL_HOSTS,
    rules: [
      {
        target: "id",
        op: "template",
        parts: [
          { literal: "thinking-" },
          { field: "messageId" },
          { literal: "-" },
          { field: "blockIndex" },
        ],
      },
      { target: "content", op: "rename", from: "accumulated" }, // accumulated for streaming
      { target: "isStreaming", op: "const", value: true },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── tool_use ───────────────────────────────────────────────────
  {
    event: "tool_use",
    kind: "trivial",
    payloadType: "toolCard",
    emitOn: ALL_HOSTS,
    // 2026-08-13 补上 vscode：cliManager 退役（5f4114832）时 finalizeFileChanges 没迁进
    // tabSessionAdapter，VSCode 侧「本轮变更」实时链路一直是死的（消费侧的组件/持久化/重放都在）
    postProcess: { fn: "emitChangeSummaryIfFileEdit", on: ALL_HOSTS },
    rules: [
      { target: "toolUseId", op: "copy", from: "toolUseId" },
      { target: "toolName", op: "rename", from: "name" },
      { target: "input", op: "copy", from: "input" },
      { target: "status", op: "const", value: "running" },
      { target: "timestamp", op: "inject", key: "timestamp" },
      // ACP 富展示透传（optional，无则不落 key；webview 有 presentation 优先用、缺省回落现状渲染）
      { target: "presentation", op: "copyIfPresent", from: "presentation" },
    ],
  },

  // ─── tool_result ────────────────────────────────────────────────
  {
    event: "tool_result",
    kind: "trivial",
    payloadType: "toolCardUpdate",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "toolUseId", op: "copy", from: "toolUseId" },
      { target: "status", op: "ternary", from: "isError", whenTrue: "error", whenFalse: "completed" },
      { target: "result", op: "fallback", from: "result", default: "(no output)" },
      { target: "isError", op: "copy", from: "isError" },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── tool_progress ──────────────────────────────────────────────
  // No timestamp — TS & native parity: progress update has no timestamp field
  {
    event: "tool_progress",
    kind: "trivial",
    payloadType: "toolCardUpdate",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "toolUseId", op: "copy", from: "toolUseId" },
      { target: "result", op: "rename", from: "chunk" },
    ],
  },

  // ─── result (handwritten) ───────────────────────────────────────
  // Multi-output (loading + conditional error), injected errorMessages with dynamic fn.
  { event: "result", kind: "handwritten", fn: "translateResult" },

  // ─── api_retry ──────────────────────────────────────────────────
  // payloadType is the generationStatus envelope; kind="api_retry" is a payload field.
  // messageId: IntelliJ/VS inject from self-held _currentMessageId; VSCode omits (field absent).
  {
    event: "api_retry",
    kind: "trivial",
    payloadType: "generationStatus",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "kind", op: "const", value: "api_retry" },
      { target: "timestamp", op: "inject", key: "timestamp" },
      { target: "attempt", op: "copyIfPresent", from: "attempt" },
      { target: "maxRetries", op: "copyIfPresent", from: "maxRetries" },
      { target: "retryDelayMs", op: "copyIfPresent", from: "retryDelayMs" },
      { target: "errorStatus", op: "copyIfPresent", from: "errorStatus" },
      { target: "errorCategory", op: "copyIfPresent", from: "errorCategory" },
      { target: "messageId", op: "injectIfPresent", key: "currentMessageId" },
    ],
  },

  // ─── error (handwritten) ────────────────────────────────────────
  // Conditional null (code="protocol"→drop), multi-case switchMap, string concat for hints.
  { event: "error", kind: "handwritten", fn: "translateTurnError" },

  // ─── permission_request ─────────────────────────────────────────
  // emitOn: ["intellij","vs"] — VSCode routes via canUseTool callback, not postMessage.
  {
    event: "permission_request",
    kind: "trivial",
    payloadType: "permissionRequest",
    emitOn: ["intellij", "vs"],
    rules: [
      { target: "requestId", op: "copy", from: "requestId" },
      { target: "toolName", op: "copy", from: "toolName" },
      { target: "toolUseId", op: "copy", from: "toolUseId" },
      { target: "input", op: "copy", from: "input" },
      { target: "permissionSuggestions", op: "copyIfPresent", from: "permissionSuggestions" },
    ],
  },

  // ─── permission_cancel ──────────────────────────────────────────
  // emitOn 与 permission_request 同口径：VSCode 走 SDK canUseTool 回调路径（appServerClient →
  // DaemonSession → adapter），不经 postMessage translator。
  {
    event: "permission_cancel",
    kind: "trivial",
    payloadType: "permissionCancelRequest",
    emitOn: ["intellij", "vs"],
    rules: [{ target: "requestId", op: "copy", from: "requestId" }],
  },

  // ─── system_init (handwritten) ──────────────────────────────────
  // Side-effects: slash commands, MCP status, session metadata updates.
  { event: "system_init", kind: "handwritten", fn: "handleSystemInit" },

  // ─── subagent_update (handwritten) ──────────────────────────────
  // Throttled fan-out to subagent timeline (100ms trailing flush).
  { event: "subagent_update", kind: "handwritten", fn: "handleSubagentUpdate" },

  // ─── hook_event ─────────────────────────────────────────────────
  // data is opaque HookEvent map → passthrough entire data record.
  {
    event: "hook_event",
    kind: "trivial",
    payloadType: "hookEvent",
    emitOn: ALL_HOSTS,
    rules: [{ target: "data", op: "passthrough", from: "data" }],
  },

  // ─── task_notification ──────────────────────────────────────────
  // guard: drop if toolUseId or outputFile missing (only background tasks have outputFile).
  // isError: derived from switchMap output of status; expressed as switchMap on raw "status"
  // with cases:{failed:"true"} default:"false" — codegen converts string to boolean.
  {
    event: "task_notification",
    kind: "trivial",
    payloadType: "toolCardUpdate",
    emitOn: ALL_HOSTS,
    guard: { dropIfMissing: ["toolUseId", "outputFile"] },
    rules: [
      { target: "toolUseId", op: "copy", from: "toolUseId" },
      {
        target: "status",
        op: "switchMap",
        from: "status",
        cases: { failed: "error", stopped: "cancelled", killed: "cancelled", cancelled: "cancelled" },
        default: "completed",
      },
      // isError: real TS is `status === "error"` (on already-mapped value).
      // Equivalent on raw field: only "failed" maps to "error", so equals("failed") → true.
      // "equals" produces a boolean directly — no string-to-bool conversion needed by codegen.
      { target: "isError", op: "equals", from: "status", value: "failed" },
      { target: "result", op: "copyIfPresent", from: "summary" },
      { target: "backgroundOutputFile", op: "rename", from: "outputFile" },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  // ─── token_usage (handwritten) ──────────────────────────────────
  // Output key is "payload" (not "data"); sessionId fallback logic (configSessionId injection);
  // typed guards on costUsd/cacheHitRate/byRole. Cannot be expressed declaratively.
  { event: "token_usage", kind: "handwritten", fn: "translateTokenUsage" },

  // ─── api_usage (handwritten) ────────────────────────────────────
  // Real API token counts. Kept separate from token_usage/context meter semantics.
  { event: "api_usage", kind: "handwritten", fn: "translateApiUsage" },

  // ─── subactivity ────────────────────────────────────────────────
  // staleThresholdMs/criticalThresholdMs are host-injected (VSCode settings), not from event.
  // IntelliJ/VS omit threshold injection — injection keys are optional in codegen context.
  // messageId: IntelliJ/VS inject from self-held _currentMessageId (daemon doesn't include it
  // in typed subactivity events); VSCode dispatch omits currentMessageId → field absent.
  {
    event: "subactivity",
    kind: "trivial",
    payloadType: "generationStatus",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "kind", op: "const", value: "subactivity" },
      { target: "timestamp", op: "inject", key: "timestamp" },
      { target: "source", op: "copy", from: "source" },
      { target: "sourceId", op: "copyIfPresent", from: "sourceId" },
      { target: "elapsedMs", op: "copy", from: "elapsedMs" },
      { target: "lastActivityAt", op: "copy", from: "lastActivityAt" },
      { target: "messageId", op: "copyIfPresent", from: "messageId" },
      { target: "messageId", op: "injectIfPresent", key: "currentMessageId" },
      { target: "bytes", op: "copyIfPresent", from: "bytes" },
      { target: "tokens", op: "copyIfPresent", from: "tokens" },
      { target: "toolsRun", op: "copyIfPresent", from: "toolsRun" },
      { target: "currentTool", op: "copyIfPresent", from: "currentTool" },
      { target: "headPreview", op: "copyIfPresent", from: "headPreview" },
      { target: "staleThresholdMs", op: "inject", key: "staleThresholdMs" },
      { target: "criticalThresholdMs", op: "inject", key: "criticalThresholdMs" },
    ],
  },

  // ─── error_notice (handwritten) ─────────────────────────────────
  // auth_expired → onAuthExpired() side-effect (no webview post in IntelliJ/VS).
  // message → scrubSecrets() sanitization.
  { event: "error_notice", kind: "handwritten", fn: "translateErrorNotice" },

  // ─── session_status (handwritten) ───────────────────────────────
  // status=null is shared with permission-mode-change frames; a declarative rule would
  // emit active=false for those too and falsely end compaction. The Rule set has
  // guard:dropIfMissing but no dropIfPresent, so the exclusion cannot be expressed.
  // Also drives adapter-side stall suppression (side-effect) → handwritten.
  { event: "session_status", kind: "handwritten", fn: "translateSessionStatus" },

  // ─── kernel_trace (handwritten) ──────────────────────────────────
  // headPreview = `${method} ${urlHost}${urlPath} ${statusCode ?? errorKind ?? "pending"}`
  // lastActivityAt = startedAtMs + latencyMs (arithmetic expression, not in Rule set).
  { event: "kernel_trace", kind: "handwritten", fn: "translateKernelTrace" },

  // ─── ade_capabilities ────────────────────────────────────────────
  // 多模态能力快照（spec 2026-08-04-multimodal-client-orchestration §5）：webview 据此门控附图入口。
  // 纯字段搬运、无副作用、无跨帧状态（webview 侧幂等收敛）→ trivial 可生成。
  {
    event: "ade_capabilities",
    kind: "trivial",
    payloadType: "adeCapabilities",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "multimodal", op: "copy", from: "multimodal" },
      { target: "timestamp", op: "inject", key: "timestamp" },
    ],
  },

  {
    event: "image_context",
    kind: "trivial",
    payloadType: "imageContext",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "sourceMessageId", op: "copy", from: "sourceMessageId" },
      { target: "toolUseId", op: "copyIfPresent", from: "toolUseId" },
      { target: "status", op: "copy", from: "status" },
      { target: "text", op: "copy", from: "text" },
      { target: "errorCode", op: "copyIfPresent", from: "errorCode" },
    ],
  },

  // ─── session_changes ─────────────────────────────────────────────
  // 会话净差异快照（spec 2026-09-07-composer-diff-summary §6.2/§6.3）：输入框上方汇总条的数据源。
  // 确定性字段搬运（snapshot 整块透传 + bindingId 条件注入），宿主不重算行数、无副作用、无跨帧状态
  // （webview 按 bindingId/revision 一次性快照替换；缺 bindingId 的帧在 webview 丢弃——未绑定会话）。
  // bindingId 是宿主面板绑定身份，随 Injection 注入（宿主构造 dispatch 时携带当前 binding；
  // 未绑定时省略，故 injectIfPresent）。
  {
    event: "session_changes",
    kind: "trivial",
    payloadType: "sessionChanges",
    emitOn: ALL_HOSTS,
    rules: [
      { target: "snapshot", op: "passthrough", from: "snapshot" },
      { target: "bindingId", op: "injectIfPresent", key: "bindingId" },
    ],
  },
]

/** 本映射表覆盖的事件 type 集合（自动派生，供外部 parity 校验）。 */
export const TRANSLATOR_MAP_EVENT_TYPES: ReadonlySet<string> = new Set(TRANSLATOR_MAP.map((e) => e.event))
