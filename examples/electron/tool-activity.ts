import type { AgentEvent, SessionStartupProgress } from '@loom/agent-sdk'
import { appendFile } from 'node:fs/promises'

const TOOL_OUTPUT_PREVIEW_LENGTH = 1000

export interface ToolActivity {
  id: string
  toolName: string
  summary?: string
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  outputPreview?: string
  lastOutputAt?: number
  status: 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled' | 'interrupted'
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

function activityId(runId: string, toolUseId: string): string {
  return `tool-${JSON.stringify([runId, toolUseId])}`
}

function mergeBashOutput(live: string, streamedHead: string, terminal: string): string {
  const visible = live.trimEnd()
  const final = terminal.trimEnd()
  if (!visible) return terminal.slice(0, TOOL_OUTPUT_PREVIEW_LENGTH)
  if (!final || visible.includes(final)) return live
  if (final.includes(visible)) return terminal.slice(0, TOOL_OUTPUT_PREVIEW_LENGTH)

  // The SDK keeps the beginning of the terminal result. An error can prefix
  // diagnostics to stdout, while the live card already shows a later tail.
  const stdoutHead = streamedHead.trimStart()
  const marker = stdoutHead.slice(0, Math.min(32, final.length))
  const start = marker ? final.indexOf(marker) : -1
  if (start >= 0 && stdoutHead.startsWith(final.slice(start))) {
    const diagnostic = terminal.slice(0, start)
    return diagnostic + live.slice(diagnostic.length - TOOL_OUTPUT_PREVIEW_LENGTH)
  }

  const detail = terminal.slice(0, TOOL_OUTPUT_PREVIEW_LENGTH / 2)
  const separator = live.endsWith('\n') ? '' : '\n'
  return live.slice(detail.length + separator.length - TOOL_OUTPUT_PREVIEW_LENGTH) + separator + detail
}

export class ToolActivityTracker {
  private readonly active = new Map<string, {
    runId: string
    toolUseId: string
    activity: ToolActivity
    approvalId?: string
    streamedHead?: string
  }>()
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
        const id = activityId(runId, toolUseId)
        const activity: ToolActivity = {
          id, toolName, summary: toolSummary(event.input, toolName, this.apiKey), startedAt: timestamp, status: 'running',
        }
        this.active.set(id, { runId, toolUseId, activity })
        this.append?.({ ...base, type: 'tool.started', toolUseId, toolName, startedAt: timestamp })
        return [activity]
      }
      case 'tool.progress': {
        const entry = this.active.get(activityId(runId, event.toolUseId))
        if (!entry || !event.outputDelta) return
        const chunk = this.redact(event.outputDelta)
        if (entry.activity.toolName === 'Bash' && (entry.streamedHead?.length ?? 0) < TOOL_OUTPUT_PREVIEW_LENGTH) {
          entry.streamedHead = ((entry.streamedHead ?? '') + chunk).slice(0, TOOL_OUTPUT_PREVIEW_LENGTH)
        }
        entry.activity = {
          ...entry.activity,
          outputPreview: ((entry.activity.outputPreview ?? '') + chunk).slice(-TOOL_OUTPUT_PREVIEW_LENGTH),
          lastOutputAt: timestamp,
        }
        return [entry.activity]
      }
      case 'interaction.requested': {
        const { interaction } = event
        if (interaction.kind !== 'approval' || interaction.toolName !== 'Bash') return
        const entry = this.active.get(activityId(runId, interaction.toolUseId))
        if (!entry) return
        entry.approvalId = interaction.interactionId
        entry.activity = { ...entry.activity, status: 'waiting_approval' }
        return [entry.activity]
      }
      case 'interaction.resolved': {
        if (event.resolution !== 'responded') return
        for (const entry of this.active.values()) {
          if (entry.runId !== runId || entry.approvalId !== event.interactionId) continue
          delete entry.approvalId
          entry.activity = { ...entry.activity, status: 'running', startedAt: timestamp }
          return [entry.activity]
        }
        return
      }
      case 'tool.completed': {
        const { toolUseId, isError, execution } = event
        const id = activityId(runId, toolUseId)
        const entry = this.active.get(id)
        const previous = entry?.activity
        this.active.delete(id)
        const toolName = previous?.toolName ?? event.toolName
        const startedAt = previous?.startedAt
        const durationMs = startedAt === undefined ? undefined : Math.max(0, timestamp - startedAt)
        const status = execution?.timedOut ? 'timed_out' : execution?.cancelled ? 'cancelled' : isError ? 'failed' : 'succeeded'
        const outputPreview = toolName === 'Bash'
          ? mergeBashOutput(previous?.outputPreview ?? '', entry?.streamedHead ?? '', this.redact(event.outputPreview))
          : toolName === 'submit_result' && isError
            ? this.redact(event.outputPreview).slice(0, TOOL_OUTPUT_PREVIEW_LENGTH)
            : previous?.outputPreview
        this.append?.({ ...base, type: 'tool.completed', toolUseId, toolName, startedAt, finishedAt: timestamp, durationMs, status })
        return [{ ...previous, id, toolName, finishedAt: timestamp, durationMs, outputPreview, status }]
      }
      case 'run.completed': {
        const interrupted: ToolActivity[] = []
        for (const [id, entry] of this.active) {
          if (entry.runId !== runId) continue
          const { toolUseId, activity } = entry
          const durationMs = activity.startedAt === undefined ? undefined : Math.max(0, timestamp - activity.startedAt)
          interrupted.push({
            ...activity, finishedAt: timestamp, durationMs,
            status: event.result.status === 'cancelled' ? 'cancelled' : 'interrupted',
          })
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

  private redact(output: string): string {
    return this.apiKey ? output.replaceAll(this.apiKey, '[已隐藏]') : output
  }
}
