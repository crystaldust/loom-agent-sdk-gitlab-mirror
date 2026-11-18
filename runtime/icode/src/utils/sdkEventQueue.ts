import type { UUID } from 'crypto'
import { randomUUID } from 'crypto'
import { getIsNonInteractiveSession, getSessionId } from '../bootstrap/state.js'
import { currentThreadId, currentTurnGeneration } from '../bootstrap/threadContext.js'
import type { SdkWorkflowProgress } from '../types/tools.js'
import type { ErrorNoticeFrame } from '../services/api/errorNotice.js'
import { createSignal } from './signal.js'

type TaskStartedEvent = {
  type: 'system'
  subtype: 'task_started'
  task_id: string
  tool_use_id?: string
  description: string
  task_type?: string
  workflow_name?: string
  prompt?: string
}

type TaskProgressEvent = {
  type: 'system'
  subtype: 'task_progress'
  task_id: string
  tool_use_id?: string
  description: string
  usage: {
    total_tokens: number
    tool_uses: number
    duration_ms: number
  }
  last_tool_name?: string
  summary?: string
  // Delta batch of workflow state changes. Clients upsert by
  // `${type}:${index}` then group by phaseIndex to rebuild the phase tree,
  // same fold as collectFromEvents + groupByPhase in PhaseProgress.tsx.
  workflow_progress?: SdkWorkflowProgress[]
}

// Emitted when a foreground agent completes without being backgrounded.
// Drained by drainSdkEvents() directly into the output stream — does NOT
// go through the print.ts XML task_notification parser and does NOT trigger
// the LLM loop. Consumers (e.g. VS Code session.ts) use this to remove the
// task from the subagent panel.
type TaskNotificationSdkEvent = {
  type: 'system'
  subtype: 'task_notification'
  task_id: string
  tool_use_id?: string
  status: 'completed' | 'failed' | 'stopped'
  output_file: string
  summary: string
  usage?: {
    total_tokens: number
    tool_uses: number
    duration_ms: number
  }
}

// Topic 2：内核侧 HTTP 调用元数据。由 traceableHttp.ts 的 KernelTraceHook
// 触发；emitKernelTrace 会直接写 icode session jsonl，同时保留 SDK stdout 事件给宿主
// 做实时 UI。schema 见 entrypoints/sdk/coreSchemas.ts SDKKernelTraceMessageSchema。
type KernelTraceEvent = {
  type: 'kernel_trace'
  trace_id: string
  method: string
  url_host: string
  url_path: string
  status_code?: number
  latency_ms: number
  attempt: number
  error_kind?: 'timeout' | 'network' | 'http-4xx' | 'http-5xx' | 'abort' | 'unknown'
  error_detail?: string
  started_at_ms: number
}

// Mirrors notifySessionStateChanged. The CCR bridge already receives this
// via its own listener; SDK consumers (scmuxd, VS Code) need the same signal
// to know when the main turn's generator is idle vs actively producing.
// The 'idle' transition fires AFTER heldBackResult flushes and the bg-agent
// do-while loop exits — so SDK consumers can trust it as the authoritative
// "turn is over" signal even when result was withheld for background agents.
type SessionStateChangedEvent = {
  type: 'system'
  subtype: 'session_state_changed'
  state: 'idle' | 'running' | 'requires_action'
}

// app-server daemon 的 mid-turn ContextMeter 刷新。autoCompactIfNeeded 在每个 model call
// 前 enqueue（daemon 无 legacy --print 的 stdout 直写通道），daemon flushThreadSdkEvents 逐轮
// drain → AppServerNormalizer.normalizeTokenUsage 读顶层 current/threshold（扁平，非 {type,data}）。
// 字段与 buildTokenUsageSnapshot(TokenUsageSnapshot) 同形，直接 spread。
type TokenUsageSdkEvent = {
  type: 'token_usage'
  sessionId: string
  current: number
  threshold: number
  warning?: 'approaching' | 'critical'
  model?: string
  /** pre_call=ModelCall 起点信号；turn_end=纯 context 快照。缺省按 pre_call（旧 binary 兼容） */
  phase?: 'pre_call' | 'turn_end'
}

// 带外错误通知（spec 2026-07-31 workspace-id-spawn-race §4.3）。形状复用 services/api/errorNotice
// 的 ErrorNoticeFrame —— appServerNormalizer 已有 `system/error_notice` 分支，转 typed error_notice
// 后三宿主既有薄分派直接消费，协议与 translator 零改动。
// 用途：让「隧道静默失效、已回落老 SSE 接口」这类降级对用户可见，不再只躺在会话日志里。
type ErrorNoticeSdkEvent = ErrorNoticeFrame

// LOOM PATCH (multimodal): ADE 能力快照（spec 2026-08-04-multimodal-client-orchestration §5）。
// 每个 turn 起点 force 发一帧 + sticky 降级时补发；webview 据此门控附图入口。
// 刻意挂 turn 边界：本队列按 thread drain（drainSdkEventsForThread），thread 上下文外入队会被丢弃，
// 「握手一完成就带外推送」在 daemon 下不可达。
type AdeCapabilitiesSdkEvent = {
  type: 'system'
  subtype: 'ade_capabilities'
  multimodal: 'supported' | 'unsupported' | 'unknown'
}

export type ImageContextSdkEvent = {
  type: 'system'
  subtype: 'image_context'
  sourceMessageId: string
  toolUseId?: string
  status: 'parsed' | 'failed' | 'cancelled'
  text: string
  errorCode?: string
}

export type SdkEvent =
  | ImageContextSdkEvent
  | AdeCapabilitiesSdkEvent
  | TaskStartedEvent
  | TaskProgressEvent
  | TaskNotificationSdkEvent
  | SessionStateChangedEvent
  | KernelTraceEvent
  | TokenUsageSdkEvent
  | ErrorNoticeSdkEvent

const MAX_QUEUE_SIZE = 1000
const queue: Array<{ event: SdkEvent; threadId?: string; turnGeneration?: number }> = []
const taskNotifications = createSignal()
/** Headless delivery may otherwise be idle by the time async task cleanup finishes. */
export const subscribeToSdkTaskNotifications = taskNotifications.subscribe

function isKernelTraceEvent(event: SdkEvent): event is KernelTraceEvent {
  return event.type === 'kernel_trace'
}

/**
 * @returns true = 已入队；false = 被静默丢弃（TUI 模式 / 队列满且本事件无 thread 归属）。
 *
 * LOOM PATCH：返回值是给「按值去重、只在真发出去时才记账」的调用方用的
 * （见 services/multimodal/capability.ts 的 emitAdeCapabilitiesIfChanged）。此前那类调用方
 * 把记账写在本函数调用之后，以为丢弃路径会抛错——实际两条丢弃分支都是 return，记账照样执行，
 * 于是「已记为发过、实际没发」，后续同值的变化帧被永久抑制。既有调用方忽略返回值即可，行为不变。
 */
export function enqueueSdkEvent(event: SdkEvent): boolean {
  // SDK events are only consumed (drained) in headless/streaming mode.
  // In TUI mode they would accumulate up to the cap and never be read.
  if (!getIsNonInteractiveSession()) {
    return false
  }
  const threadId = currentThreadId()
  const turnGeneration = currentTurnGeneration()
  if (queue.length >= MAX_QUEUE_SIZE) {
    const orphanIndex = queue.findIndex(item => item.threadId === undefined)
    if (orphanIndex >= 0) {
      queue.splice(orphanIndex, 1)
    } else if (threadId === undefined) {
      return false
    } else {
      queue.shift()
    }
  }
  queue.push({ event, threadId, turnGeneration })
  if (event.type === 'system' && event.subtype === 'task_notification') taskNotifications.emit()
  return true
}

export function drainSdkEvents(): Array<
  SdkEvent & { uuid: UUID; session_id: string }
> {
  if (queue.length === 0) {
    return []
  }
  const events = queue.splice(0)
  return events.map(({ event }) => ({
    ...event,
    uuid: randomUUID(),
    session_id: getSessionId(),
  }))
}

export function drainSdkEventsForThread(threadId: string, turnGeneration?: number): Array<
  SdkEvent & { uuid: UUID; session_id: string }
> {
  if (queue.length === 0) {
    return []
  }
  const matched: SdkEvent[] = []
  const remaining: typeof queue = []
  for (const item of queue) {
    if (item.threadId === undefined) {
      continue
    }
    if (item.threadId !== threadId) {
      remaining.push(item)
      continue
    }
    if (item.turnGeneration === turnGeneration) {
      matched.push(item.event)
      continue
    }
    if (isKernelTraceEvent(item.event) || (item.event.type === 'system' && item.event.subtype === 'image_context')) {
      continue
    }
    matched.push(item.event)
  }
  queue.splice(0, queue.length, ...remaining)
  return matched.map(e => ({
    ...e,
    uuid: randomUUID(),
    session_id: getSessionId(),
  }))
}

/**
 * Emit a task_notification SDK event for a task reaching a terminal state.
 *
 * registerTask() always emits task_started; this is the closing bookend.
 * Call this from any exit path that sets a task terminal WITHOUT going
 * through enqueuePendingNotification-with-<task-id> (print.ts parses that
 * XML into the same SDK event, so paths that do both would double-emit).
 * Paths that suppress the XML notification (notified:true pre-set, kill
 * paths, abort branches) must call this directly so SDK consumers
 * (Scuttle's bg-task dot, VS Code subagent panel) see the task close.
 */
export function emitTaskTerminatedSdk(
  taskId: string,
  status: 'completed' | 'failed' | 'stopped',
  opts?: {
    toolUseId?: string
    summary?: string
    outputFile?: string
    usage?: { total_tokens: number; tool_uses: number; duration_ms: number }
  },
): void {
  enqueueSdkEvent({
    type: 'system',
    subtype: 'task_notification',
    task_id: taskId,
    tool_use_id: opts?.toolUseId,
    status,
    output_file: opts?.outputFile ?? '',
    summary: opts?.summary ?? '',
    usage: opts?.usage,
  })
}
