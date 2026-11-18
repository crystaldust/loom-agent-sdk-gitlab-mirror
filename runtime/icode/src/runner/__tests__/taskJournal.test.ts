import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TaskJournal, type PersistedTaskState } from '../taskJournal.js'

describe('TaskJournal sequence recovery', () => {
  let root: string
  let journal: TaskJournal
  let state: PersistedTaskState

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'loom-runner-journal-'))
    journal = new TaskJournal(root)
    state = {
      taskId: 'task-1',
      threadId: 'thread-1',
      state: 'idle',
      permissionMode: 'default',
      offlineApprovalPolicy: 'waitForApproval',
      worktreePath: '/tmp/worktree',
      lastSeq: 0,
      pendingPermissions: [],
      createdAt: 1,
      updatedAt: 1,
    }
    journal.saveState(state)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('recovers an event persisted before the corresponding state update', () => {
    const statePath = join(journal.taskDir(state.taskId), 'state.json')
    const stateBeforeEvent = readFileSync(statePath)
    journal.appendEvent(state, { type: 'assistant_text', messageId: 'm1', text: 'before crash' })
    // Leave the same durable artifacts as an exit after the event append but before saving state.
    writeFileSync(statePath, stateBeforeEvent)

    const restarted = new TaskJournal(root)
    const recovered = restarted.loadState(state.taskId)
    expect(recovered?.lastSeq).toBe(1)
    if (!recovered) throw new Error('Expected the persisted task to recover')
    const next = restarted.appendEvent(recovered, {
      type: 'assistant_text', messageId: 'm2', text: 'after restart',
    })

    expect(next.seq).toBe(2)
    expect(restarted.readEventsAfter(state.taskId, 1).map((event) => event.event)).toEqual([
      { type: 'assistant_text', messageId: 'm2', text: 'after restart' },
    ])
  })

  it('uses valid events belonging to the task and ignores malformed or incomplete records', () => {
    const statePath = join(journal.taskDir(state.taskId), 'state.json')
    const stateBeforeEvent = readFileSync(statePath)
    const valid = journal.appendEvent(state, {
      type: 'assistant_text', messageId: 'm1', text: 'valid event',
    })
    writeFileSync(statePath, stateBeforeEvent)
    const eventsPath = join(journal.taskDir(state.taskId), 'events.ndjson')
    appendFileSync(eventsPath, [
      JSON.stringify({ ...valid, taskId: 'other-task', seq: 100 }),
      JSON.stringify({ ...valid, seq: 200, event: { type: 'assistant_text' } }),
      JSON.stringify({ ...valid, seq: -3 }),
      '{"seq":300',
      '',
    ].join('\n'))

    const restarted = new TaskJournal(root)
    expect(restarted.loadState(state.taskId)?.lastSeq).toBe(1)
    expect(restarted.readEventsAfter(state.taskId, 0).map((event) => event.seq)).toEqual([1])
  })

  it('preserves a higher persisted sequence when retained log records are older', () => {
    journal.appendEvent(state, {
      type: 'assistant_text', messageId: 'm1', text: 'retained event',
    })
    state.lastSeq = 10
    journal.saveState(state)

    expect(new TaskJournal(root).loadState(state.taskId)?.lastSeq).toBe(10)
  })

  it('preserves output chunks and their sequence numbers while coalescing only empty heartbeats', () => {
    for (const chunk of ['first output\n', '', ' ', '', '', 'last output\n']) {
      journal.appendEvent(state, {
        type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', chunk,
      })
    }

    const replay = journal.readEventsAfter(state.taskId, 0)
    expect(replay.map((envelope) => envelope.seq)).toEqual([1, 3, 5, 6])
    expect(replay.flatMap(({ event }) => event.type === 'tool_progress' ? [event.chunk] : [])).toEqual([
      'first output\n', ' ', '', 'last output\n',
    ])
    expect(journal.readEventsAfter(state.taskId, 3).map((envelope) => envelope.seq)).toEqual([5, 6])
    expect(state.lastSeq).toBe(6)
    expect(state.logTruncated ?? false).toBe(false)
  })

  it('marks quota truncation when retained output chunks exceed the task log budget', () => {
    journal = new TaskJournal(root, { maxTaskLogBytes: 600 })
    for (let index = 0; index < 10; index += 1) {
      journal.appendEvent(state, {
        type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', chunk: `output ${index} ${'x'.repeat(64)}`,
      })
    }

    const replay = journal.readEventsAfter(state.taskId, 0)
    expect(state.logTruncated).toBe(true)
    expect(replay.length).toBeLessThan(10)
    expect(replay.at(-1)?.seq).toBe(10)
    expect(journal.loadState(state.taskId)?.logTruncated).toBe(true)
  })

  it('separates an incomplete log tail from the first event written after restart', () => {
    const eventsPath = join(journal.taskDir(state.taskId), 'events.ndjson')
    appendFileSync(eventsPath, '{"taskId":"task-1","seq":1')

    const restarted = new TaskJournal(root)
    const recovered = restarted.loadState(state.taskId)
    if (!recovered) throw new Error('Expected the persisted task to recover')
    const event = { type: 'assistant_text' as const, messageId: 'm1', text: 'first complete event' }
    const appended = restarted.appendEvent(recovered, event)

    expect(appended.seq).toBe(1)
    expect(restarted.readEventsAfter(state.taskId, 0).map((envelope) => envelope.event)).toEqual([event])
    const lines = readFileSync(eventsPath, 'utf8').trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[1]).seq).toBe(1)
  })

  it('preserves a complete event missing its final newline when appending after restart', () => {
    const statePath = join(journal.taskDir(state.taskId), 'state.json')
    const staleState = readFileSync(statePath)
    journal.appendEvent(state, { type: 'assistant_text', messageId: 'm1', text: 'complete tail' })
    const eventsPath = join(journal.taskDir(state.taskId), 'events.ndjson')
    writeFileSync(eventsPath, readFileSync(eventsPath, 'utf8').slice(0, -1))
    writeFileSync(statePath, staleState)

    const restarted = new TaskJournal(root)
    const recovered = restarted.loadState(state.taskId)
    if (!recovered) throw new Error('Expected the persisted task to recover')
    expect(recovered.lastSeq).toBe(1)
    restarted.appendEvent(recovered, { type: 'assistant_text', messageId: 'm2', text: 'next event' })

    expect(restarted.readEventsAfter(state.taskId, 0).map((envelope) => envelope.seq)).toEqual([1, 2])
    expect(restarted.readEventsAfter(state.taskId, 1).map((envelope) => envelope.seq)).toEqual([2])
  })

  for (const incompleteTail of [false, true]) {
    it(`preserves output when coalescing a heartbeat after a ${incompleteTail ? 'partial' : 'complete'} tail without a newline`, () => {
      journal.appendEvent(state, {
        type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', chunk: 'retained output\n',
      })
      journal.appendEvent(state, {
        type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', chunk: '',
      })
      const eventsPath = join(journal.taskDir(state.taskId), 'events.ndjson')
      if (incompleteTail) {
        appendFileSync(eventsPath, '{"taskId":"task-1","seq":3')
      } else {
        writeFileSync(eventsPath, readFileSync(eventsPath, 'utf8').slice(0, -1))
      }

      const restarted = new TaskJournal(root)
      const recovered = restarted.loadState(state.taskId)
      if (!recovered) throw new Error('Expected the persisted task to recover')
      restarted.appendEvent(recovered, {
        type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', chunk: '',
      })

      const replay = restarted.readEventsAfter(state.taskId, 0)
      expect(replay.map((envelope) => envelope.seq)).toEqual([1, 3])
      expect(replay.flatMap(({ event }) => event.type === 'tool_progress' ? [event.chunk] : [])).toEqual([
        'retained output\n', '',
      ])
      expect(restarted.readEventsAfter(state.taskId, 2).map((envelope) => envelope.seq)).toEqual([3])
    })
  }
})
