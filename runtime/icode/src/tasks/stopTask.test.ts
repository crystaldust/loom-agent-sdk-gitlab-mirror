import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { AppState } from '../state/AppState.js'
import type { TaskState } from './types.js'
import { stopTask } from './stopTask.js'
import {
  drainSdkEvents,
} from '../utils/sdkEventQueue.js'
import { getIsInteractive, setIsInteractive } from '../bootstrap/state.js'
import { ABORT_REASON_STOP } from '../utils/abortReason.js'

describe('stopTask', () => {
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

  it('emits a stopped SDK notification after LocalShellTask.kill marks notified', async () => {
    const taskId = 'b-stop-test'
    const outputFile = `/tmp/${taskId}.output`
    const task = {
      id: taskId,
      type: 'local_bash' as const,
      status: 'running' as const,
      description: 'Background command "sleep 10"',
      command: 'sleep 10',
      toolUseId: 'tool-stop-test',
      startTime: Date.now(),
      outputFile,
      outputOffset: 0,
      notified: false,
      shellCommand: {
        kill() {},
        cleanup() {},
      },
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
    } as unknown as TaskState

    let state = {
      tasks: { [taskId]: task },
    } as unknown as AppState

    await stopTask(taskId, {
      getAppState: () => state,
      setAppState: updater => {
        state = updater(state)
      },
    })

    expect(state.tasks[taskId]).toMatchObject({
      status: 'killed',
      notified: true,
    })
    expect(drainSdkEvents()).toEqual([
      expect.objectContaining({
        type: 'system',
        subtype: 'task_notification',
        task_id: taskId,
        tool_use_id: 'tool-stop-test',
        status: 'stopped',
        output_file: outputFile,
        summary: 'Background command "sleep 10"',
      }),
    ])
  })

  it('aborts a foreground shell controller before killing the task', async () => {
    const taskId = 'b-foreground-stop-test'
    const abortController = new AbortController()
    let reasonSeenByKill: unknown
    const task = {
      id: taskId,
      type: 'local_bash' as const,
      status: 'running' as const,
      description: 'Foreground command "sleep 10"',
      command: 'sleep 10',
      toolUseId: 'tool-foreground-stop-test',
      startTime: Date.now(),
      outputFile: `/tmp/${taskId}.output`,
      outputOffset: 0,
      notified: false,
      abortController,
      shellCommand: {
        kill() {
          reasonSeenByKill = abortController.signal.reason
        },
        cleanup() {},
      },
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
      isBackgrounded: false,
    } as unknown as TaskState

    let state = {
      tasks: { [taskId]: task },
    } as unknown as AppState

    await stopTask(taskId, {
      getAppState: () => state,
      setAppState: updater => {
        state = updater(state)
      },
    })

    expect(abortController.signal.aborted).toBe(true)
    expect(abortController.signal.reason).toBe(ABORT_REASON_STOP)
    expect(reasonSeenByKill).toBe(ABORT_REASON_STOP)
  })

  it('does not abort an already-backgrounded shell controller', async () => {
    const taskId = 'b-background-stop-test'
    const abortController = new AbortController()
    const task = {
      id: taskId,
      type: 'local_bash' as const,
      status: 'running' as const,
      description: 'Background command "sleep 10"',
      command: 'sleep 10',
      toolUseId: 'tool-background-stop-test',
      startTime: Date.now(),
      outputFile: `/tmp/${taskId}.output`,
      outputOffset: 0,
      notified: false,
      abortController,
      shellCommand: {
        kill() {},
        cleanup() {},
      },
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
      isBackgrounded: true,
    } as unknown as TaskState

    let state = {
      tasks: { [taskId]: task },
    } as unknown as AppState

    await stopTask(taskId, {
      getAppState: () => state,
      setAppState: updater => {
        state = updater(state)
      },
    })

    expect(abortController.signal.aborted).toBe(false)
  })
})
