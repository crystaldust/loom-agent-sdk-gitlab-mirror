import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../bootstrap/state.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { registerTask } from '../utils/task/framework.js'
import { snapshotTaskIdsForStop, stopTaskBatch } from '../tasks/stopTaskBatch.js'
import { drainSdkEvents, emitTaskTerminatedSdk } from '../utils/sdkEventQueue.js'
import { enqueue, recheckCommandQueue, resetCommandQueue } from '../utils/messageQueueManager.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createUserStopGate } from './userStopGate.js'
import { createHeadlessTaskNotificationDelivery } from './headlessTaskNotificationDelivery.js'
import * as diskOutput from '../utils/task/diskOutput.js'
import * as storage from '../utils/sessionStorage.js'
import type { TaskState } from '../tasks/types.js'

const restores: Array<{ mockRestore(): void }> = []
const disposers: Array<() => void> = []
let previousInteractive: boolean
beforeEach(() => {
  previousInteractive = getIsInteractive()
  setIsInteractive(false)
  drainSdkEvents()
  restores.push(spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined))
})
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  for (const restore of restores.splice(0)) restore.mockRestore()
  resetCommandQueue()
  drainSdkEvents()
  setIsInteractive(previousInteractive)
})

test('Shell 已 killed 且原 run 已 idle，延迟清理后的 SDK stopped 仍立即交付', async () => {
  let state = getDefaultAppState()
  const context = { getAppState: () => state, setAppState: (update: (previous: typeof state) => typeof state) => { state = update(state) } }
  let finishCleanup!: () => void
  const cleanup = new Promise<void>(resolve => { finishCleanup = resolve })
  let enteredCleanup!: () => void
  const cleaning = new Promise<void>(resolve => { enteredCleanup = resolve })
  restores.push(spyOn(diskOutput, 'evictTaskOutput').mockImplementation(() => { enteredCleanup(); return cleanup }))
  registerTask({ id: 'late-shell', type: 'local_bash', status: 'running', description: 'dev server', command: 'server', toolUseId: 'tool-late', startTime: Date.now(), outputFile: '/tmp/late-shell.output', outputOffset: 0, notified: false, isBackgrounded: true, shellCommand: { kill() {}, cleanup() {} } } as unknown as TaskState, context.setAppState)
  drainSdkEvents() // The original run delivered task_started and will now go idle.
  const delivered: any[] = []
  let wakes = 0
  const delivery = createHeadlessTaskNotificationDelivery({ emit: event => { delivered.push(event) }, wakeCancelledNotifications: () => { wakes++ } })
  disposers.push(delivery)
  const stopping = stopTaskBatch(snapshotTaskIdsForStop(state, true), context)
  await cleaning
  expect(state.tasks['late-shell']?.status).toBe('killed')
  expect(delivered).toEqual([])
  // No run(), next prompt, batch-finally drain, or polling occurs after this point.
  finishCleanup()
  await stopping
  await Promise.resolve()
  expect(delivered).toMatchObject([{ subtype: 'task_notification', task_id: 'late-shell', status: 'stopped' }])
  expect(wakes).toBe(0)
})

test('迟到的已取消 XML 通知主动唤醒交付，普通通知保持既有行为', async () => {
  const gate = createUserStopGate()
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  const late = gate.run({ mode: 'prompt', value: 'old' }, () => ready.then(() => {
    enqueue({ mode: 'task-notification', value: '<task-notification><status>killed</status></task-notification>' })
  }))
  let wakes = 0
  disposers.push(createHeadlessTaskNotificationDelivery({ emit: () => {}, wakeCancelledNotifications: () => { wakes++ } }))
  enqueue({ mode: 'task-notification', value: 'ordinary task' })
  expect(wakes).toBe(0)
  resetCommandQueue()
  gate.onUserStop()
  gate.onUserPrompt({ mode: 'prompt', value: 'new' })
  finish(); await late
  expect(wakes).toBe(1)
})

test('停止时才取消的既有队列通知在 ACK 后重检交付', () => {
  const gate = createUserStopGate()
  let wakes = 0
  disposers.push(createHeadlessTaskNotificationDelivery({ emit: () => {}, wakeCancelledNotifications: () => { wakes++ } }))
  enqueue({ mode: 'task-notification', value: 'already queued while idle' })
  gate.onUserStop()
  expect(wakes).toBe(0)
  recheckCommandQueue()
  expect(wakes).toBe(1)
  const source = readFileSync(join(import.meta.dir, 'print.ts'), 'utf8')
  const interrupt = source.slice(source.indexOf("message.request.subtype === 'interrupt'"), source.indexOf("message.request.subtype === 'end_session'"))
  expect(interrupt).toContain('if (message.request.suppressTaskContinuations === true) recheckCommandQueue()')
  expect(interrupt.indexOf('recheckCommandQueue()')).toBeGreaterThan(interrupt.indexOf('sendControlResponseSuccess(message)'))
})

test('SDK 终态独立交付，dispose 取消待执行排空并解除订阅', async () => {
  const delivered: any[] = []
  let wakes = 0
  const dispose = createHeadlessTaskNotificationDelivery({ emit: event => { delivered.push(event) }, wakeCancelledNotifications: () => { wakes++ } })
  disposers.push(dispose)
  emitTaskTerminatedSdk('healthy', 'stopped')
  await Promise.resolve()
  expect(delivered).toHaveLength(1)
  emitTaskTerminatedSdk('late', 'stopped')
  dispose()
  await Promise.resolve()
  expect(delivered).toHaveLength(1)
  emitTaskTerminatedSdk('after-dispose', 'stopped')
  const gate = createUserStopGate()
  gate.onUserStop()
  gate.run({ mode: 'prompt', value: 'cancelled origin' }, () => enqueue({ mode: 'task-notification', value: 'late' }))
  await Promise.resolve()
  expect(delivered).toHaveLength(1)
  expect(wakes).toBe(0)
})

test('真实 batch 中一个清理挂起，另一任务的 SDK 终态不等待整批完成', async () => {
  let state = getDefaultAppState()
  const context = { getAppState: () => state, setAppState: (update: (previous: typeof state) => typeof state) => { state = update(state) } }
  let finishSlow!: () => void
  const slowCleanup = new Promise<void>(resolve => { finishSlow = resolve })
  restores.push(spyOn(diskOutput, 'evictTaskOutput').mockImplementation(taskId => taskId === 'delivery-slow' ? slowCleanup : Promise.resolve()))
  for (const id of ['delivery-slow', 'delivery-healthy']) registerTask({ id, type: 'local_bash', status: 'running', description: id, command: id, startTime: Date.now(), outputFile: `/tmp/${id}.output`, outputOffset: 0, notified: false, isBackgrounded: true, shellCommand: { kill() {}, cleanup() {} } } as unknown as TaskState, context.setAppState)
  drainSdkEvents()
  const delivered: string[] = []
  let observeHealthy!: () => void
  const healthyDelivered = new Promise<void>(resolve => { observeHealthy = resolve })
  disposers.push(createHeadlessTaskNotificationDelivery({ emit: event => {
    if (event.type === 'system' && event.subtype === 'task_notification') {
      delivered.push(event.task_id)
      if (event.task_id === 'delivery-healthy') observeHealthy()
    }
  }, wakeCancelledNotifications: () => {} }))
  let batchFinished = false
  const stopping = stopTaskBatch(snapshotTaskIdsForStop(state, true), context).then(() => { batchFinished = true })
  try {
    await healthyDelivered
    expect(batchFinished).toBe(false)
    expect(delivered).toEqual(['delivery-healthy'])
  } finally { finishSlow(); await stopping }
})
