/**
 * Phase 6 收尾（A2）：内核侧归一化器。
 *
 * 把内核 `ask()` 产出的**原始 SDKMessage**（`Record<string, unknown>`，与 legacy stdout stream-json 同形）
 * 归一化为 **typed v1 `ServerEvent`** —— daemon 出口直接 emit，三宿主退役自写 translator（design spec
 * `docs/specs/2026-06-22-phase6-collapse-finalize-design.md`）。
 *
 * 逻辑 SSOT 移植自 `packages/icode-sdk/src/messageNormalizer.ts`（619 行，验证过的有状态归一化）+
 * `streamAccumulator.ts`（流式 partial 拼接）+ `subagentFolder.ts`（子 agent 折叠）+
 * `subactivityTracker.ts`（tick/节流心跳）。`resources/icode` 是独立 bun fork、**不能 import @loom/icode-sdk
 * 也不 import @loom/host-protocol**，故是「移植（复制 + 改造）」而非复用：typed 事件用内核手写的 plain TS
 * 类型/对象字面量，形状逐一对齐 `@loom/host-protocol` v1 `events.ts` 的 union（camelCase：messageId /
 * toolUseId / isError / durationMs …），但**不 import 它**。
 *
 * 与 SDK normalizer 的行为差异（A3 golden 对照需知）：
 * - 输出对象形状 = v1 `ServerEvent`（不是 SDK Message）。绝大多数事件字段名一致（SDK Message 本就 camelCase）；
 *   token_usage 与 SDK 保持一致：`{type:"token_usage", data: Record<string,unknown>}`（嵌套 data，opaque 透传）。
 * - subactivity：SDK 由 IcodeSession 注入外部 SubactivityTracker；这里内置一份等价 tracker，tick fire 经
 *   构造注入的 `emitSubactivity` 回调吐 `{type:"subactivity", ...}`。tickMs=0 表示不起 timer（测试用）。
 * - mcp_status_update：SDK normalizer 产 `{type:"mcp_status", data}`，但 v1 events union **无 mcp_status 成员**
 *   （MCP 状态走 mcp/status RPC，非 turn 事件流）—— 故本归一化器**不 emit** mcp_status（与「未识别帧不 emit」一致）。
 * - 未识别帧：不 emit（与 SDK normalizer 一致）。绝不 throw。
 */

import { validateServerEvent, validateModeFromEnv, type ValidateMode } from './appServerEventValidation.js'
import { isDaemonHiddenSlashCommand } from './daemonCommandPolicy.js'
import { SubagentFolder, type SubagentTimelineEntry, type SubagentTimelineUpdate } from './appServerSubagentFolder.js'

export type { SubagentTimelineEntry } from './appServerSubagentFolder.js'

// ============================================================================
// typed v1 ServerEvent（内核手写，形状对齐 @loom/host-protocol v1 events.ts，不 import）
// ============================================================================

export type ServerEvent =
  | { type: 'assistant_text'; text: string; messageId: string }
  | { type: 'assistant_thinking'; text: string; messageId: string; blockIndex: number }
  | { type: 'partial_assistant_text'; messageId: string; blockIndex: number; delta: string; accumulated: string }
  | { type: 'partial_assistant_thinking'; messageId: string; blockIndex: number; delta: string; accumulated: string }
  | { type: 'tool_use'; toolUseId: string; name: string; input: Record<string, unknown>; parentToolUseId?: string }
  | {
      type: 'tool_result'
      toolUseId: string
      result: string
      isError: boolean
      execution?: {
        exitCode?: number | null
        signal?: string | null
        timedOut?: boolean
        cancelled?: boolean
      }
    }
  | {
      type: 'tool_progress'
      toolUseId: string
      chunk: string
      toolName?: string
      elapsedTimeSeconds?: number
      totalBytes?: number
      totalLines?: number
      taskId?: string
      truncated?: boolean
      toolsRun?: number
      tokens?: number
      currentTool?: string
    }
  | {
      type: 'result'
      subtype: string
      durationMs: number
      isError: boolean
      numTurns?: number
      forkCheckpoint?: Record<string, unknown>
      errorMessage?: string
    }
  | {
      type: 'api_retry'
      attempt?: number
      maxRetries?: number
      retryDelayMs?: number
      errorStatus?: number | null
      errorCategory?: string
    }
  | { type: 'error'; code: string; message: string; fatal: boolean }
  | { type: 'system_init'; sessionId: string; model: string; tools: string[]; slashCommands: SlashCommand[] }
  | { type: 'subagent_update'; rootToolUseId: string; entries: SubagentTimelineEntry[]; omittedCount?: number }
  | { type: 'hook_event'; data: HookEvent }
  | {
      type: 'task_notification'
      taskId: string
      status: string
      toolUseId?: string
      outputFile?: string
      summary?: string
    }
  | {
      type: 'token_usage'
      data: Record<string, unknown> // 内核 TokenUsageEvent(sessionId/current/threshold/warning/byRole/costUsd…), opaque 透传
    }
  | {
      type: 'api_usage'
      usage: {
        inputTokens: number
        outputTokens: number
        cacheCreationInputTokens?: number
        cacheReadInputTokens?: number
      }
      model?: string
    }
  | {
      type: 'subactivity'
      source: string
      elapsedMs: number
      lastActivityAt: number
      sourceId?: string
      messageId?: string
      bytes?: number
      tokens?: number
      toolsRun?: number
      currentTool?: string
      headPreview?: string
      parentSourceId?: string
      staleThresholdMs?: number
      criticalThresholdMs?: number
    }
  | {
      type: 'error_notice'
      code: string
      severity: string
      message: string
      suggestedAction?: string
      messageId?: string
      terminal?: boolean
      diagnosticId?: string
    }
  // 会话级状态帧（setSDKStatus，见 cli/print.ts）。目前唯一取值是 compact 期间的
  // 'compacting'，结束发 null。status 保持 string|null 不窄化成字面量联合：内核侧是
  // union、后续会扩值，宿主按 === 'compacting' 判定天然对未知值不命中。
  // permissionMode 可选：权限模式变更走同一 subtype 且 status 恒为 null，宿主靠它把
  // 「压缩结束」与「权限模式变更」区分开。
  | { type: 'session_status'; status: string | null; permissionMode?: string }
  | { type: 'ade_capabilities'; multimodal: string }
  | { type: 'image_context'; sourceMessageId: string; toolUseId?: string; status: string; text: string; errorCode?: string }

  | {
      type: 'kernel_trace'
      traceId: string
      method: string
      urlHost: string
      urlPath: string
      latencyMs: number
      attempt: number
      startedAtMs: number
      statusCode?: number
      errorKind?: string
      errorDetail?: string
    }
  | {
      type: 'compaction_status'
      phase: 'started' | 'completed' | 'failed' | 'skipped'
      trigger: 'auto' | 'manual'
      preTokens?: number
      postTokens?: number
      ptlTruncatedAttempts?: number
      usage?: {
        inputTokens: number
        outputTokens: number
        cacheReadInputTokens?: number
        cacheCreationInputTokens?: number
      }
      reason?: 'circuit_breaker_open' | 'not_enough_messages' | 'cancelled'
      errorCode?: string
      errorMessage?: string
      consecutiveFailures?: number
      circuitBroken?: boolean
    }
  | {
      type: 'message_discarded'
      messageIds: string[]
      reason: 'stream_retry' | 'content_refusal'
    }
  | { type: 'sdk_thinking_delta'; blockId: string; delta: string }
  | { type: 'sdk_thinking_completed'; blockId: string; text: string }
  | { type: 'sdk_thinking_discarded'; blockIds: string[] }
  | {
      type: 'tool_input_started'
      toolUseId: string
      toolName: string
    }
  | {
      type: 'tool_input_progress'
      toolUseId: string
      toolName: string
      inputBytes: number
    }
  | {
      type: 'run_recovery'
      kind: 'max_output_tokens' | 'empty_response'
      attempt: number
      maxAttempts: number
    }

export interface SlashCommand {
  name: string
  description: string
  source: string
  argumentHint?: string
  scope?: 'project' | 'user'
}

export interface HookEvent {
  hookId: string
  hookName: string
  hookEvent: string
  status: 'running' | 'success' | 'error'
  stdout?: string
  stderr?: string
  output?: string
  exitCode?: number
  timestamp: number
}

/** subactivity source 已知值（forward-compat：以字符串透传，已知列表只用于派生）。 */
export type SubactivitySource = 'bash' | 'mcp_tool' | 'subagent' | 'thinking' | (string & {})

/** emitSubactivity 回调载荷（= v1 subactivity 事件去掉 type 字段，由本类补 type）。 */
export interface SubactivityPayload {
  source: SubactivitySource
  sourceId: string
  /** 从该 sourceId 首次 enterSource 至今的累计毫秒数。 */
  elapsedMs: number
  lastActivityAt: number
  parentSourceId?: string
  bytes?: number
  tokens?: number
  toolsRun?: number
  currentTool?: string
  headPreview?: string
}

export interface AppServerNormalizerOptions {
  /** subactivity 心跳间隔（毫秒）。0 = 不起 timer（测试用 / 关闭心跳）。 */
  tickMs: number
  /** tick fire / source 出表时调，吐 typed subactivity 事件（已含 type:"subactivity"）。 */
  emitSubactivity: (ev: ServerEvent & { type: 'subactivity' }) => void
  /** 是否产出 hook_event（默认 true，与 SDK NormalizerOptions.includeHookEvents 一致）。 */
  includeHookEvents?: boolean
  /**
   * 出口事件 fail-closed 自校验模式（B2，深挖方案 docs/testing/deep-bug-hunting-strategy.md）。
   * 缺省读 env LOOM_APP_SERVER_VALIDATE_EVENTS（默认 off=prod 零开销、绝不 throw）；测试注 'throw' 拦漏字段。
   */
  validateEvents?: ValidateMode
  /** 为 direct-provider 会话日志启用逐文本块唯一公开 messageId，并在一轮内按块去重。 */
  perBlockTextIds?: boolean
}

// ============================================================================
// 内置 SubactivityTracker（移植自 packages/icode-sdk/src/subactivityTracker.ts）
// ============================================================================

interface ActiveSource {
  source: SubactivitySource
  sourceId: string
  /** 该 sourceId 首次 enterSource 的时间戳；复用时保留，用于跨 enter/exit 的累计计时。 */
  enteredAt: number
  lastActivityAt: number
  parentSourceId?: string
  bytes?: number
  tokens?: number
  toolsRun?: number
  currentTool?: string
  headPreview?: string
  timer: ReturnType<typeof setTimeout> | null
}

interface ActivityFields {
  bytes?: number
  tokens?: number
  toolsRun?: number
  currentTool?: string
  headPreview?: string
}

/**
 * 维护「活跃 source」表 + 每个 source 独立 setTimeout 心跳。归一化器在识别 tool_use_block /
 * tool_progress / content_block_start 等帧时调 enterSource / recordActivity / exitSource。
 *
 * 每个 source 在 enterSource / recordActivity 后安排一个 setTimeout(tickMs)，到期 emit subactivity；
 * recordActivity 重置 timer（每条 activity 后再静默 tickMs 才触发）。tickMs=0 时不起 timer，仅 exitSource
 * 会主动 emit 终帧（保留 SDK 行为：exit 必发最后一帧含 elapsedMs 终值）。
 */
class InternalSubactivityTracker {
  private readonly table = new Map<string, ActiveSource>()
  /** 保留 sourceId 首次 enterSource 时间，exitSource 后复用时继承 enteredAt。 */
  private readonly firstEnteredAt = new Map<string, number>()
  private readonly tickMs: number
  /** sync=true：exitSource 在 process() 同步调用栈内 emit（throw 模式可 inline fail-closed）；
   *  sync=false：scheduleTimer 的 setTimeout 异步 emit（不能 inline throw，否则成 unhandled rejection）。 */
  private readonly onEmit: (payload: SubactivityPayload, sync: boolean) => void

  constructor(tickMs: number, onEmit: (payload: SubactivityPayload, sync: boolean) => void) {
    this.tickMs = tickMs
    this.onEmit = onEmit
  }

  enterSource(source: SubactivitySource, sourceId: string, parentSourceId?: string): void {
    const now = Date.now()
    const existing = this.table.get(sourceId)
    if (existing?.timer) clearTimeout(existing.timer)

    if (!this.firstEnteredAt.has(sourceId)) {
      this.firstEnteredAt.set(sourceId, now)
    }

    const src: ActiveSource = {
      source,
      sourceId,
      enteredAt: this.firstEnteredAt.get(sourceId)!,
      lastActivityAt: now,
      parentSourceId,
      timer: null,
    }
    this.table.set(sourceId, src)
    this.scheduleTimer(src)
  }

  recordActivity(source: SubactivitySource, sourceId: string, fields: ActivityFields): void {
    const cur = this.table.get(sourceId)
    if (!cur) return
    cur.lastActivityAt = Date.now()
    if (fields.bytes !== undefined) cur.bytes = fields.bytes
    if (fields.tokens !== undefined) cur.tokens = fields.tokens
    if (fields.toolsRun !== undefined) cur.toolsRun = fields.toolsRun
    if (fields.currentTool !== undefined) cur.currentTool = fields.currentTool
    if (fields.headPreview !== undefined) cur.headPreview = fields.headPreview
    if (cur.timer) clearTimeout(cur.timer)
    this.scheduleTimer(cur)
  }

  exitSource(sourceId: string): void {
    const cur = this.table.get(sourceId)
    if (!cur) return
    if (cur.timer) clearTimeout(cur.timer)
    cur.timer = null
    // emit 最后一帧 —— 含 elapsedMs 终值，不再受 silence timer 控。同步路径（process() 栈内）→ sync=true。
    this.emitOne(cur, true)
    this.table.delete(sourceId)
    // 注意：firstEnteredAt 保留以支持 sourceId 复用时的累计计时。
  }

  hasSource(sourceId: string): boolean {
    return this.table.has(sourceId)
  }

  /** 清掉所有 active source + 取消 timer（保留 firstEnteredAt 以支持 sourceId 复用累计计时）。
   *  resetForNewTurn 调用：上一 turn 异常退出（result 异常 / 缺 tool_result）时 active sources 会跨 turn 残留，
   *  下一 turn 的 timer 仍会按上一 turn 的 enteredAt 起算 elapsedMs，误把跨 turn 时间算成「生成中」副标题节奏。
   *  注：与 SDK SubactivityTracker.clearAll() 语义不同——SDK 同时清 firstEnteredAt（完全重置），本方法保留
   *  firstEnteredAt 以保持 sourceId 跨 turn 复用的累计计时；命名差异故意（partial reset vs full clear）。 */
  reset(): void {
    for (const src of this.table.values()) {
      if (src.timer) clearTimeout(src.timer)
    }
    this.table.clear()
    // firstEnteredAt 保留：sourceId 复用语义不受 reset 影响。
  }

  dispose(): void {
    for (const src of this.table.values()) {
      if (src.timer) clearTimeout(src.timer)
    }
    this.table.clear()
    this.firstEnteredAt.clear()
  }

  private scheduleTimer(src: ActiveSource): void {
    // tickMs=0：不起 timer（关闭心跳；仅 exitSource 主动 emit 终帧）。
    if (this.tickMs <= 0) return
    src.timer = setTimeout(() => {
      src.timer = null
      this.emitOne(src, false) // 异步 setTimeout 上下文 → sync=false
      if (this.table.has(src.sourceId)) {
        this.scheduleTimer(src)
      }
    }, this.tickMs)
  }

  private emitOne(src: ActiveSource, sync: boolean): void {
    const payload: SubactivityPayload = {
      source: src.source,
      sourceId: src.sourceId,
      elapsedMs: Date.now() - src.enteredAt,
      lastActivityAt: src.lastActivityAt,
      ...(src.parentSourceId !== undefined && { parentSourceId: src.parentSourceId }),
      ...(src.bytes !== undefined && { bytes: src.bytes }),
      ...(src.tokens !== undefined && { tokens: src.tokens }),
      ...(src.toolsRun !== undefined && { toolsRun: src.toolsRun }),
      ...(src.currentTool !== undefined && { currentTool: src.currentTool }),
      ...(src.headPreview !== undefined && { headPreview: src.headPreview }),
    }
    this.onEmit(payload, sync)
  }
}

// ============================================================================
// 内置 StreamAccumulator（移植自 packages/icode-sdk/src/streamAccumulator.ts）
// ============================================================================

interface BlockState {
  type: 'text' | 'thinking' | 'tool_use'
  toolId?: string
  toolName?: string
  textBuffer: string
  inputJsonBuffer: string
  publicMessageId?: string
  lastEmittedTextLen?: number
  assistantMatched?: boolean
  assistantFallbackText?: string
  toolInputLastEmittedAt?: number
  toolInputLastEmittedBytes?: number
}

interface StreamPartial {
  id: string
  type: 'text' | 'thinking' | 'tool_input'
  delta: string
  accumulated: string
  messageId: string
  blockIndex: number
}

interface StreamCompleted {
  id: string
  type: 'text' | 'thinking' | 'tool_input'
  finalContent: string
  messageId: string
  blockIndex: number
}

interface StreamResult {
  partials: StreamPartial[]
  completed: StreamCompleted[]
  toolInputStarted: Array<{ toolUseId: string; toolName: string }>
  toolInputProgress: Array<{ toolUseId: string; toolName: string; inputBytes: number }>
}

const TOOL_INPUT_PROGRESS_INTERVAL_MS = 1000
const TOOL_INPUT_PROGRESS_MIN_BYTES = 4096

/** 合帧阈值（review F9）：首帧后，pending 不足 max(下限, 总长/除数) 的 delta 只缓冲不 emit。
 *  16 字符 ≈ 4 token（打字机观感仍流畅）；总长/64 让长回复自适应放粗，emission 数收敛到
 *  O(64·log n) 级，切断「每 token 发全量 accumulated」的 O(n²) 增长。 */
const PARTIAL_FLUSH_MIN_CHARS = 16
const PARTIAL_FLUSH_GROWTH_DIVISOR = 64

function shouldFlushPartial(totalLen: number, lastEmittedLen: number): boolean {
  if (lastEmittedLen === 0) return true // 首帧立即发：首 token 延迟不变、单 delta fixture 字节不变
  const pending = totalLen - lastEmittedLen
  return pending >= Math.max(PARTIAL_FLUSH_MIN_CHARS, Math.floor(totalLen / PARTIAL_FLUSH_GROWTH_DIVISOR))
}

class StreamAccumulator {
  private currentMessageId = ''
  private streamActive = false
  private blocks: Map<number, BlockState> = new Map()
  private processedMessageIds: Set<string> = new Set()
  /** 流式已 emit 过的「messageId → 块类型」（text/thinking 在 delta 时标记）。assistant 终态
   *  去重必须是这个粒度：内核按块分次 yield，同一 API message.id 会产出多条单块 assistant
   *  消息（如 [thinking] 后 [text]），消息级去重会把第二条整条吞掉（2026-07-21 dev host 实测：
   *  B8 GLM thinking 场景 UI 只见思考无正文；daemon 生产路径无 stream_event，纯靠终态帧）。 */
  private streamedKinds: Map<string, Set<'text' | 'thinking'>> = new Map()
  private currentSkipped = false
  /** 跨 block 累积当前 message 的所有 text 内容（legacy 模式）。 */
  private currentMessageText = ''
  /** thinking 同理跨 block 累积。 */
  private currentMessageThinking = ''
  /** 合帧游标（review F9，机制说明见 shouldFlushPartial 常量块）：text/thinking 各自记录上次 emit 时的累积长度。 */
  private lastEmittedTextLen = 0
  private lastEmittedThinkingLen = 0
  private readonly perBlockTextIds: boolean
  private turnId = 'turn'
  private textBlockSeq = 0
  private completedStreamTextConfirmations: Array<{ upstreamMessageId: string; text: string }> = []
  private publicIdsByUpstreamMessageId = new Map<string, string[]>()

  constructor(perBlockTextIds = false) {
    this.perBlockTextIds = perBlockTextIds
  }

  allocatePublicTextMessageId(): string {
    return `${this.turnId}:a:${++this.textBlockSeq}`
  }

  recordPublicTextId(upstreamMessageId: string, publicMessageId: string): void {
    if (!upstreamMessageId || !publicMessageId) return
    const existing = this.publicIdsByUpstreamMessageId.get(upstreamMessageId)
    if (existing) {
      if (!existing.includes(publicMessageId)) existing.push(publicMessageId)
    } else {
      this.publicIdsByUpstreamMessageId.set(upstreamMessageId, [publicMessageId])
    }
  }

  consumePublicIdsForUpstream(upstreamMessageId: string): string[] {
    if (!upstreamMessageId) return []
    const ids = this.publicIdsByUpstreamMessageId.get(upstreamMessageId)
    if (!ids || ids.length === 0) return []
    this.publicIdsByUpstreamMessageId.delete(upstreamMessageId)
    return ids
  }

  matchOrConsumeAssistantText(upstreamMessageId: string, text: string): { duplicate: boolean } {
    if (!this.perBlockTextIds) {
      return { duplicate: false }
    }
    const idx = this.completedStreamTextConfirmations.findIndex(
      (entry) => entry.upstreamMessageId === upstreamMessageId && entry.text === text,
    )
    if (idx !== -1) {
      this.completedStreamTextConfirmations.splice(idx, 1)
      return { duplicate: true }
    }
    if (this.streamActive && !this.currentSkipped && upstreamMessageId === this.currentMessageId) {
      for (const block of this.blocks.values()) {
        if (block.type === 'text' && !block.assistantMatched && block.textBuffer === text) {
          block.assistantMatched = true
          block.assistantFallbackText = text
          return { duplicate: true }
        }
      }
      for (const block of this.blocks.values()) {
        if (block.type === 'text' && !block.assistantMatched && block.textBuffer.length === 0) {
          block.assistantMatched = true
          block.assistantFallbackText = text
          return { duplicate: true }
        }
      }
    }
    return { duplicate: false }
  }

  onStreamEvent(raw: Record<string, unknown>): StreamResult {
    const out: StreamResult = { partials: [], completed: [], toolInputStarted: [], toolInputProgress: [] }
    const event = raw.event as Record<string, unknown> | undefined
    if (!event) return out
    const eventType = event.type as string | undefined

    if (eventType === 'message_start') {
      // 注意：message 嵌在 event.message 里（不是 raw.message）。
      const msg = event.message as Record<string, unknown> | undefined
      const id = String(msg?.id ?? '')
      if (!this.perBlockTextIds && id && this.processedMessageIds.has(id)) {
        this.streamActive = true
        this.currentSkipped = true
        return out
      }
      this.streamActive = true
      this.currentMessageId = id
      this.currentSkipped = false
      this.blocks.clear()
      this.currentMessageText = ''
      this.currentMessageThinking = ''
      this.lastEmittedTextLen = 0
      this.lastEmittedThinkingLen = 0
      return out
    }

    if (this.currentSkipped) return out

    if (eventType === 'content_block_start') {
      const idx = Number(event.index ?? -1)
      const block = event.content_block as Record<string, unknown> | undefined
      const type = block?.type as string | undefined
      if (idx < 0 || !type) return out
      if (type === 'text') {
        const publicMessageId = this.perBlockTextIds ? this.allocatePublicTextMessageId() : undefined
        this.blocks.set(idx, {
          type: 'text',
          textBuffer: '',
          inputJsonBuffer: '',
          ...(publicMessageId
            ? { publicMessageId, lastEmittedTextLen: 0 }
            : {}),
        })
      } else if (type === 'thinking') {
        const publicMessageId = typeof raw.thinkingBlockId === 'string' ? raw.thinkingBlockId : undefined
        // 直连 SDK 仅投递显式开启后由内核编号的思考块。旧宿主继续使用原有事件。
        if (this.perBlockTextIds && !publicMessageId) return out
        const initial = this.perBlockTextIds && typeof block?.thinking === 'string' ? block.thinking : ''
        this.blocks.set(idx, {
          type: 'thinking',
          textBuffer: initial,
          inputJsonBuffer: '',
          publicMessageId,
          lastEmittedTextLen: initial.length,
        })
        if (publicMessageId && initial) {
          out.partials.push({
            id: publicMessageId,
            type: 'thinking',
            delta: initial,
            accumulated: initial,
            messageId: this.currentMessageId,
            blockIndex: idx,
          })
        }
      } else if (type === 'tool_use') {
        const toolId = String(block!.id ?? '')
        const toolName = String(block!.name ?? '')
        this.blocks.set(idx, {
          type: 'tool_use',
          toolId,
          toolName,
          textBuffer: '',
          inputJsonBuffer: '',
          ...(this.perBlockTextIds
            ? { toolInputLastEmittedAt: Date.now(), toolInputLastEmittedBytes: 0 }
            : {}),
        })
        if (this.perBlockTextIds && toolId && toolName) {
          out.toolInputStarted.push({ toolUseId: toolId, toolName })
        }
      }
      return out
    }

    if (eventType === 'content_block_delta') {
      const idx = Number(event.index ?? -1)
      const block = this.blocks.get(idx)
      if (!block) return out
      const delta = event.delta as Record<string, unknown> | undefined
      const dtype = delta?.type as string | undefined

      if (dtype === 'text_delta' && block.type === 'text' && typeof delta?.text === 'string') {
        block.textBuffer += delta.text
        if (this.perBlockTextIds) {
          const prevLen = block.lastEmittedTextLen ?? 0
          const pubId = block.publicMessageId ?? this.allocatePublicTextMessageId()
          block.publicMessageId = pubId
          if (shouldFlushPartial(block.textBuffer.length, prevLen)) {
            this.recordPublicTextId(this.currentMessageId, pubId)
            out.partials.push({
              id: this.partialId(idx, 'text'),
              type: 'text',
              delta: block.textBuffer.slice(prevLen),
              accumulated: block.textBuffer,
              messageId: pubId,
              blockIndex: idx,
            })
            block.lastEmittedTextLen = block.textBuffer.length
          }
          return out
        }
        this.currentMessageText += delta.text
        if (shouldFlushPartial(this.currentMessageText.length, this.lastEmittedTextLen)) {
          out.partials.push({
            id: this.partialId(idx, 'text'),
            type: 'text',
            // delta = 自上次 emit 后的合并段（首帧 = 全量，与逐 delta 时代字节一致）
            delta: this.currentMessageText.slice(this.lastEmittedTextLen),
            accumulated: this.currentMessageText,
            messageId: this.currentMessageId,
            blockIndex: idx,
          })
          this.lastEmittedTextLen = this.currentMessageText.length
        }
        // 去重标记按 delta 打（与是否合帧 emit 无关）：首帧恒 emit，语义等价
        if (this.currentMessageId) {
          this.processedMessageIds.add(this.currentMessageId)
          this.markStreamedKind(this.currentMessageId, 'text')
        }
      } else if (dtype === 'thinking_delta' && block.type === 'thinking' && typeof delta?.thinking === 'string') {
        block.textBuffer += delta.thinking
        // SDK 按思考块展示，后一个块的首个增量不能带上前一个块的缓存。
        if (this.perBlockTextIds && !delta.thinking) return out
        if (!this.perBlockTextIds) this.currentMessageThinking += delta.thinking
        const accumulated = this.perBlockTextIds ? block.textBuffer : this.currentMessageThinking
        const lastEmitted = this.perBlockTextIds ? (block.lastEmittedTextLen ?? 0) : this.lastEmittedThinkingLen
        if (shouldFlushPartial(accumulated.length, lastEmitted)) {
          out.partials.push({
            id: block.publicMessageId ?? this.partialId(idx, 'thinking'),
            type: 'thinking',
            delta: accumulated.slice(lastEmitted),
            accumulated,
            messageId: this.currentMessageId,
            blockIndex: idx,
          })
          if (this.perBlockTextIds) block.lastEmittedTextLen = accumulated.length
          else this.lastEmittedThinkingLen = accumulated.length
        }
        if (!this.perBlockTextIds && this.currentMessageId) {
          this.processedMessageIds.add(this.currentMessageId)
          this.markStreamedKind(this.currentMessageId, 'thinking')
        }
      } else if (dtype === 'input_json_delta' && block.type === 'tool_use' && typeof delta?.partial_json === 'string') {
        block.inputJsonBuffer += delta.partial_json
        if (this.perBlockTextIds && block.toolId && block.toolName) {
          const now = Date.now()
          const currentBytes = Buffer.byteLength(block.inputJsonBuffer, 'utf8')
          const lastAt = block.toolInputLastEmittedAt ?? 0
          const lastBytes = block.toolInputLastEmittedBytes ?? 0
          if (
            now - lastAt >= TOOL_INPUT_PROGRESS_INTERVAL_MS ||
            currentBytes - lastBytes >= TOOL_INPUT_PROGRESS_MIN_BYTES
          ) {
            block.toolInputLastEmittedAt = now
            block.toolInputLastEmittedBytes = currentBytes
            out.toolInputProgress.push({
              toolUseId: block.toolId,
              toolName: block.toolName,
              inputBytes: currentBytes,
            })
          }
        }
        out.partials.push({
          id: block.toolId || this.partialId(idx, 'tool_input'),
          type: 'tool_input',
          delta: delta.partial_json,
          accumulated: block.inputJsonBuffer,
          messageId: this.currentMessageId,
          blockIndex: idx,
        })
      }
      return out
    }

    if (eventType === 'content_block_stop') {
      const idx = Number(event.index ?? -1)
      const block = this.blocks.get(idx)
      if (!block) return out
      if (block.type === 'text') {
        if (this.perBlockTextIds) {
          const finalText = block.textBuffer.length > 0 ? block.textBuffer : (block.assistantFallbackText ?? '')
          const pubId = block.publicMessageId ?? this.allocatePublicTextMessageId()
          if (finalText.length > 0) {
            this.recordPublicTextId(this.currentMessageId, pubId)
            out.completed.push({
              id: this.partialId(idx, 'text'),
              type: 'text',
              finalContent: finalText,
              messageId: pubId,
              blockIndex: idx,
            })
            if (!block.assistantMatched) {
              this.completedStreamTextConfirmations.push({
                upstreamMessageId: this.currentMessageId,
                text: finalText,
              })
            }
          }
        } else {
          out.completed.push({
            id: this.partialId(idx, 'text'),
            type: 'text',
            finalContent: this.currentMessageText,
            messageId: this.currentMessageId,
            blockIndex: idx,
          })
        }
      } else if (block.type === 'thinking') {
        if (!this.perBlockTextIds || block.textBuffer) {
          out.completed.push({
            id: block.publicMessageId ?? this.partialId(idx, 'thinking'),
            type: 'thinking',
            finalContent: block.textBuffer,
            messageId: this.currentMessageId,
            blockIndex: idx,
          })
        }
      } else if (block.type === 'tool_use') {
        out.completed.push({
          id: block.toolId || this.partialId(idx, 'tool_input'),
          type: 'tool_input',
          finalContent: block.inputJsonBuffer,
          messageId: this.currentMessageId,
          blockIndex: idx,
        })
      }
      this.blocks.delete(idx)
      return out
    }

    if (eventType === 'message_stop') {
      this.streamActive = false
      this.currentMessageId = ''
      return out
    }

    return out
  }

  markMessageProcessed(messageId: string): void {
    if (!this.perBlockTextIds && messageId) this.processedMessageIds.add(messageId)
  }

  private markStreamedKind(messageId: string, kind: 'text' | 'thinking'): void {
    let kinds = this.streamedKinds.get(messageId)
    if (!kinds) {
      kinds = new Set()
      this.streamedKinds.set(messageId, kinds)
    }
    kinds.add(kind)
  }

  /** assistant 终态去重判据（块类型粒度）：该 messageId 的该类块是否已被流式 partial emit 过。 */
  hasStreamedKind(messageId: string, kind: 'text' | 'thinking'): boolean {
    return !!messageId && (this.streamedKinds.get(messageId)?.has(kind) ?? false)
  }

  reset(turnId?: string): void {
    this.currentMessageId = ''
    this.streamActive = false
    this.currentSkipped = false
    this.blocks.clear()
    this.processedMessageIds.clear()
    this.streamedKinds.clear()
    this.currentMessageText = ''
    this.currentMessageThinking = ''
    this.lastEmittedTextLen = 0
    this.lastEmittedThinkingLen = 0
    this.completedStreamTextConfirmations = []
    this.publicIdsByUpstreamMessageId.clear()
    this.textBlockSeq = 0
    if (turnId) {
      this.turnId = turnId
    }
  }

  private partialId(blockIndex: number, type: string): string {
    return `${this.currentMessageId}-${blockIndex}-${type}`
  }
}

// ============================================================================
// 会话状态兼容
// ============================================================================

/**
 * session_status 畸形帧（status 缺失 / 非字符串非 null）的哨兵值。
 * 宿主判定只认 'compacting'（进）与 null（出），本值两边都不命中 = 不改变任何状态。
 * 不能塌成 null：那是唯一的「压缩结束」信号，等于在压缩仍进行时谎报结束。
 */
const MALFORMED_STATUS = '__malformed__'

// ============================================================================
// AppServerNormalizer（移植自 packages/icode-sdk/src/messageNormalizer.ts 的 MessageNormalizer）
// ============================================================================

const THINKING_RECORD_DEBOUNCE_MS = 200

export class AppServerNormalizer {
  private streamAccumulator: StreamAccumulator
  private subagentFolder = new SubagentFolder()
  private subagentBuffer: SubagentTimelineUpdate[] = []
  private readonly includeHookEvents: boolean
  private readonly perBlockTextIds: boolean
  private turnSeq = 0
  private readonly tracker: InternalSubactivityTracker
  private readonly emitSubactivity: (ev: ServerEvent & { type: 'subactivity' }) => void
  /** 上次 thinking 心跳 recordActivity 时间戳，按 sourceId 节流。 */
  private thinkingLastRecordAt = new Map<string, number>()
  /** 出口事件校验模式（B2）：off=prod 默认零开销、绝不 throw；throw=测试/CI 拦漏字段；warn=stderr 遥测仍 emit。 */
  private readonly validateMode: ValidateMode
  /** 异步 subactivity tick emit 在 throw 模式下攒下的首个不合约错误。tick 回调在 setTimeout 上下文不能 inline
   *  throw（会成 unhandled rejection），故记下来在下一次 process() 同步边界抛出（Codex #2 fail-closed）。 */
  private pendingValidationError: string | null = null

  constructor(opts: AppServerNormalizerOptions) {
    this.includeHookEvents = opts.includeHookEvents ?? true
    this.perBlockTextIds = opts.perBlockTextIds ?? false
    this.streamAccumulator = new StreamAccumulator(this.perBlockTextIds)
    this.emitSubactivity = opts.emitSubactivity
    this.validateMode = opts.validateEvents ?? validateModeFromEnv()
    this.tracker = new InternalSubactivityTracker(opts.tickMs, (payload, sync) => {
      // tracker payload → typed v1 subactivity 事件（补 type）。
      const ev: ServerEvent & { type: 'subactivity' } = {
        type: 'subactivity',
        source: payload.source,
        sourceId: payload.sourceId,
        elapsedMs: payload.elapsedMs,
        lastActivityAt: payload.lastActivityAt,
        ...(payload.parentSourceId !== undefined && { parentSourceId: payload.parentSourceId }),
        ...(payload.bytes !== undefined && { bytes: payload.bytes }),
        ...(payload.tokens !== undefined && { tokens: payload.tokens }),
        ...(payload.toolsRun !== undefined && { toolsRun: payload.toolsRun }),
        ...(payload.currentTool !== undefined && { currentTool: payload.currentTool }),
        ...(payload.headPreview !== undefined && { headPreview: payload.headPreview }),
      }
      // subactivity 走 emitSubactivity 旁路（不经 process() 返回数组），故在此单独校验，否则 throw/warn 模式
      // 对这条 numeric 字段最多的事件是盲区（Codex #2）。canThrow=sync：exitSource 的同步 emit 在 process()
      // 栈内，throw 模式 inline fail-closed；异步 tick emit（sync=false）不能 inline throw（会成 unhandled
      // rejection），validateOut 内部改记 pendingValidationError，下一次 process() 同步边界抛出。
      // validateOut 返回 false（仅 throw 模式异步不合约）时**抑制本次 emit**：不合约事件绝不先吐给宿主再等
      // 下一帧才抛，那与 fail-closed 目标相反（Codex MR#328 #1）。
      if (this.validateOut(ev, sync)) {
        this.emitSubactivity(ev)
      }
    })
    this.subagentFolder.onUpdate((u) => this.subagentBuffer.push(u))
  }

  /**
   * 出口事件 fail-closed 自校验（B2）。返回值 = 本事件是否放行 emit（true=放行，false=抑制）。
   * off（prod 默认）零开销直接 true；warn 写 stderr 诊断仍放行（true）。
   * throw（测试/CI）不合约分两路：同步上下文（canThrow=true，process() 栈内）即 inline throw；异步上下文
   * （canThrow=false，subactivity tick 回调，不能 inline throw 否则成 unhandled rejection）改记
   * pendingValidationError 由下一次 process() 同步边界抛出，**并返回 false 抑制本次 emit**（Codex MR#328 #1：
   * 不合约事件不得先落宿主再等下一帧才抛；这才是 fail-closed）。
   */
  private validateOut(ev: ServerEvent, canThrow: boolean): boolean {
    if (this.validateMode === 'off') return true
    const err = validateServerEvent(ev)
    if (err === null) return true
    if (this.validateMode === 'throw') {
      if (canThrow) {
        throw new Error(`appServerNormalizer 产出不合约事件：${err}`)
      }
      // 异步上下文：留到下一次 process() 同步边界 fail-closed（首个错误为准，后续覆盖无意义）。诊断走 stderr
      // （stdout 是协议流，绝不能污染），并返回 false 抑制本次 emit —— 不合约事件不能先吐给宿主（Codex MR#328 #1）。
      this.pendingValidationError ??= err
      process.stderr.write(`[appServerNormalizer] invalid event (suppressed): ${err}\n`)
      return false
    }
    // warn 模式：写 stderr 诊断仍放行该事件（prod 遥测不打断会话）。
    process.stderr.write(`[appServerNormalizer] invalid event: ${err}\n`)
    return true
  }

  /**
   * 归一化一帧原始 SDKMessage → typed v1 ServerEvent[]，出口按 validateMode 自校验（B2 fail-closed）。
   * off（prod 默认）：直接返回，零开销、绝不 throw（保「绝不 throw」既有不变式）。
   * throw（测试/CI）：任一事件不符合约即 throw，把 normalizer 漏字段/错 type 钉在 CI。
   * warn（可选 prod 遥测）：写 stderr 诊断但仍 emit，不打断会话。
   */
  process(raw: Record<string, unknown>): ServerEvent[] {
    // throw 模式：先在同步边界抛出上一批异步 subactivity tick 攒下的不合约错误（Codex #2 fail-closed）。
    if (this.validateMode === 'throw' && this.pendingValidationError !== null) {
      const err = this.pendingValidationError
      this.pendingValidationError = null
      throw new Error(`appServerNormalizer 产出不合约事件（异步 subactivity tick）：${err}`)
    }
    const events = this.processRaw(raw)
    if (this.validateMode !== 'off') {
      for (const ev of events) this.validateOut(ev, true)
    }
    return events
  }

  private processRaw(raw: Record<string, unknown>): ServerEvent[] {
    const t = raw.type as string | undefined
    if (!t) return []

    if ((t === 'assistant' || t === 'user') && typeof raw.parent_tool_use_id === 'string') {
      this.subagentFolder.ingestMessage(
        raw as {
          type: string
          parent_tool_use_id: string
          message?: Record<string, unknown>
        },
      )
      return this.flushPending()
    }

    if (t === 'system' && raw.subtype === 'init') {
      return [normalizeSystemInit(raw), ...this.flushPending()]
    }

    if (t === 'system' && this.isHookSubtype(raw.subtype)) {
      const hookEvent = this.includeHookEvents ? [normalizeHookEvent(raw)] : []
      return [...hookEvent, ...this.flushPending()]
    }

    // 后台任务完成通知（CLI print.ts 在后台任务终态发 system/task_notification）。
    if (t === 'system' && raw.subtype === 'task_notification') {
      return [normalizeTaskNotification(raw), ...this.flushPending()]
    }

    // 上游 API 报错、SDK 在退避重试。
    if (t === 'system' && raw.subtype === 'api_retry') {
      return [normalizeApiRetry(raw), ...this.flushPending()]
    }

    // 错误通知 —— system/error_notice 由 CLI 内核在关键路径报错时 yield。
    if (t === 'system' && raw.subtype === 'error_notice') {
      return [normalizeErrorNotice(raw), ...this.flushPending()]
    }

    // LOOM PATCH (multimodal): ADE 能力快照（spec 2026-08-04 §5）。
    // multimodal 用宽松 string 透传（对齐 error_notice.code / session_status.status 的
    // forward-compat 惯例）：内核后续扩值时宿主的等值判定天然不命中，比在协议层拒收耐漂移。
    if (t === 'system' && raw.subtype === 'ade_capabilities') {
      return [normalizeAdeCapabilities(raw), ...this.flushPending()]
    }
    if (t === 'system' && raw.subtype === 'image_context') {
      if (typeof raw.sourceMessageId !== 'string' || typeof raw.status !== 'string' || typeof raw.text !== 'string') return this.flushPending()
      return [{ type: 'image_context', sourceMessageId: raw.sourceMessageId, status: raw.status, text: raw.text,
        ...(typeof raw.toolUseId === 'string' ? { toolUseId: raw.toolUseId } : {}),
        ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
      }, ...this.flushPending()]
    }

    // 会话级状态 —— system/status 由 setSDKStatus 回调 yield（compact 起止 + 权限模式变更）。
    // 此前无 case 被默认丢弃，后果是 daemon 宿主对「正在压缩」完全不可见：压缩期没有任何
    // 业务事件，宿主基于业务静默的 stall 提示会把一次健康的压缩报成疑似卡死并诱导用户中断，
    // DaemonSession 的硬 idle 看门狗还会到点自动杀掉它。
    // 只做形状归一不判语义：status=null 同时是权限模式变更帧的取值，只有宿主知道自己
    // 当前是否处在压缩态。
    if (t === 'system' && raw.subtype === 'status') {
      return [normalizeSessionStatus(raw), ...this.flushPending()]
    }

    if (t === 'system' && raw.subtype === 'compact_boundary' && this.perBlockTextIds) {
      return [normalizeCompactBoundary(raw), ...this.flushPending()]
    }

    if (t === 'message_discarded' && this.perBlockTextIds) {
      const upstreamId = typeof raw.upstream_message_id === 'string' ? raw.upstream_message_id : ''
      const messageIds = this.streamAccumulator.consumePublicIdsForUpstream(upstreamId)
      if (messageIds.length === 0) return this.flushPending()
      const reason = raw.reason === 'content_refusal' ? 'content_refusal' : 'stream_retry'
      return [{ type: 'message_discarded', messageIds, reason }, ...this.flushPending()]
    }

    if (t === 'sdk_thinking_discarded' && this.perBlockTextIds && Array.isArray(raw.blockIds)) {
      const blockIds = raw.blockIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      if (blockIds.length > 0) return [{ type: 'sdk_thinking_discarded', blockIds }, ...this.flushPending()]
    }

    // system/task_progress: subagent 心跳。喂 tracker（不产 ServerEvent，仅刷新 pending）。
    if (t === 'system' && raw.subtype === 'task_progress') {
      const toolUseId = typeof raw.tool_use_id === 'string' ? raw.tool_use_id : ''
      if (toolUseId) {
        const usage = (raw.usage as Record<string, unknown> | undefined) ?? {}
        const tokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : undefined
        const toolsRun = typeof usage.tool_uses === 'number' ? usage.tool_uses : undefined
        const lastToolName = typeof raw.last_tool_name === 'string' ? raw.last_tool_name : undefined
        this.tracker.recordActivity('subagent', toolUseId, {
          ...(tokens !== undefined && { tokens }),
          ...(toolsRun !== undefined && { toolsRun }),
          ...(lastToolName !== undefined && { currentTool: lastToolName }),
        })
      }
      return this.flushPending()
    }

    // mcp_status_update：v1 events union 无 mcp_status 成员（MCP 状态走 mcp/status RPC，非 turn 事件流）。
    // 不 emit（与「未识别帧不 emit」一致），仅刷新 pending。
    if (t === 'mcp_status_update') {
      return this.flushPending()
    }

    if (t === 'token_usage') {
      return [normalizeTokenUsage(raw), ...this.flushPending()]
    }

    if (t === 'api_usage') {
      return [normalizeApiUsage(raw), ...this.flushPending()]
    }

    // 内核 traceableHttp.installKernelTrace 发出的 SDK 消息。
    if (t === 'kernel_trace') {
      const traceId = typeof raw.trace_id === 'string' ? raw.trace_id : ''
      const method = typeof raw.method === 'string' ? raw.method : 'GET'
      const urlHost = typeof raw.url_host === 'string' ? raw.url_host : ''
      const urlPath = typeof raw.url_path === 'string' ? raw.url_path : ''
      const statusCode = typeof raw.status_code === 'number' ? raw.status_code : undefined
      const latencyMs = typeof raw.latency_ms === 'number' ? raw.latency_ms : 0
      const attempt = typeof raw.attempt === 'number' ? raw.attempt : 1
      const errorKind = typeof raw.error_kind === 'string' ? raw.error_kind : undefined
      const errorDetail = typeof raw.error_detail === 'string' ? raw.error_detail : undefined
      const startedAtMs = typeof raw.started_at_ms === 'number' ? raw.started_at_ms : Date.now()
      const allowedErr = new Set(['timeout', 'network', 'http-4xx', 'http-5xx', 'abort', 'unknown'])
      return [
        {
          type: 'kernel_trace',
          traceId,
          method,
          urlHost,
          urlPath,
          ...(statusCode !== undefined ? { statusCode } : {}),
          latencyMs,
          attempt,
          ...(errorKind && allowedErr.has(errorKind) ? { errorKind } : {}),
          ...(errorDetail !== undefined ? { errorDetail } : {}),
          startedAtMs,
        },
        ...this.flushPending(),
      ]
    }

    if (t === 'tool_progress') {
      const toolUseId = String(raw.tool_use_id ?? '')
      const chunk = String(raw.output ?? '')
      const toolName = typeof raw.tool_name === 'string' ? raw.tool_name : undefined
      const elapsedTimeSeconds =
        typeof raw.elapsed_time_seconds === 'number' ? raw.elapsed_time_seconds : undefined
      const totalBytes = typeof raw.total_bytes === 'number' ? raw.total_bytes : undefined
      const totalLines = typeof raw.total_lines === 'number' ? raw.total_lines : undefined
      const taskId = typeof raw.task_id === 'string' ? raw.task_id : undefined
      const truncated = typeof raw.truncated === 'boolean' ? raw.truncated : undefined
      const toolsRun = typeof raw.tools_run === 'number' ? raw.tools_run : undefined
      const tokens = typeof raw.tokens === 'number' ? raw.tokens : undefined
      const currentTool = typeof raw.current_tool === 'string' ? raw.current_tool : undefined

      const source = toolNameToSubactivitySource(toolName)
      if (source) {
        this.tracker.recordActivity(source, toolUseId, {
          ...(totalBytes !== undefined && { bytes: totalBytes }),
          ...(chunk && { headPreview: truncateStr(chunk, 80) }),
          ...(toolsRun !== undefined && { toolsRun }),
          ...(tokens !== undefined && { tokens }),
          ...(currentTool !== undefined && { currentTool }),
        })
      }

      const progressMsg: ServerEvent = {
        type: 'tool_progress',
        toolUseId,
        chunk,
        ...(toolName !== undefined && { toolName }),
        ...(elapsedTimeSeconds !== undefined && { elapsedTimeSeconds }),
        ...(totalBytes !== undefined && { totalBytes }),
        ...(totalLines !== undefined && { totalLines }),
        ...(taskId !== undefined && { taskId }),
        ...(truncated !== undefined && { truncated }),
        ...(toolsRun !== undefined && { toolsRun }),
        ...(tokens !== undefined && { tokens }),
        ...(currentTool !== undefined && { currentTool }),
      }
      return [progressMsg, ...this.flushPending()]
    }

    if (t === 'stream_event') {
      // subagent 内层流不入主 timeline（fail-safe 门）：主循环 stream_event 恒 parent_tool_use_id=null
      // （QueryEngine 硬编码），带 parent id 的帧只可能来自 subagent 内层泄漏——其内容已经由
      // progress 包装进 subagent timeline，这里再合成 partial 会把子 agent 正文混进主对话。
      if (typeof raw.parent_tool_use_id === 'string' && raw.parent_tool_use_id) {
        return this.flushPending()
      }
      return [...this.normalizeStreamEvent(raw), ...this.flushPending()]
    }

    if (t === 'assistant' && raw.message && typeof raw.message === 'object') {
      const message = raw.message as Record<string, unknown>
      const messageId = String(message.id ?? '')

      if (this.perBlockTextIds && raw.is_api_error_message === true) {
        return [normalizeApiErrorAssistant(raw, message), ...this.flushPendingTerminal()]
      }

      // tool_use_block → tracker.enterSource
      if (Array.isArray(message.content)) {
        for (const block of message.content as Array<Record<string, unknown>>) {
          if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
            const source = toolNameToSubactivitySource(block.name)
            if (source) {
              const parent =
                typeof raw.parent_tool_use_id === 'string' ? raw.parent_tool_use_id : undefined
              this.tracker.enterSource(source, block.id, parent)
            }
          }
        }
      }

      // 流式协议下 partial 累积已把 text/thinking 完整 emit；assistant 终态按「messageId+块类型」
      // 粒度去重（tool_use 走独立通道，必须保留）。⚠️ 不能用消息级判定：内核在每个
      // content_block_stop yield 单块 assistant 消息，同一 API message.id 会到达多条（如先
      // [thinking] 后 [text]）——消息级 skipText 会把第二条整条吞掉（2026-07-21 dev host 实测
      // B8 GLM thinking 场景 UI 只见思考无正文）。markMessageProcessed 仍要做：供 message_start
      // 重放去重（防终态后迟到的流事件重放同 id）。
      if (messageId) this.streamAccumulator.markMessageProcessed(messageId)
      return [
        ...normalizeAssistant(message, {
          skipBlock: kind =>
            kind === 'thinking'
              ? (this.perBlockTextIds || this.streamAccumulator.hasStreamedKind(messageId, kind))
              : (!this.perBlockTextIds && this.streamAccumulator.hasStreamedKind(messageId, kind)),
          resolveTextMessageId: this.perBlockTextIds
            ? (text) => {
                const { duplicate } = this.streamAccumulator.matchOrConsumeAssistantText(messageId, text)
                if (duplicate) return null
                const pubId = this.streamAccumulator.allocatePublicTextMessageId()
                this.streamAccumulator.recordPublicTextId(messageId, pubId)
                return pubId
              }
            : undefined,
        }),
        ...this.flushPending(),
      ]
    }

    if (t === 'user' && raw.message && typeof raw.message === 'object') {
      const userMsg = raw.message as Record<string, unknown>

      // tool_result → tracker.exitSource
      if (Array.isArray(userMsg.content)) {
        for (const block of userMsg.content as Array<Record<string, unknown>>) {
          if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
            this.tracker.exitSource(block.tool_use_id)
          }
        }
      }

      return [...normalizeUserToolResult(userMsg), ...this.flushPending()]
    }

    if (t === 'result') {
      const subtype = typeof raw.subtype === 'string' ? raw.subtype : 'success'
      const durationMs = typeof raw.duration_ms === 'number' ? raw.duration_ms : 0
      const isError = Boolean(raw.is_error)
      const numTurns = typeof raw.num_turns === 'number' ? raw.num_turns : undefined
      const forkCheckpoint =
        raw.forkCheckpoint && typeof raw.forkCheckpoint === 'object' && !Array.isArray(raw.forkCheckpoint)
          ? (raw.forkCheckpoint as Record<string, unknown>)
          : undefined
      const rawErrors = Array.isArray(raw.errors) ? raw.errors : undefined
      const firstError =
        rawErrors && typeof rawErrors[0] === 'string'
          ? rawErrors[0]
          : typeof raw.error === 'string'
            ? raw.error
            : undefined
      const msg: ServerEvent = {
        type: 'result',
        subtype,
        durationMs,
        isError,
        ...(numTurns !== undefined ? { numTurns } : {}),
        ...(forkCheckpoint !== undefined ? { forkCheckpoint } : {}),
        ...(firstError !== undefined ? { errorMessage: firstError } : {}),
      }
      return [msg, ...this.flushPendingTerminal()]
    }

    if (t === 'error') {
      // flushPendingTerminal()：error 若是 turn 终止帧，仅 flushPending() 只带得出已过 100ms debounce 的更新；
      // error 紧跟子 agent 帧到达时 pending 仍在 SubagentFolder 里，必须强制 flush 否则永久丢失或串到下一轮。
      return [
        { type: 'error', code: 'protocol', message: String(raw.message ?? 'unknown'), fatal: false },
        ...this.flushPendingTerminal(),
      ]
    }

    // 未识别帧：不 emit（与 SDK normalizer 一致）。
    return []
  }

  resetForNewTurn(turnId?: string): void {
    const resolvedTurnId = turnId ?? `turn-${++this.turnSeq}`
    this.streamAccumulator.reset(resolvedTurnId)
    this.thinkingLastRecordAt.clear()
    // tracker active sources 也要清：上一 turn 异常退出（result 异常 / 缺 tool_result）时 active sources
    // 会跨 turn 残留，下一 turn 的 silence timer 仍按上一 turn 的 enteredAt 算 elapsedMs，把跨 turn 时间
    // 误算成「生成中」副标题节奏。reset() 幂等（active 表为空时 no-op），无需 if guard。
    this.tracker.reset()
  }

  dispose(): void {
    this.subagentFolder.clear()
    this.streamAccumulator.reset()
    this.subagentBuffer = []
    this.thinkingLastRecordAt.clear()
    this.pendingValidationError = null
    this.tracker.dispose()
  }

  // ---------- 内部 ----------

  private drainSubagentUpdates(): SubagentTimelineUpdate[] {
    const out = this.subagentBuffer
    this.subagentBuffer = []
    return out
  }

  private flushPending(): ServerEvent[] {
    const out: ServerEvent[] = []
    for (const u of this.drainSubagentUpdates()) {
      out.push({ type: 'subagent_update', rootToolUseId: u.rootToolUseId, entries: u.entries,
        ...(u.omittedCount !== undefined ? { omittedCount: u.omittedCount } : {}),
      })
    }
    return out
  }

  /** turn 终止帧（result/error）的 flush：先把 SubagentFolder 里仍在 100ms debounce 内的 pending 强制同步
   *  flush（→ onUpdate → subagentBuffer），再 drain。普通帧靠 trailing flush 即可，但终止帧后本 turn 不再有
   *  process() 带出 buffered 更新，必须强制（Codex #1，不依赖测试 130ms 等待）。 */
  private flushPendingTerminal(): ServerEvent[] {
    this.subagentFolder.flushAll()
    return this.flushPending()
  }

  private isHookSubtype(subtype: unknown): boolean {
    if (typeof subtype !== 'string') return false
    return subtype.startsWith('hook_')
  }

  private normalizeStreamEvent(raw: Record<string, unknown>): ServerEvent[] {
    const result = this.streamAccumulator.onStreamEvent(raw)
    const out: ServerEvent[] = []
    for (const started of result.toolInputStarted) {
      out.push({
        type: 'tool_input_started',
        toolUseId: started.toolUseId,
        toolName: started.toolName,
      })
    }
    for (const progress of result.toolInputProgress) {
      out.push({
        type: 'tool_input_progress',
        toolUseId: progress.toolUseId,
        toolName: progress.toolName,
        inputBytes: progress.inputBytes,
      })
    }
    for (const p of result.partials) {
      if (p.type === 'text') {
        out.push({
          type: 'partial_assistant_text',
          messageId: p.messageId,
          blockIndex: p.blockIndex,
          delta: p.delta,
          accumulated: p.accumulated,
        })
      } else if (p.type === 'thinking') {
        if (this.perBlockTextIds) {
          out.push({ type: 'sdk_thinking_delta', blockId: p.id, delta: p.delta })
          continue
        }
        this.recordThinkingDelta(p.messageId, p.blockIndex, p.accumulated)
        out.push({
          type: 'partial_assistant_thinking',
          messageId: p.messageId,
          blockIndex: p.blockIndex,
          delta: p.delta,
          accumulated: p.accumulated,
        })
      }
    }
    for (const c of result.completed) {
      if (c.type === 'text') {
        out.push({ type: 'assistant_text', text: c.finalContent, messageId: c.messageId })
      } else if (c.type === 'thinking') {
        if (this.perBlockTextIds) {
          out.push({ type: 'sdk_thinking_completed', blockId: c.id, text: c.finalContent })
          continue
        }
        this.exitThinkingSource(`${c.messageId}-${c.blockIndex}`)
        out.push({
          type: 'assistant_thinking',
          text: c.finalContent,
          messageId: c.messageId,
          blockIndex: c.blockIndex,
        })
      }
    }
    // 兜底：streamAccumulator 对未进入 completed 的 thinking block 的 content_block_stop，
    // 通过检查原始 raw event 来触发 exitSource。
    const rawEvent = (raw.event as Record<string, unknown> | undefined) ?? {}
    if (rawEvent.type === 'content_block_stop' && typeof rawEvent.index === 'number') {
      const messageId = String(raw.message_id ?? '')
      if (messageId) this.exitThinkingSource(`${messageId}-${rawEvent.index}`)
    }
    return out
  }

  /** 200ms 节流：thinking_delta 高频时避免 tracker.recordActivity → setTimeout churn。 */
  private recordThinkingDelta(messageId: string, blockIndex: number, accumulated: string): void {
    const sourceId = `${messageId}-${blockIndex}`
    if (!this.tracker.hasSource(sourceId)) {
      this.tracker.enterSource('thinking', sourceId)
    }
    const now = Date.now()
    const last = this.thinkingLastRecordAt.get(sourceId) ?? 0
    if (now - last < THINKING_RECORD_DEBOUNCE_MS) return
    this.thinkingLastRecordAt.set(sourceId, now)
    // tokens 估算：累积字符 / 4（粗略上界）
    const tokens = Math.max(1, Math.ceil(accumulated.length / 4))
    // 首句最多取前 200 字符做扫描（避免 thinking 长度大时正则全表扫描 O(n²)）
    const headPreview = extractFirstSentence(accumulated.slice(0, 200), 80)
    this.tracker.recordActivity('thinking', sourceId, { tokens, headPreview })
  }

  private exitThinkingSource(sourceId: string): void {
    if (!this.tracker.hasSource(sourceId)) return
    this.tracker.exitSource(sourceId)
    this.thinkingLastRecordAt.delete(sourceId)
  }
}

// ============================================================================
// 辅助函数（移植自 messageNormalizer.ts，输出换 typed v1 形状）
// ============================================================================

function normalizeSystemInit(raw: Record<string, unknown>): ServerEvent {
  const sessionId = String(raw.session_id ?? '')
  const model = String(raw.model ?? '')
  const tools = Array.isArray(raw.tools) ? (raw.tools as string[]) : []
  // 隐藏级过滤（spec 2026-07-27）：GUI 宿主的斜杠菜单全由这份清单派生，把「宿主已有原生入口」
  // 与「纯终端概念」的内置命令摘掉，菜单只剩真能用的。选在 normalizer 出口而不是内核
  // buildSystemInitMessage —— 本文件按构造只在 app-server 路径运行，天然 daemon-only，
  // 不用 env 判定也不会碰到 legacy --print / SDK 的 system/init 形状。
  // 命令仍留在可执行池里（旧缓存/手打时落兜底提示），判定与 thread.reloadCommands 那条线共用。
  const slashCommands = Array.isArray(raw.slash_commands)
    ? (raw.slash_commands as Array<Record<string, unknown>>)
        .map(parseSlashCommand)
        .filter((c) => !isDaemonHiddenSlashCommand(c.name, c.source))
    : []
  return { type: 'system_init', sessionId, model, tools, slashCommands }
}

function parseSlashCommand(c: Record<string, unknown>): SlashCommand {
  return {
    name: String(c.name ?? ''),
    description: String(c.description ?? ''),
    source: typeof c.source === 'string' ? c.source : 'builtin',
    argumentHint: c.argumentHint != null ? String(c.argumentHint) : undefined,
    scope: c.scope === 'project' || c.scope === 'user' ? c.scope : undefined,
  }
}

function normalizeAssistant(
  message: Record<string, unknown>,
  opts: {
    skipBlock?: (kind: 'text' | 'thinking') => boolean
    resolveTextMessageId?: (text: string) => string | null
  } = {},
): ServerEvent[] {
  const messageId = String(message.id ?? '')
  const content = message.content
  if (!Array.isArray(content)) return []
  const out: ServerEvent[] = []
  let blockIdx = -1
  for (const block of content as Array<Record<string, unknown>>) {
    blockIdx++
    const bt = block.type as string | undefined
    if (bt === 'text' && !opts.skipBlock?.('text') && typeof block.text === 'string' && block.text.length > 0) {
      const publicId = opts.resolveTextMessageId ? opts.resolveTextMessageId(block.text) : messageId
      if (publicId !== null) {
        out.push({ type: 'assistant_text', text: block.text, messageId: publicId })
      }
    } else if (bt === 'thinking' && !opts.skipBlock?.('thinking') && typeof block.thinking === 'string') {
      out.push({ type: 'assistant_thinking', text: block.thinking, messageId, blockIndex: blockIdx })
    } else if (bt === 'tool_use') {
      out.push({
        type: 'tool_use',
        toolUseId: String(block.id ?? ''),
        name: String(block.name ?? ''),
        input: (block.input as Record<string, unknown>) ?? {},
        ...(typeof block.parent_tool_use_id === 'string' ? { parentToolUseId: block.parent_tool_use_id } : {}),
      })
    }
  }
  return out
}

function normalizeUserToolResult(message: Record<string, unknown>): ServerEvent[] {
  const content = message.content
  if (!Array.isArray(content)) return []
  const out: ServerEvent[] = []
  for (const block of content as Array<Record<string, unknown>>) {
    if (block.type === 'tool_result') {
      const c = block.content
      const result = typeof c === 'string' ? c : JSON.stringify(c)
      out.push({
        type: 'tool_result',
        toolUseId: String(block.tool_use_id ?? ''),
        result: result || '(no output)',
        isError: Boolean(block.is_error),
      })
    }
  }
  return out
}

function normalizeTaskNotification(raw: Record<string, unknown>): ServerEvent {
  return {
    type: 'task_notification',
    taskId: String(raw.task_id ?? ''),
    status: String(raw.status ?? 'completed'),
    ...(typeof raw.tool_use_id === 'string' ? { toolUseId: raw.tool_use_id } : {}),
    ...(typeof raw.output_file === 'string' && raw.output_file ? { outputFile: raw.output_file } : {}),
    ...(typeof raw.summary === 'string' && raw.summary ? { summary: raw.summary } : {}),
  }
}

function normalizeApiRetry(raw: Record<string, unknown>): ServerEvent {
  // 缺字段保留 undefined，不强转 0/"unknown"。error_status 例外：CLI 显式发 null 时保留 null 语义。
  const msg: ServerEvent & { type: 'api_retry' } = { type: 'api_retry' }
  if (typeof raw.attempt === 'number') msg.attempt = raw.attempt
  if (typeof raw.max_retries === 'number') msg.maxRetries = raw.max_retries
  if (typeof raw.retry_delay_ms === 'number') msg.retryDelayMs = raw.retry_delay_ms
  if (typeof raw.error_status === 'number') msg.errorStatus = raw.error_status
  else if (raw.error_status === null) msg.errorStatus = null
  if (typeof raw.error === 'string') msg.errorCategory = raw.error
  return msg
}

const DIAGNOSTIC_ID_PATTERN = /^[0-9a-f]{32}$/i

function normalizeErrorNotice(raw: Record<string, unknown>): ServerEvent {
  const msg: ServerEvent & { type: 'error_notice' } = {
    type: 'error_notice',
    code: typeof raw.error_code === 'string' ? raw.error_code : 'unknown',
    severity: typeof raw.severity === 'string' ? raw.severity : 'warning',
    message: typeof raw.message === 'string' ? raw.message : '',
  }
  if (typeof raw.suggested_action === 'string') msg.suggestedAction = raw.suggested_action
  if (typeof raw.message_id === 'string') msg.messageId = raw.message_id
  if (typeof raw.terminal === 'boolean') msg.terminal = raw.terminal
  if (typeof raw.retryable === 'boolean') msg.retryable = raw.retryable
  if (typeof raw.diagnostic_id === 'string' && DIAGNOSTIC_ID_PATTERN.test(raw.diagnostic_id)) {
    msg.diagnosticId = raw.diagnostic_id
  }
  return msg
}

function normalizeAdeCapabilities(raw: Record<string, unknown>): ServerEvent {
  return {
    type: 'ade_capabilities',
    // 缺失/非法回 unknown = legacy 语义（UI 放行附图），不猜「支持」也不猜「不支持」
    multimodal: typeof raw.multimodal === 'string' ? raw.multimodal : 'unknown',
  }
}

function normalizeCompactBoundary(raw: Record<string, unknown>): ServerEvent {
  const meta =
    raw.compact_metadata && typeof raw.compact_metadata === 'object' && !Array.isArray(raw.compact_metadata)
      ? (raw.compact_metadata as Record<string, unknown>)
      : {}
  const trigger = meta.trigger === 'manual' ? 'manual' : 'auto'
  const preTokens = typeof meta.pre_tokens === 'number' ? meta.pre_tokens : undefined
  const postTokens = typeof meta.post_tokens === 'number' ? meta.post_tokens : undefined
  const ptlTruncatedAttempts =
    typeof meta.ptl_truncated_attempts === 'number' ? meta.ptl_truncated_attempts : undefined
  const rawUsage =
    meta.compaction_usage && typeof meta.compaction_usage === 'object' && !Array.isArray(meta.compaction_usage)
      ? (meta.compaction_usage as Record<string, unknown>)
      : undefined
  const usage =
    rawUsage && typeof rawUsage.inputTokens === 'number' && typeof rawUsage.outputTokens === 'number'
      ? {
          inputTokens: rawUsage.inputTokens,
          outputTokens: rawUsage.outputTokens,
          ...(typeof rawUsage.cacheReadInputTokens === 'number'
            ? { cacheReadInputTokens: rawUsage.cacheReadInputTokens }
            : {}),
          ...(typeof rawUsage.cacheCreationInputTokens === 'number'
            ? { cacheCreationInputTokens: rawUsage.cacheCreationInputTokens }
            : {}),
        }
      : undefined
  return {
    type: 'compaction_status',
    phase: 'completed',
    trigger,
    ...(preTokens !== undefined ? { preTokens } : {}),
    ...(postTokens !== undefined ? { postTokens } : {}),
    ...(ptlTruncatedAttempts !== undefined ? { ptlTruncatedAttempts } : {}),
    ...(usage !== undefined ? { usage } : {}),
  }
}

function normalizeApiErrorAssistant(
  raw: Record<string, unknown>,
  message: Record<string, unknown>,
): ServerEvent {
  const content = Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : []
  const textParts = content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => String(b.text))
  const text = textParts.join('\n').trim()
  const details = typeof raw.error_details === 'string' && raw.error_details.trim() ? raw.error_details.trim() : ''
  const combined = [text, details].filter(Boolean).join(' ')
  const lower = combined.toLowerCase()
  const rawApiError =
    typeof raw.api_error === 'string'
      ? raw.api_error
      : typeof raw.error === 'string'
        ? raw.error
        : ''
  const stopReason = typeof message.stop_reason === 'string' ? message.stop_reason : ''

  let code = rawApiError || 'api_error'
  if (
    rawApiError === 'blocking_limit' ||
    rawApiError === 'context_limit_blocking' ||
    rawApiError === 'prompt_too_long' ||
    lower.includes('prompt is too long') ||
    lower.includes('blocking limit') ||
    lower.includes('conversation too long') ||
    lower.includes('context_length_exceeded') ||
    lower.includes('maximum context length') ||
    /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*413\b/.test(lower)
  ) {
    code = 'context_length_exceeded'
  } else if (
    stopReason === 'refusal' ||
    rawApiError === 'refusal' ||
    rawApiError === 'content_filter' ||
    lower.includes('content_filter') ||
    lower.includes('content safety') ||
    lower.includes('内容安全策略') ||
    lower.includes('unable to respond to this request')
  ) {
    code = 'content_filtered'
  } else if (
    rawApiError === 'max_output_tokens' ||
    lower.includes('max_output_tokens') ||
    lower.includes('output token maximum') ||
    lower.includes('reached its context window limit')
  ) {
    code = 'max_output_tokens_exceeded'
  } else if (
    rawApiError === 'stream_repetition' ||
    rawApiError === 'stream_repetition_loop' ||
    rawApiError === 'repetition_loop' ||
    lower.includes('stream_repetition') ||
    lower.includes('repetition loop')
  ) {
    code = 'stream_repetition_detected'
  } else if (
    rawApiError === 'authentication_failed' ||
    /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*401\b/.test(lower) ||
    lower.includes('authentication') ||
    lower.includes('invalid api key')
  ) {
    code = 'model_auth_error'
  } else if (
    rawApiError === 'rate_limit' ||
    /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*429\b/.test(lower) ||
    lower.includes('rate limit')
  ) {
    code = 'model_rate_limited'
  } else if (lower.includes('timeout') || lower.includes('timed out')) {
    code = 'model_timeout'
  } else if (
    lower.includes('message_stop') ||
    lower.includes('incomplete response') ||
    lower.includes('empty response') ||
    lower.includes('stream ended') ||
    lower.includes('econnreset') ||
    lower.includes('premature close')
  ) {
    code = 'stream_interrupted'
  }

  return {
    type: 'error',
    code,
    message: text || details || rawApiError || 'Model request failed',
    fatal: true,
  }
}

function normalizeSessionStatus(raw: Record<string, unknown>): ServerEvent {
  // status 只接受两种合法形状：字符串（原样透传，内核后续扩值时宿主的 === 'compacting'
  // 判定天然不命中）与显式 null（压缩结束）。
  // 其余（字段缺失 / 非字符串非 null）**不能**塌成 null —— null 是宿主唯一的「压缩结束」
  // 信号，把畸形帧归一成它等于在压缩仍在进行时谎报结束：stall 横幅弹回、短 watchdog 复位。
  // 归一成一个宿主两个分支都不命中的哨兵值，让畸形帧退化为「不改变任何状态」（fail-closed）。
  const status = raw.status
  const msg: ServerEvent & { type: 'session_status' } = {
    type: 'session_status',
    status: typeof status === 'string' || status === null ? status : MALFORMED_STATUS,
  }
  if (typeof raw.permissionMode === 'string') msg.permissionMode = raw.permissionMode
  return msg
}

function normalizeHookEvent(raw: Record<string, unknown>): ServerEvent {
  const subtype = String(raw.subtype ?? '')
  const status: HookEvent['status'] =
    subtype === 'hook_started'
      ? 'running'
      : subtype === 'hook_response'
        ? Number(raw.exit_code ?? 0) === 0
          ? 'success'
          : 'error'
        : 'running'
  const event: HookEvent = {
    hookId: String(raw.hook_id ?? ''),
    hookName: String(raw.hook_name ?? ''),
    hookEvent: String(raw.hook_event ?? raw.hook_name ?? ''),
    status,
    stdout: typeof raw.stdout === 'string' ? raw.stdout : undefined,
    stderr: typeof raw.stderr === 'string' ? raw.stderr : undefined,
    output: typeof raw.output === 'string' ? raw.output : undefined,
    exitCode: typeof raw.exit_code === 'number' ? raw.exit_code : undefined,
    timestamp: Date.now(),
  }
  return { type: 'hook_event', data: event }
}

/**
 * 内核原始 token_usage 帧（autoCompact.ts emit）形状：
 *   { type:"token_usage", sessionId, current, threshold, warning?, byRole?, costUsd?, cacheHitRate?, model? }
 * v1 schema 对齐 SDK Message `{type:"token_usage", data: TokenUsageData}`（嵌套 data），
 * 结构化提取已知字段 + 默认值（移植自 packages/icode-sdk/src/messageNormalizer.ts normalizeTokenUsage）。
 */
function normalizeTokenUsage(raw: Record<string, unknown>): ServerEvent {
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : ''
  const current = typeof raw.current === 'number' ? raw.current : 0
  const threshold = typeof raw.threshold === 'number' ? raw.threshold : 0
  const warning =
    raw.warning === 'approaching' || raw.warning === 'critical' ? raw.warning : undefined
  const byRole =
    raw.byRole && typeof raw.byRole === 'object'
      ? (raw.byRole as Record<string, unknown>)
      : undefined
  const costUsd = typeof raw.costUsd === 'number' ? raw.costUsd : undefined
  const cacheHitRate = typeof raw.cacheHitRate === 'number' ? raw.cacheHitRate : undefined
  const model = typeof raw.model === 'string' ? raw.model : undefined
  // pre_call/post_compact/turn_end 语义标记（timing 类消费方据此决定是否开启 ModelCall）；
  // 未知值按缺省处理（消费方视作 pre_call，即旧行为）
  const phase =
    raw.phase === 'pre_call' || raw.phase === 'post_compact' || raw.phase === 'turn_end'
      ? raw.phase
      : undefined
  return {
    type: 'token_usage',
    data: {
      sessionId,
      current,
      threshold,
      ...(warning !== undefined && { warning }),
      ...(byRole !== undefined && { byRole }),
      ...(costUsd !== undefined && { costUsd }),
      ...(cacheHitRate !== undefined && { cacheHitRate }),
      ...(model !== undefined && { model }),
      ...(phase !== undefined && { phase }),
    },
  }
}

function normalizeApiUsage(raw: Record<string, unknown>): ServerEvent {
  const usageRaw =
    raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)
      ? (raw.usage as Record<string, unknown>)
      : raw
  const inputTokens = readNumber(usageRaw, 'input_tokens', 'inputTokens') ?? 0
  const outputTokens = readNumber(usageRaw, 'output_tokens', 'outputTokens') ?? 0
  const cacheCreationInputTokens = readNumber(
    usageRaw,
    'cache_creation_input_tokens',
    'cacheCreationInputTokens',
  )
  const cacheReadInputTokens = readNumber(
    usageRaw,
    'cache_read_input_tokens',
    'cacheReadInputTokens',
  )
  return {
    type: 'api_usage',
    usage: {
      inputTokens,
      outputTokens,
      ...(cacheCreationInputTokens !== undefined && { cacheCreationInputTokens }),
      ...(cacheReadInputTokens !== undefined && { cacheReadInputTokens }),
    },
    ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
  }
}

function readNumber(
  raw: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
): number | undefined {
  const snake = raw[snakeKey]
  if (typeof snake === 'number') return snake
  const camel = raw[camelKey]
  return typeof camel === 'number' ? camel : undefined
}

// ---------- SubactivitySource helpers ----------

function toolNameToSubactivitySource(toolName?: string): SubactivitySource | null {
  if (!toolName) return null
  const lower = toolName.toLowerCase()
  if (lower === 'bash' || lower === 'powershell') return 'bash'
  if (toolName.startsWith('mcp__')) return 'mcp_tool'
  if (lower === 'agent' || lower === 'task') return 'subagent'
  return null
}

function truncateStr(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, max)
}

/**
 * 提取文本首句（到第一个句号/感叹号/问号/换行为止），超过 maxLen 截断并加省略号。
 * 用于 thinking source 的 headPreview 估算。
 */
function extractFirstSentence(text: string, maxLen: number): string {
  const trimmed = text.trim().replace(/\s+/g, ' ')
  const match = trimmed.match(/^[^.!?。！？\n]+[.!?。！？]/)
  const candidate = match?.[0] ?? trimmed
  return candidate.length > maxLen ? candidate.slice(0, maxLen) + '…' : candidate
}
