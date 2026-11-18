// markTaskNotified 的返回值语义：true = 本次完成 false→true 置位（调用方由此获得
// SDK 终态 bookend 的发送权），false = 已被别的路径（stopTask kill 先置 notified
// 并自发 'stopped'）抢先，调用方不得再发——否则 SDK 消费方收到双终态。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import { drainSdkEvents } from '../../utils/sdkEventQueue.js'
import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import {
  markTaskNotified,
  markTaskNotifiedAndEmitSdkTermination,
} from './LocalShellTask.js'
import type { LocalShellTaskState } from './guards.js'

function makeHarness(notified: boolean) {
  const task = {
    id: 't1',
    type: 'local_bash',
    command: 'sleep 5',
    description: 'sleep',
    status: 'running',
    notified,
    isBackgrounded: true,
    completionStatusSentInAttachment: false,
    shellCommand: null,
    lastReportedTotalLines: 0,
  } as unknown as LocalShellTaskState
  type AppStateish = { tasks: Record<string, LocalShellTaskState> }
  let state: AppStateish = { tasks: { t1: task } }
  const setAppState = ((fn: (prev: AppStateish) => AppStateish) => {
    state = fn(state)
  }) as unknown as Parameters<typeof markTaskNotified>[1]
  return { setAppState, getTask: () => state.tasks.t1 }
}

describe('markTaskNotified return semantics', () => {
  let previousInteractive: boolean

  beforeEach(() => {
    previousInteractive = getIsInteractive()
    setIsInteractive(false)
    drainSdkEvents()
  })

  afterEach(() => {
    drainSdkEvents()
    setIsInteractive(previousInteractive)
  })

  test('first call transitions and returns true', () => {
    const h = makeHarness(false)
    expect(markTaskNotified('t1', h.setAppState)).toBe(true)
    expect(h.getTask().notified).toBe(true)
  })

  test('second call (already notified, e.g. stopTask kill won the race) returns false', () => {
    const h = makeHarness(true)
    expect(markTaskNotified('t1', h.setAppState)).toBe(false)
    expect(h.getTask().notified).toBe(true)
  })

  test('missing task returns false (no bookend ownership)', () => {
    const h = makeHarness(false)
    expect(markTaskNotified('no-such-task', h.setAppState)).toBe(false)
  })

  test('direct SDK bookend keeps the task output path when the suppressed XML notification carried it', () => {
    const h = makeHarness(false)

    expect(markTaskNotifiedAndEmitSdkTermination(
      't1',
      'completed',
      h.setAppState,
      { toolUseId: 'tool-1', summary: 'echo done' },
    )).toBe(true)

    expect(drainSdkEvents()).toEqual([
      expect.objectContaining({
        type: 'system',
        subtype: 'task_notification',
        task_id: 't1',
        tool_use_id: 'tool-1',
        status: 'completed',
        output_file: getTaskOutputPath('t1'),
        summary: 'echo done',
      }),
    ])
  })
})
