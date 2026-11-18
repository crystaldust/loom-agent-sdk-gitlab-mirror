import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import type { AppState } from '../../state/AppState.js'
import type { AgentId } from '../../types/ids.js'
import { ABORT_REASON_STOP } from '../../utils/abortReason.js'
import { drainSdkEvents } from '../../utils/sdkEventQueue.js'
import { killShellTasksForAgent, killTask } from './killShellTasks.js'
import type { LocalShellTaskState } from './guards.js'

describe('killShellTasksForAgent SDK termination', () => {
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

  test('emits the stopped bookend when agent cleanup suppresses the XML notification', async () => {
    const agentId = 'agent-cleanup' as AgentId
    const taskId = 'b-agent-shell'
    const outputFile = `/tmp/${taskId}.output`
    const task = {
      id: taskId,
      type: 'local_bash',
      status: 'running',
      description: 'Background command "sleep 10"',
      command: 'sleep 10',
      toolUseId: 'tool-agent-shell',
      startTime: Date.now(),
      outputFile,
      outputOffset: 0,
      notified: false,
      isBackgrounded: true,
      agentId,
      shellCommand: { async kill() {}, cleanup() {} },
    } as unknown as LocalShellTaskState
    let state = { tasks: { [taskId]: task } } as unknown as AppState
    const setAppState = (updater: (prev: AppState) => AppState) => {
      state = updater(state)
    }

    await killShellTasksForAgent(agentId, () => state, setAppState)

    expect(state.tasks[taskId]).toMatchObject({ status: 'killed', notified: true })
    expect(drainSdkEvents()).toEqual([
      expect.objectContaining({
        type: 'system',
        subtype: 'task_notification',
        task_id: taskId,
        tool_use_id: 'tool-agent-shell',
        status: 'stopped',
        output_file: outputFile,
        summary: 'Background command "sleep 10"',
      }),
    ])
  })

  test('agent cleanup kill 失败时不提前发送 stopped 终态', async () => {
    const agentId = 'agent-cleanup-failure' as AgentId
    const taskId = 'b-agent-shell-failure'
    const shellCommand = {
      async kill() {
        throw new Error('kill failed')
      },
      cleanup: mock(() => {}),
    }
    const task = {
      id: taskId,
      type: 'local_bash',
      status: 'running',
      description: 'Background command "sleep 10"',
      command: 'sleep 10',
      toolUseId: 'tool-agent-shell-failure',
      startTime: Date.now(),
      outputFile: `/tmp/${taskId}.output`,
      outputOffset: 0,
      notified: false,
      isBackgrounded: true,
      agentId,
      shellCommand,
    } as unknown as LocalShellTaskState
    let state = { tasks: { [taskId]: task } } as unknown as AppState
    const setAppState = (updater: (prev: AppState) => AppState) => {
      state = updater(state)
    }

    await expect(
      killShellTasksForAgent(agentId, () => state, setAppState),
    ).rejects.toThrow('kill failed')

    expect(state.tasks[taskId]).toMatchObject({
      status: 'running',
      notified: false,
      shellCommand,
    })
    expect(shellCommand.cleanup).not.toHaveBeenCalled()
    expect(drainSdkEvents()).toEqual([])
  })

  test('并发停止共享 kill + cleanup promise，kill 完成前不释放引用', async () => {
    const taskId = 'b-concurrent-shell'
    let releaseKill!: () => void
    const killGate = new Promise<void>(resolve => {
      releaseKill = resolve
    })
    const cleanup = mock(() => {})
    const unregisterCleanup = mock(() => {})
    const task = {
      id: taskId,
      type: 'local_bash',
      status: 'running',
      description: 'sleep 10',
      command: 'sleep 10',
      startTime: Date.now(),
      notified: false,
      isBackgrounded: true,
      shellCommand: { kill: () => killGate, cleanup },
      unregisterCleanup,
    } as unknown as LocalShellTaskState
    let state = { tasks: { [taskId]: task } } as unknown as AppState
    const setAppState = (updater: (prev: AppState) => AppState) => {
      state = updater(state)
    }

    const first = killTask(taskId, setAppState)
    const second = killTask(taskId, setAppState)

    expect(first).toBeInstanceOf(Promise)
    expect(first).toBe(second)
    expect(cleanup).not.toHaveBeenCalled()
    expect(unregisterCleanup).not.toHaveBeenCalled()
    expect(state.tasks[taskId]?.shellCommand).toBe(task.shellCommand)

    releaseKill()
    await first
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(unregisterCleanup).toHaveBeenCalledTimes(1)
    expect(state.tasks[taskId]).toMatchObject({ status: 'killed', shellCommand: null })
  })

  test('停止 foreground shell 时先用 stop reason abort，再杀进程', async () => {
    const taskId = 'b-foreground-shell'
    const abortController = new AbortController()
    let reasonSeenByKill: unknown
    const task = {
      id: taskId,
      type: 'local_bash',
      status: 'running',
      description: 'sleep 10',
      command: 'sleep 10',
      startTime: Date.now(),
      notified: false,
      isBackgrounded: false,
      abortController,
      shellCommand: {
        async kill() {
          reasonSeenByKill = abortController.signal.reason
        },
        cleanup() {},
      },
    } as unknown as LocalShellTaskState
    let state = { tasks: { [taskId]: task } } as unknown as AppState
    const setAppState = (updater: (prev: AppState) => AppState) => {
      state = updater(state)
    }

    await killTask(taskId, setAppState)

    expect(abortController.signal.reason).toBe(ABORT_REASON_STOP)
    expect(reasonSeenByKill).toBe(ABORT_REASON_STOP)
    expect(state.tasks[taskId]).toMatchObject({ status: 'killed', shellCommand: null })
  })
})
