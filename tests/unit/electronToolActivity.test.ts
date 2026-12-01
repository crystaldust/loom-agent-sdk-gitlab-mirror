import { describe, expect, it } from 'vitest'
import { ToolActivityTracker } from '../../examples/electron/tool-activity.js'
import type { AgentEvent, ToolExecutionOutcome } from '../../src/index.js'

const base = { sessionId: 'session', sessionInstanceId: 'instance', runId: 'run', sequence: 1, timestamp: 10 }
const started = {
  ...base, type: 'tool.started', toolUseId: 'bash-call', toolName: 'Bash', input: { command: 'colcon build' },
} satisfies AgentEvent

function progress(outputDelta: string, timestamp = 20): AgentEvent {
  return { ...base, type: 'tool.progress', toolUseId: 'bash-call', toolName: 'Bash', outputDelta, timestamp }
}

function completed(execution: ToolExecutionOutcome, isError = true, outputPreview = ''): AgentEvent {
  return { ...base, type: 'tool.completed', toolUseId: 'bash-call', toolName: 'Bash', execution, isError, outputPreview, timestamp: 100 }
}

describe('Electron Bash tool activity', () => {
  it('retains one bounded preview and uses only output to refresh the silence clock', () => {
    const tracker = new ToolActivityTracker('fixture-key')
    const [activity] = tracker.observe(started)!
    const first = tracker.observe(progress('same\nfixture-key\n'))?.[0]
    expect(first).toMatchObject({ id: activity.id, outputPreview: 'same\n[已隐藏]\n', lastOutputAt: 20 })
    expect(tracker.observe(progress('', 30))).toBeUndefined()
    const second = tracker.observe(progress('same\n', 40))?.[0]
    expect(second).toMatchObject({ outputPreview: 'same\n[已隐藏]\nsame\n', lastOutputAt: 40 })
    const end = tracker.observe(completed({ exitCode: null, timedOut: true }))?.[0]
    expect(end).toMatchObject({ outputPreview: second?.outputPreview, lastOutputAt: 40, status: 'timed_out', durationMs: 90 })
    expect(tracker.observe(progress('late', 150))).toBeUndefined()

    tracker.observe(started)
    const bounded = tracker.observe(progress('a'.repeat(1200) + 'tail'))?.[0]?.outputPreview
    expect(bounded).toHaveLength(1000)
    expect(bounded?.endsWith('tail')).toBe(true)
  })

  it('uses the approval response as execution start after a wait', () => {
    const tracker = new ToolActivityTracker('')
    tracker.observe(started)
    const approval = tracker.observe({
      ...base, type: 'interaction.requested', interaction: {
        interactionId: 'allow-bash', kind: 'approval', toolName: 'Bash', runId: 'run', toolUseId: 'bash-call', input: {},
      },
    })?.[0]
    expect(approval?.status).toBe('waiting_approval')
    const resumed = tracker.observe({ ...base, type: 'interaction.resolved', interactionId: 'allow-bash', resolution: 'responded', timestamp: 90 })?.[0]
    expect(resumed).toMatchObject({ status: 'running', startedAt: 90 })
    expect(tracker.observe(completed({ exitCode: 0 }, false, 'quick output'))?.[0]).toMatchObject({
      status: 'succeeded', durationMs: 10, outputPreview: 'quick output',
    })
  })

  it('distinguishes command cancellation and ordinary failure using structured outcomes', () => {
    const tracker = new ToolActivityTracker('')
    tracker.observe(started)
    expect(tracker.observe(completed({ exitCode: null, cancelled: true }))?.[0]?.status).toBe('cancelled')
    tracker.observe(started)
    expect(tracker.observe(completed({ exitCode: 2 }))?.[0]?.status).toBe('failed')
  })

  it('keeps terminal-only output and diagnostics with each actually emitted stdout line appearing once', () => {
    const tracker = new ToolActivityTracker('')
    tracker.observe(started)
    tracker.observe(progress('again\nagain\n'))
    const terminal = tracker.observe(completed(
      { exitCode: 7 }, true, 'Exit code 7\nagain\nagain\nfinal diagnostic',
    ))?.[0]
    expect(terminal).toMatchObject({ status: 'failed', outputPreview: 'Exit code 7\nagain\nagain\nfinal diagnostic' })

    tracker.observe(started)
    tracker.observe(progress('same\nsame\n'))
    expect(tracker.observe(completed({ exitCode: 0 }, false, 'same\nsame'))?.[0]?.outputPreview).toBe('same\nsame\n')
  })

  it('retains bounded live tail and terminal diagnostics when the final preview contains only the stdout head', () => {
    const tracker = new ToolActivityTracker('')
    tracker.observe(started)
    const head = 'command start\n'
    const live = head + 'x'.repeat(1100) + 'command tail\n'
    tracker.observe(progress(live))
    const terminal = tracker.observe(completed({ exitCode: 7 }, true, ('Exit code 7\n' + live).slice(0, 1000)))?.[0]
    expect(terminal?.outputPreview).toHaveLength(1000)
    expect(terminal?.outputPreview).toMatch(/^Exit code 7\n.*command tail\n$/s)
    expect(terminal?.outputPreview).not.toContain(head)
  })

  it('shows each submit_result rejection reason with credential redaction', () => {
    const tracker = new ToolActivityTracker('fixture-key')
    const result = { ...base, type: 'tool.completed' as const, toolUseId: 'submit-call', toolName: 'submit_result' }
    expect(tracker.observe({ ...result, isError: true, outputPreview: '技能证据缺失 fixture-key' })?.[0])
      .toMatchObject({ status: 'failed', outputPreview: '技能证据缺失 [已隐藏]' })
    expect(tracker.observe({ ...result, isError: false, outputPreview: '不在卡片展示正式提交的内容' })?.[0]?.outputPreview)
      .toBeUndefined()
  })
})
