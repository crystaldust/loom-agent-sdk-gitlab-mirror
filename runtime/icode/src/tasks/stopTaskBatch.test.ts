import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../bootstrap/state.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import type { AppState } from '../state/AppState.js'
import type { TaskState } from './types.js'
import { registerTask } from '../utils/task/framework.js'
import { drainSdkEvents } from '../utils/sdkEventQueue.js'
import * as diskOutput from '../utils/task/diskOutput.js'
import { snapshotTaskIdsForStop, stopTaskBatch } from './stopTaskBatch.js'

let previousInteractive: boolean
const restores: Array<{ mockRestore(): void }> = []
beforeEach(() => {
  previousInteractive = getIsInteractive()
  setIsInteractive(false)
  drainSdkEvents()
  restores.push(spyOn(diskOutput, 'evictTaskOutput').mockResolvedValue(undefined))
})
afterEach(() => {
  for (const restore of restores.splice(0)) restore.mockRestore()
  drainSdkEvents()
  setIsInteractive(previousInteractive)
})

function setup() {
  let state = getDefaultAppState()
  const context = { getAppState: () => state, setAppState: (update: (previous: AppState) => AppState) => { state = update(state) } }
  const add = (id: string, kill: () => void | Promise<void> = () => {}, status = 'running') => {
    registerTask({
      id, type: 'local_bash', status, description: id, command: id,
      toolUseId: `tool-${id}`, startTime: Date.now(), outputFile: `/tmp/${id}.output`,
      outputOffset: 0, notified: false, isBackgrounded: true,
      shellCommand: { kill, cleanup() {} },
    } as unknown as TaskState, context.setAppState)
  }
  return { context, add }
}

test('显式停止命中内核已注册但 task_started 尚未交付宿主的后台命令', async () => {
  const { context, add } = setup()
  let killed = false
  add('unreported-dev-server', () => { killed = true })
  // Do not drain task_started: the host's running-task list is still empty.
  const ids = snapshotTaskIdsForStop(context.getAppState(), true)
  await stopTaskBatch(ids, context)
  expect(killed).toBe(true)
  expect(context.getAppState().tasks['unreported-dev-server']?.status).toBe('killed')
  expect(drainSdkEvents().map(event => event.type === 'system' ? event.subtype : event.type)).toEqual(['task_started', 'task_notification'])
})

test.each([undefined, false])('默认及 false 不停止后台任务（%s）', async enabled => {
  const { context, add } = setup()
  let killed = false
  add('legacy-task', () => { killed = true })
  await stopTaskBatch(snapshotTaskIdsForStop(context.getAppState(), enabled), context)
  expect(killed).toBe(false)
  expect(context.getAppState().tasks['legacy-task']?.status).toBe('running')
})

test('固定快照排除终态任务与重试后注册的新任务', async () => {
  const { context, add } = setup()
  add('old')
  add('finished', () => { throw new Error('must not kill completed task') }, 'completed')
  const ids = snapshotTaskIdsForStop(context.getAppState(), true)
  add('retry-new')
  expect(ids).toEqual(['old'])
  await stopTaskBatch(ids, context)
  expect(context.getAppState().tasks.old?.status).toBe('killed')
  expect(context.getAppState().tasks['retry-new']?.status).toBe('running')
})

test('单任务失败或等待不会阻止同批其余任务停止', async () => {
  const { context, add } = setup()
  const started: string[] = []
  const errors: unknown[] = []
  let finishSlow!: () => void
  const slow = new Promise<void>(resolve => { finishSlow = resolve })
  add('slow', () => { started.push('slow'); return slow })
  add('failed', () => { started.push('failed'); throw new Error('kill failed') })
  add('healthy', () => { started.push('healthy') })
  const stopping = stopTaskBatch(snapshotTaskIdsForStop(context.getAppState(), true), context, error => { errors.push(error) })
  expect(started).toEqual(['slow', 'failed', 'healthy'])
  finishSlow()
  await stopping
  expect(context.getAppState().tasks.healthy?.status).toBe('killed')
  expect(context.getAppState().tasks.failed?.status).toBe('running')
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('failed')
})
