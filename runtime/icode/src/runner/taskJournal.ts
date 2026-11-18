import {
  existsSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { RunnerV1, AppServerV1 } from '@loom/host-protocol'

const DEFAULT_MAX_TASK_LOG_BYTES = 10 * 1024 * 1024 // 10 MiB per task
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

export interface PersistedTaskState extends RunnerV1.RunnerTaskSnapshot {
  archived?: boolean
}

export interface IdempotentResponseRecord {
  requestId: string
  method: string
  result: unknown
  createdAt: number
}

export class TaskJournal {
  private readonly tasksDir: string

  constructor(
    readonly accountDir: string,
    private readonly opts: {
      maxTaskLogBytes?: number
      retentionMs?: number
    } = {},
  ) {
    this.tasksDir = join(accountDir, 'tasks')
    mkdirSync(this.tasksDir, { recursive: true, mode: 0o700 })
  }

  taskDir(taskId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(taskId)) {
      throw new Error(`Invalid taskId: ${taskId}`)
    }
    return join(this.tasksDir, taskId)
  }

  private statePath(taskId: string): string {
    return join(this.taskDir(taskId), 'state.json')
  }

  private eventsPath(taskId: string): string {
    return join(this.taskDir(taskId), 'events.ndjson')
  }

  private responsesPath(taskId: string): string {
    return join(this.taskDir(taskId), 'responses.json')
  }

  private globalResponsesPath(): string {
    return join(this.accountDir, 'responses.json')
  }

  saveState(state: PersistedTaskState): void {
    const dir = this.taskDir(state.taskId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = this.statePath(state.taskId)
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, file)
  }

  loadState(taskId: string): PersistedTaskState | null {
    const file = this.statePath(taskId)
    if (!existsSync(file)) return null
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as PersistedTaskState
      // An event can reach disk before state.json when the runner exits between the writes.
      for (const envelope of this.readEventsAfter(taskId, raw.lastSeq)) {
        if (envelope.threadId === raw.threadId) {
          raw.lastSeq = Math.max(raw.lastSeq, envelope.seq)
        }
      }
      return raw
    } catch {
      return null
    }
  }

  listStates(includeArchived = false): PersistedTaskState[] {
    if (!existsSync(this.tasksDir)) return []
    const out: PersistedTaskState[] = []
    for (const entry of readdirSync(this.tasksDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const st = this.loadState(entry.name)
      if (!st) continue
      if (!includeArchived && st.archived) continue
      out.push(st)
    }
    out.sort((a, b) => b.createdAt - a.createdAt)
    return out
  }

  /**
   * 追加一条事件到 tasks/{taskId}/events.ndjson，返回分配的递增 seq 与信封。
   * 对同一 toolUseId、chunk 为空的 tool_progress 心跳仅保留最新一条，
   * 增量输出逐条保留原始 seq，超出日志预算时标记 logTruncated。
   */
  appendEvent(
    state: PersistedTaskState,
    event: AppServerV1.ServerEvent,
  ): RunnerV1.RunnerEventEnvelope {
    const dir = this.taskDir(state.taskId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const seq = state.lastSeq + 1
    state.lastSeq = seq
    state.updatedAt = Date.now()

    const envelope: RunnerV1.RunnerEventEnvelope = {
      taskId: state.taskId,
      threadId: state.threadId,
      seq,
      timestamp: state.updatedAt,
      event,
    }

    const file = this.eventsPath(state.taskId)
    const maxBytes = this.opts.maxTaskLogBytes ?? DEFAULT_MAX_TASK_LOG_BYTES

    if (event.type === 'tool_progress' && event.chunk === '' && existsSync(file)) {
      if (this.appendCoalescedToolProgress(file, envelope, event.toolUseId)) state.progressCompacted = true
    } else {
      this.appendEnvelope(file, envelope)
    }
    this.enforceQuotaIfNeeded(file, maxBytes, state)

    this.saveState(state)
    return envelope
  }

  private appendEnvelope(file: string, envelope: RunnerV1.RunnerEventEnvelope): void {
    const fd = openSync(file, 'a+', 0o600)
    try {
      const size = fstatSync(fd).size
      const lastByte = Buffer.alloc(1)
      if (size > 0) readSync(fd, lastByte, 0, 1, size - 1)
      // Keep a torn tail on its own line; a complete tail without LF remains replayable.
      const separator = size > 0 && lastByte[0] !== 0x0a ? '\n' : ''
      appendFileSync(fd, separator + JSON.stringify(envelope) + '\n')
    } finally {
      closeSync(fd)
    }
  }

  private appendCoalescedToolProgress(
    file: string,
    envelope: RunnerV1.RunnerEventEnvelope,
    toolUseId: string,
  ): boolean {
    try {
      const content = readFileSync(file, 'utf8')
      const lines = content.split('\n').filter((l) => l.trim().length > 0)
      const kept: string[] = []
      let removed = false
      for (const line of lines) {
        try {
          const parsed = RunnerV1.RunnerEventEnvelopeSchema.safeParse(JSON.parse(line))
          if (
            parsed.success &&
            parsed.data.taskId === envelope.taskId &&
            parsed.data.threadId === envelope.threadId &&
            parsed.data.event.type === 'tool_progress' &&
            parsed.data.event.toolUseId === toolUseId &&
            parsed.data.event.chunk === ''
          ) {
            removed = true
            continue
          }
        } catch {
          // Keep unparseable lines as-is
        }
        kept.push(line)
      }
      kept.push(JSON.stringify(envelope))
      const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, kept.join('\n') + '\n', { mode: 0o600 })
      renameSync(tmp, file)
      return removed
    } catch {
      this.appendEnvelope(file, envelope)
      return false
    }
  }

  private enforceQuotaIfNeeded(
    file: string,
    maxBytes: number,
    state: PersistedTaskState,
  ): void {
    try {
      const st = statSync(file)
      if (st.size <= maxBytes) return
      const content = readFileSync(file, 'utf8')
      const lines = content.split('\n').filter((l) => l.trim().length > 0)
      if (lines.length <= 2) return
      // Keep the newest half of lines so terminal events are preserved
      const kept = lines.slice(Math.floor(lines.length / 2))
      const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, kept.join('\n') + '\n', { mode: 0o600 })
      renameSync(tmp, file)
      state.logTruncated = true
    } catch {
      // Ignore quota check error
    }
  }

  readEventsAfter(taskId: string, afterSeq: number): RunnerV1.RunnerEventEnvelope[] {
    const file = this.eventsPath(taskId)
    if (!existsSync(file)) return []
    const content = readFileSync(file, 'utf8')
    const out: RunnerV1.RunnerEventEnvelope[] = []
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = RunnerV1.RunnerEventEnvelopeSchema.safeParse(JSON.parse(trimmed))
        if (parsed.success && parsed.data.taskId === taskId && parsed.data.seq > afterSeq) {
          out.push({ ...parsed.data, replayed: true })
        }
      } catch {
        // Ignore corrupted line
      }
    }
    out.sort((a, b) => a.seq - b.seq)
    return out
  }

  getIdempotentResponse(method: string, requestId: string, taskId?: string): unknown | undefined {
    const file = taskId ? this.responsesPath(taskId) : this.globalResponsesPath()
    if (!existsSync(file)) return undefined
    try {
      const map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, IdempotentResponseRecord>
      const rec = map[`${method}:${requestId}`]
      return rec?.result
    } catch {
      return undefined
    }
  }

  saveIdempotentResponse(method: string, requestId: string, result: unknown, taskId?: string): void {
    const file = taskId ? this.responsesPath(taskId) : this.globalResponsesPath()
    if (taskId) {
      mkdirSync(this.taskDir(taskId), { recursive: true, mode: 0o700 })
    }
    let map: Record<string, IdempotentResponseRecord> = {}
    if (existsSync(file)) {
      try {
        map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, IdempotentResponseRecord>
      } catch {
        map = {}
      }
    }
    map[`${method}:${requestId}`] = {
      requestId,
      method,
      result,
      createdAt: Date.now(),
    }
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, file)
  }

  deleteTask(taskId: string): void {
    const dir = this.taskDir(taskId)
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  pruneExpiredTasks(now = Date.now()): string[] {
    const retentionMs = this.opts.retentionMs ?? DEFAULT_RETENTION_MS
    const terminalStates = new Set<RunnerV1.RunnerTaskState>(['completed', 'failed', 'stopped'])
    const removed: string[] = []
    for (const st of this.listStates(true)) {
      if (terminalStates.has(st.state) && now - st.updatedAt > retentionMs) {
        this.deleteTask(st.taskId)
        removed.push(st.taskId)
      }
    }
    return removed
  }
}
