import type { AgentEvent, SessionStartupProgress } from '@loom/agent-sdk'
import { appendFile } from 'node:fs/promises'

export interface ToolActivity {
  id: string
  toolName: string
  summary?: string
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  status: 'running' | 'succeeded' | 'failed' | 'interrupted'
}

interface TimingRecord {
  type: 'run.started' | 'run.first_text' | 'run.completed' | 'tool.started' | 'tool.completed' | 'tool.interrupted'
  sessionId: string
  sessionInstanceId: string
  runId: string
  timestamp: number
  toolUseId?: string
  toolName?: string
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  status?: string
}

interface StartupTimingRecord extends SessionStartupProgress {
  type: 'session.startup'
  requestId: string
  timestamp: number
}

export function createTimingLog(path: string) {
  let pending = Promise.resolve()
  let reportedError = false
  return {
    append(record: TimingRecord | StartupTimingRecord) {
      const line = JSON.stringify(record) + '\n'
      pending = pending.then(() => appendFile(path, line, { mode: 0o600 })).catch((error: NodeJS.ErrnoException) => {
        if (!reportedError) console.warn('ELECTRON_TIMING_LOG_FAILED:', error.code ?? 'write failed')
        reportedError = true
      })
    },
    flush: () => pending,
  }
}

function toolSummary(input: Record<string, unknown>, toolName: string, apiKey: string): string | undefined {
  const read = (key: string) => {
    const value = input[key]
    if (typeof value !== 'string') return undefined
    const safe = apiKey ? value.replaceAll(apiKey, '[已隐藏]') : value
    return safe.replace(/\s+/g, ' ').trim().slice(0, 240) || undefined
  }
  if (toolName === 'Bash') {
    // Prefer the tool's description. Shell arguments and inline scripts may contain credentials.
    const description = read('description')
    if (description) return description
    const executable = /^([\w./-]+)(?=\s|$)/.exec(read('command') ?? '')?.[1].split('/').at(-1)
    return executable ? `运行 ${executable}` : '执行 Shell 命令'
  }
  if (toolName === 'AskUserQuestion' && Array.isArray(input.questions)) return `向用户提问（${input.questions.length} 项）`
  if (toolName === 'submit_result') return `提交成果${Array.isArray(input.files) ? `（${input.files.length} 个文件）` : ''}`
  return [read('description'), read('file_path') ?? read('path'), read('pattern') ?? read('skill')].filter(Boolean).join(' · ') || undefined
}

export class ToolActivityTracker {
  private readonly active = new Map<string, { toolUseId: string; activity: ToolActivity }>()
  private runStartedAt?: number
  private firstTextSeen = false

  constructor(private readonly apiKey: string, private readonly append?: (record: TimingRecord) => void) {}

  observe(event: AgentEvent): ToolActivity[] | undefined {
    const { runId, sessionId, sessionInstanceId, timestamp } = event
    if (!runId) return
    const base = { runId, sessionId, sessionInstanceId, timestamp }

    switch (event.type) {
      case 'run.state':
        if (event.status === 'started') {
          this.runStartedAt = timestamp
          this.firstTextSeen = false
          this.append?.({ ...base, type: 'run.started' })
        }
        return
      case 'message.delta':
      case 'message.completed':
        if (!this.firstTextSeen && (event.type === 'message.delta' ? event.delta : event.text)) {
          this.firstTextSeen = true
          this.append?.({ ...base, type: 'run.first_text' })
        }
        return
      case 'tool.started': {
        const { toolUseId, toolName } = event
        const id = `tool-${JSON.stringify([runId, toolUseId])}`
        const activity: ToolActivity = {
          id, toolName, summary: toolSummary(event.input, toolName, this.apiKey), startedAt: timestamp, status: 'running',
        }
        this.active.set(id, { toolUseId, activity })
        this.append?.({ ...base, type: 'tool.started', toolUseId, toolName, startedAt: timestamp })
        return [activity]
      }
      case 'tool.progress': {
        const entry = this.active.get(`tool-${JSON.stringify([runId, event.toolUseId])}`)
        return entry ? [entry.activity] : undefined
      }
      case 'tool.completed': {
        const { toolUseId, isError } = event
        const id = `tool-${JSON.stringify([runId, toolUseId])}`
        const previous = this.active.get(id)?.activity
        this.active.delete(id)
        const toolName = previous?.toolName ?? event.toolName
        const startedAt = previous?.startedAt
        const durationMs = startedAt === undefined ? undefined : Math.max(0, timestamp - startedAt)
        const status = isError ? 'failed' : 'succeeded'
        this.append?.({ ...base, type: 'tool.completed', toolUseId, toolName, startedAt, finishedAt: timestamp, durationMs, status })
        return [{ ...previous, id, toolName, finishedAt: timestamp, durationMs, status }]
      }
      case 'run.completed': {
        const interrupted: ToolActivity[] = []
        for (const [id, { toolUseId, activity }] of this.active) {
          interrupted.push({ ...activity, status: 'interrupted' })
          this.append?.({ ...base, type: 'tool.interrupted', toolUseId, toolName: activity.toolName, startedAt: activity.startedAt, status: event.result.status })
          this.active.delete(id)
        }
        const startedAt = this.runStartedAt
        this.append?.({
          ...base, type: 'run.completed', startedAt, finishedAt: timestamp, status: event.result.status,
          durationMs: startedAt === undefined ? undefined : Math.max(0, timestamp - startedAt),
        })
        this.runStartedAt = undefined
        return interrupted.length ? interrupted : undefined
      }
    }
  }
}
