import {
  ACTIVITY_SOURCE_MAX_BYTES,
  COLLECTOR_MAX_STREAMS,
  COLLECTOR_MAX_TOOL_CALLS,
  COLLECTOR_RETAINED_MAX_BYTES,
  SOURCE_ID_MAX_CHARS,
  activityRecord,
  boundedActivityInput,
  clipActivityText,
  readActivityText,
  readToolResultText,
  sourceTruncation,
  type SourceTruncation,
} from './activityPayloadBudget.js'

/** 子会话活动事件：纯数据，由工具层转成 agent_progress 帧。 */
export type SubsessionActivity =
  | ({ kind: 'thinking'; text: string } & SourceTruncation)
  | ({ kind: 'text'; text: string; isOmissionNotice?: true } & SourceTruncation)
  | ({ kind: 'tool_use'; id: string; name: string; input: unknown; inputPreview?: string } & SourceTruncation)
  | ({ kind: 'tool_result'; id: string; content: string; isError: boolean } & SourceTruncation)

export type AdeTurnResult = {
  content: string
  stopReason?: string
  truncated: boolean
}

export interface AdeTurnCollector {
  handleSessionUpdate(update: unknown): void
  handlePromptResult(result: unknown): void
  waitForTerminal(): Promise<AdeTurnResult>
  cancel(error: Error): void
}

export type AdeTurnCollectorSnapshot = AdeTurnResult & {
  settlement: 'pending' | 'resolved' | 'rejected'
  updateFrames: number
  unknownUpdates: number
  foreignFrames: number
  retainedBytes: number
  trackedStreams: number
  trackedTools: number
  omittedActivities: number
}

const TRUNCATION_NOTE = '\n[ade_subsession result truncated by client budget]'
const ACTIVITY_TRUNCATION_NOTE = '[ade_subsession activity truncated by client budget]'

type RetainedStream = {
  value: string
  bytes: number
  originalBytes: number
  flushedChars: number
  truncationReported: boolean
}

class AdeTurnCollectorImpl implements AdeTurnCollector {
  private readonly messageText = new Map<string, RetainedStream>()
  private readonly thoughtText = new Map<string, RetainedStream>()
  private readonly seenToolCalls = new Map<string, { name: string; resulted: boolean }>()
  private retainedBytes = 0
  private omittedActivities = 0
  private omittedMessages = false
  private readonly terminal: Promise<AdeTurnResult>
  private resolveTerminal!: (result: AdeTurnResult) => void
  private rejectTerminal!: (error: Error) => void
  private openStreamKey: string | null = null
  private settlement: AdeTurnCollectorSnapshot['settlement'] = 'pending'
  private content = ''
  private truncated = false
  private stopReason: string | undefined
  private updateFrames = 0
  private unknownUpdates = 0
  private foreignFrames = 0

  constructor(
    private readonly options: {
      sessionId: string
      budgetChars: number
      onActivity?: (activity: SubsessionActivity) => void
      onProgressFrame?: () => void
    },
  ) {
    this.terminal = new Promise<AdeTurnResult>((resolve, reject) => {
      this.resolveTerminal = resolve
      this.rejectTerminal = reject
    })
    void this.terminal.catch(() => {})
  }

  handleSessionUpdate(params: unknown): void {
    if (this.settlement !== 'pending') return
    if (!params || typeof params !== 'object') {
      this.foreignFrames++
      return
    }
    const frame = activityRecord(params)
    if (!frame) return
    if (frame.sessionId !== this.options.sessionId) {
      this.foreignFrames++
      return
    }

    this.updateFrames++
    this.emitProgressFrame()
    const update = activityRecord(frame.update)
    if (!update) return

    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        this.retainStream('m', update.messageId, update.content, false)
        break
      }
      case 'agent_message': {
        this.retainStream('m', update.messageId, update.content, true)
        break
      }
      case 'agent_thought_chunk': {
        this.retainStream('t', update.messageId, update.content, false)
        break
      }
      case 'agent_thought': {
        this.retainStream('t', update.messageId, update.content, true)
        break
      }
      case 'tool_call':
      case 'tool_call_update':
        this.trackToolCall(update)
        break
      case 'tool_call_content_chunk':
      case 'user_message_chunk':
        break
      case 'plan':
      case 'plan_update':
        this.trackPlan(update)
        break
      case 'state_update':
        if (update.state === 'idle') {
          this.emitOmissionNotice()
          this.flushOpenStream()
          this.stopReason = typeof update.stopReason === 'string' ? update.stopReason : undefined
          this.resolveOnce()
        }
        break
      default:
        this.unknownUpdates++
    }
  }

  handlePromptResult(result: unknown): void {
    if (this.settlement !== 'pending') return
    if (!result || typeof result !== 'object') return
    const stopReason = (result as Record<string, unknown>).stopReason
    if (typeof stopReason !== 'string') return
    this.emitOmissionNotice()
    this.flushOpenStream()
    this.stopReason = stopReason
    this.resolveOnce()
  }

  waitForTerminal(): Promise<AdeTurnResult> {
    return this.terminal
  }

  cancel(error: Error): void {
    if (this.settlement !== 'pending') return
    this.emitOmissionNotice()
    this.flushOpenStream()
    this.settlement = 'rejected'
    this.rejectTerminal(error)
  }

  snapshot(): AdeTurnCollectorSnapshot {
    return {
      content: this.content,
      stopReason: this.stopReason,
      truncated: this.truncated,
      settlement: this.settlement,
      updateFrames: this.updateFrames,
      unknownUpdates: this.unknownUpdates,
      foreignFrames: this.foreignFrames,
      retainedBytes: this.retainedBytes,
      trackedStreams: this.messageText.size + this.thoughtText.size,
      trackedTools: this.seenToolCalls.size,
      omittedActivities: this.omittedActivities,
    }
  }

  private resolveOnce(): void {
    if (this.settlement !== 'pending') return
    this.settlement = 'resolved'
    this.resolveTerminal({ content: this.content, stopReason: this.stopReason, truncated: this.truncated })
  }

  private emitProgressFrame(): void {
    try {
      this.options.onProgressFrame?.()
    } catch {
      /* 进度回调异常不坏主流程 */
    }
  }

  private emitActivity(activity: SubsessionActivity): void {
    try {
      this.options.onActivity?.(activity)
    } catch {
      /* 活动回调异常不坏主流程 */
    }
  }

  private retainStream(tag: 'm' | 't', value: unknown, content: unknown, replace: boolean): void {
    const id = messageId(value)
    const streams = tag === 'm' ? this.messageText : this.thoughtText
    let retained = id ? streams.get(id) : undefined
    if (!id) {
      this.omitActivity(tag === 'm')
      return
    }
    if (!retained) {
      while (this.messageText.size + this.thoughtText.size >= COLLECTOR_MAX_STREAMS
        || (tag === 't' && this.thoughtText.size >= COLLECTOR_MAX_STREAMS / 2)) {
        if (!this.evictStream(this.thoughtText, 't') && (tag === 't' || !this.evictStream(this.messageText, 'm'))) {
          this.omitActivity(tag === 'm')
          return
        }
      }
    }
    if (!retained) {
      retained = { value: '', bytes: 0, originalBytes: 0, flushedChars: 0, truncationReported: false }
      streams.set(id, retained)
    }
    const next = readActivityText(content)
    const prefix = replace ? next.value
      : retained.originalBytes > retained.bytes ? retained.value : retained.value + next.value
    const wanted = clipActivityText(prefix).bytes
    const roomForStream = () => {
      const room = COLLECTOR_RETAINED_MAX_BYTES - this.retainedBytes + retained.bytes
      const thoughtRoom = COLLECTOR_RETAINED_MAX_BYTES / 2
        - [...this.thoughtText.values()].reduce((bytes, stream) => bytes + stream.bytes, 0) + retained.bytes
      return Math.max(0, Math.min(ACTIVITY_SOURCE_MAX_BYTES, room, tag === 't' ? thoughtRoom : room))
    }
    while (roomForStream() < wanted) {
      if (!this.evictStream(this.thoughtText, 't', tag === 't' ? id : undefined)
        && (tag === 't' || !this.evictStream(this.messageText, 'm', id))) break
    }
    const room = roomForStream()
    const clipped = clipActivityText(prefix, room)
    this.retainedBytes += clipped.bytes - retained.bytes
    retained.value = clipped.value
    retained.bytes = clipped.bytes
    retained.originalBytes = replace ? next.originalBytes : retained.originalBytes + next.originalBytes
    retained.flushedChars = Math.min(retained.flushedChars, retained.value.length)
    if (tag === 'm') this.rebuildContent()
    this.trackStream(`${tag}:${id}`)
  }

  private rebuildContent(): void {
    const pieces: string[] = []
    let remaining = this.options.budgetChars
    let contentTruncated = this.omittedMessages
    // 正常输入仍按时间拼接；预算不足时给最近的正文留空间，避免只返回早期铺垫。
    for (const retained of [...this.messageText.values()].reverse()) {
      const text = retained.value
      contentTruncated ||= retained.originalBytes > retained.bytes
      if (text.length > remaining) {
        const end = remaining > 0 && /[\uD800-\uDBFF]/.test(text.charAt(remaining - 1)) ? remaining - 1 : remaining
        pieces.unshift(text.slice(0, Math.max(0, end)))
        contentTruncated = true
        break
      }
      pieces.unshift(text)
      remaining -= text.length
    }
    this.truncated = contentTruncated || this.omittedActivities > 0
    this.content = pieces.join('') + (contentTruncated ? TRUNCATION_NOTE : '')
  }

  private omitActivity(message = false): void {
    this.omittedActivities++
    this.omittedMessages ||= message
    this.truncated = true
  }

  private evictStream(streams: Map<string, RetainedStream>, tag: 'm' | 't', except?: string): boolean {
    const id = [...streams.keys()].find(key => key !== except)
    if (id === undefined) return false
    if (this.openStreamKey === `${tag}:${id}`) this.flushOpenStream()
    const stream = streams.get(id)
    if (stream) this.retainedBytes -= stream.bytes
    streams.delete(id)
    this.omitActivity(tag === 'm')
    return true
  }

  private emitOmissionNotice(): void {
    if (this.omittedActivities > 0) this.emitActivity({ kind: 'text', text: `[已省略 ${this.omittedActivities} 项子会话来源记录]`, isOmissionNotice: true })
  }

  private flushOpenStream(): void {
    if (!this.openStreamKey) return
    const key = this.openStreamKey
    const tag = key.slice(0, 1)
    const id = key.slice(2)
    const retained = tag === 't' ? this.thoughtText.get(id) : this.messageText.get(id)
    if (!retained) {
      this.openStreamKey = null
      return
    }
    const incremental = retained.value.slice(retained.flushedChars)
    const truncated = retained.originalBytes > retained.bytes
    if (incremental || (truncated && !retained.truncationReported)) {
      this.emitActivity({
        kind: tag === 't' ? 'thinking' : 'text',
        text: incremental || ACTIVITY_TRUNCATION_NOTE,
        ...sourceTruncation(retained.originalBytes, retained.bytes),
      })
    }
    retained.flushedChars = retained.value.length
    retained.truncationReported ||= truncated
    this.openStreamKey = null
  }

  private trackStream(key: string): void {
    if (this.openStreamKey === key) return
    this.flushOpenStream()
    this.openStreamKey = key
  }

  private trackToolCall(update: Record<string, unknown>): void {
    const id = messageId(update.toolCallId, '')
    if (!id) {
      this.omitActivity()
      return
    }
    this.flushOpenStream()
    let seen = this.seenToolCalls.get(id)
    if (!seen) {
      if (this.seenToolCalls.size >= COLLECTOR_MAX_TOOL_CALLS) {
        this.omitActivity()
        return
      }
      const meta = activityRecord(update._meta)
      const legacyMeta = activityRecord(meta?.['aicoda.tech'])
      const name = clipActivityText(
        [meta?.toolName, legacyMeta?.toolName, update.kind, update.title].find((value): value is string => typeof value === 'string' && value.length > 0) ?? 'tool',
        SOURCE_ID_MAX_CHARS,
      ).value
      seen = { name, resulted: false }
      this.seenToolCalls.set(id, seen)
      this.emitActivity({ kind: 'tool_use', id, name, ...boundedActivityInput(update.rawInput ?? {}) })
    }
    if ((update.status === 'completed' || update.status === 'failed') && !seen.resulted) {
      seen.resulted = true
      const result = readToolResultText(update)
      this.emitActivity({
        kind: 'tool_result',
        id,
        content: result.value,
        isError: update.status === 'failed',
        ...sourceTruncation(result.originalBytes, result.bytes),
      })
    }
  }

  private trackPlan(update: Record<string, unknown>): void {
    const entries = Array.isArray(update.entries) ? update.entries : []
    let summary = ''
    for (const entry of entries) {
      const record = activityRecord(entry)
      if (typeof record?.content !== 'string' || !record.content) continue
      summary += `${summary ? ' / ' : ''}${record.content.slice(0, 200 - summary.length)}`
      if (summary.length >= 200) break
    }
    summary = summary.slice(0, 200)
    if (!summary) return
    this.flushOpenStream()
    this.emitActivity({ kind: 'text', text: `[plan] ${summary}` })
  }
}

function messageId(value: unknown, fallback = '_'): string {
  if (typeof value !== 'string' || value.length === 0) return fallback
  return value.length <= SOURCE_ID_MAX_CHARS ? value : ''
}

export function createAdeTurnCollector(options: {
  sessionId: string
  budgetChars: number
  onActivity?: (activity: SubsessionActivity) => void
  onProgressFrame?: () => void
}): AdeTurnCollector {
  return new AdeTurnCollectorImpl(options)
}

/** 一次性客户端在错误路径仍需返回部分正文，并保留原有帧统计。 */
export function snapshotAdeTurnCollector(collector: AdeTurnCollector): AdeTurnCollectorSnapshot {
  if (!(collector instanceof AdeTurnCollectorImpl)) throw new Error('Unsupported AdeTurnCollector implementation')
  return collector.snapshot()
}
