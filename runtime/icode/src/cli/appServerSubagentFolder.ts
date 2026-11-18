/** 内核不能依赖 SDK。此移植与 SDK subagentFolder 由同输入契约测试保持一致。 */

interface SourceTruncation {
  sourceTruncated?: boolean
  originalBytes?: number
}

export type SubagentTimelineEntry =
  | ({ kind: 'text'; text: string; timestamp: number } & SourceTruncation)
  | ({ kind: 'thinking'; text: string; timestamp: number } & SourceTruncation)
  | ({ kind: 'tool_use'; toolUseId: string; name: string; input: unknown; inputPreview?: string; timestamp: number } & SourceTruncation)
  | ({ kind: 'tool_result'; toolUseId: string; content: string; isError?: boolean; timestamp: number } & SourceTruncation)

export interface SubagentTimelineUpdate {
  rootToolUseId: string
  entries: SubagentTimelineEntry[]
  omittedCount?: number
}

const SUBAGENT_TOOL_NAMES = new Set(['Task', 'Agent'])
const FLUSH_DELAY_MS = 100
const ENTRY_SOURCE_MAX_BYTES = 50 * 1024
const ROOT_PENDING_MAX_ENTRIES = 256
const ROOT_PENDING_MAX_BYTES = 256 * 1024
const ALL_PENDING_MAX_BYTES = 2 * 1024 * 1024
const ALL_PENDING_MAX_ROOTS = 128

interface CLIMessage {
  type: string
  parent_tool_use_id?: string
  message?: Record<string, unknown>
}

interface PendingTimeline {
  entries: SubagentTimelineEntry[]
  bytes: number
  omittedCount: number
}

type UpdateHandler = (update: SubagentTimelineUpdate) => void

function clipUtf8(value: string): { value: string; originalBytes?: number } {
  const originalBytes = Buffer.byteLength(value, 'utf8')
  if (originalBytes <= ENTRY_SOURCE_MAX_BYTES) return { value }
  let bytes = 0
  let end = 0
  for (const character of value) {
    const width = Buffer.byteLength(character, 'utf8')
    if (bytes + width > ENTRY_SOURCE_MAX_BYTES) break
    bytes += width
    end += character.length
  }
  return { value: Buffer.from(value.slice(0, end), 'utf8').toString('utf8'), originalBytes }
}

function truncation(originalBytes: number | undefined, block: Record<string, unknown>): { sourceTruncated?: true; originalBytes?: number } {
  if (originalBytes === undefined && block.sourceTruncated !== true) return {}
  const priorBytes = typeof block.originalBytes === 'number' && Number.isSafeInteger(block.originalBytes) && block.originalBytes >= 0
    ? block.originalBytes : undefined
  const sourceBytes = originalBytes === undefined ? priorBytes
    : priorBytes === undefined ? originalBytes : Math.max(originalBytes, priorBytes)
  return { sourceTruncated: true, ...(sourceBytes === undefined ? {} : { originalBytes: sourceBytes }) }
}

function stringifyContent(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) ?? '' } catch { return '[unserializable content]' }
}

export class SubagentFolder {
  private timelinesPending = new Map<string, PendingTimeline>()
  private pendingBytes = 0
  private flushTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private toolUseIdToRoot = new Map<string, string>()
  private handlers: UpdateHandler[] = []

  ingestMessage(msg: CLIMessage): void {
    const parentId = msg.parent_tool_use_id
    if (!parentId) return
    const rootId = this.resolveRoot(parentId)
    const content = msg.message?.content
    if (!Array.isArray(content)) return
    const now = Date.now()
    for (const value of content) {
      if (!value || typeof value !== 'object') continue
      const block = value as Record<string, unknown>
      let entry: SubagentTimelineEntry | undefined
      if (msg.type === 'assistant') {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          const clipped = clipUtf8(block.text)
          entry = { kind: 'text', text: clipped.value, timestamp: now, ...truncation(clipped.originalBytes, block) }
        } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
          const clipped = clipUtf8(block.thinking)
          entry = { kind: 'thinking', text: clipped.value, timestamp: now, ...truncation(clipped.originalBytes, block) }
        } else if (block.type === 'tool_use') {
          const toolUseId = String(block.id ?? '')
          const name = String(block.name ?? '')
          if (SUBAGENT_TOOL_NAMES.has(name) && toolUseId) this.toolUseIdToRoot.set(toolUseId, rootId)
          const serializedInput = block.sourceTruncated === true && typeof block.inputPreview === 'string'
            ? block.inputPreview : stringifyContent(block.input)
          const clipped = clipUtf8(serializedInput)
          const source = truncation(clipped.originalBytes, block)
          entry = {
            kind: 'tool_use', toolUseId, name,
            input: source.sourceTruncated ? clipped.value : block.input,
            ...(source.sourceTruncated ? { inputPreview: clipped.value } : {}),
            timestamp: now, ...source,
          }
        }
      } else if (msg.type === 'user' && block.type === 'tool_result') {
        const clipped = clipUtf8(stringifyContent(block.content))
        entry = {
          kind: 'tool_result', toolUseId: String(block.tool_use_id ?? ''),
          content: clipped.value, isError: Boolean(block.is_error), timestamp: now,
          ...truncation(clipped.originalBytes, block),
        }
      }
      if (entry) this.append(rootId, entry)
    }
  }

  resolveRoot(toolUseId: string): string {
    return this.toolUseIdToRoot.get(toolUseId) ?? toolUseId
  }

  onUpdate(handler: UpdateHandler): void { this.handlers.push(handler) }

  flush(rootToolUseId: string): void {
    const timer = this.flushTimers.get(rootToolUseId)
    if (timer) {
      clearTimeout(timer)
      this.flushTimers.delete(rootToolUseId)
    }
    const pending = this.timelinesPending.get(rootToolUseId)
    if (!pending) return
    this.timelinesPending.delete(rootToolUseId)
    this.pendingBytes -= pending.bytes
    if (pending.entries.length === 0 && pending.omittedCount === 0) return
    const update: SubagentTimelineUpdate = {
      rootToolUseId, entries: pending.entries,
      ...(pending.omittedCount > 0 ? { omittedCount: pending.omittedCount } : {}),
    }
    for (const handler of this.handlers) {
      try { handler(update) } catch { /* one listener cannot block another */ }
    }
  }

  flushAll(): void {
    for (const rootId of [...this.timelinesPending.keys()]) this.flush(rootId)
  }

  clear(): void {
    for (const timer of this.flushTimers.values()) clearTimeout(timer)
    this.flushTimers.clear()
    this.timelinesPending.clear()
    this.pendingBytes = 0
    this.toolUseIdToRoot.clear()
  }

  private append(rootId: string, entry: SubagentTimelineEntry): void {
    if (!this.timelinesPending.has(rootId) && this.timelinesPending.size >= ALL_PENDING_MAX_ROOTS) {
      const oldestRoot = this.timelinesPending.keys().next().value
      if (oldestRoot !== undefined) this.flush(oldestRoot)
    }
    const pending = this.timelinesPending.get(rootId) ?? { entries: [], bytes: 0, omittedCount: 0 }
    if (!this.timelinesPending.has(rootId)) this.timelinesPending.set(rootId, pending)
    const bytes = Buffer.byteLength(JSON.stringify(entry), 'utf8')
    pending.entries.push(entry)
    pending.bytes += bytes
    this.pendingBytes += bytes
    while (pending.entries.length > ROOT_PENDING_MAX_ENTRIES || pending.bytes > ROOT_PENDING_MAX_BYTES) this.omitFirst(pending)
    while (this.pendingBytes > ALL_PENDING_MAX_BYTES) {
      const oldest = [...this.timelinesPending.values()].find(value => value.entries.length > 0)
      if (!oldest) break
      this.omitFirst(oldest)
    }
    this.scheduleFlush(rootId)
  }

  private omitFirst(pending: PendingTimeline): void {
    const entry = pending.entries.shift()
    if (!entry) return
    const bytes = Buffer.byteLength(JSON.stringify(entry), 'utf8')
    pending.bytes -= bytes
    this.pendingBytes -= bytes
    pending.omittedCount++
  }

  private scheduleFlush(rootToolUseId: string): void {
    if (this.flushTimers.has(rootToolUseId)) return
    const timer = setTimeout(() => this.flush(rootToolUseId), FLUSH_DELAY_MS)
    this.flushTimers.set(rootToolUseId, timer)
  }
}
