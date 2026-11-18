import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createUserStopGate } from './userStopGate.js'
import { TurnReviewControl } from './turnReviewControl.js'
import {
  enqueueAgentNotification,
  registerAsyncAgent,
} from '../tasks/LocalAgentTask/LocalAgentTask.js'
import { runAsyncAgentLifecycle } from '../tools/AgentTool/agentToolUtils.js'
import {
  dequeue,
  enqueue,
  getCommandQueue,
  resetCommandQueue,
  subscribeToCommandQueue,
} from '../utils/messageQueueManager.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { createAssistantMessage } from '../utils/messages.js'
import * as storage from '../utils/sessionStorage.js'
import * as diskOutput from '../utils/task/diskOutput.js'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { SDKControlInterruptRequestSchema } from '../entrypoints/sdk/controlSchemas.js'
import { isTaskNotificationSuppressed } from '../utils/taskContinuationContext.js'
import { query } from '../query.js'
import { FileStateCache } from '../utils/fileStateCache.js'
import { createUserMessage } from '../utils/messages.js'
import { asSystemPrompt } from '../utils/systemPromptType.js'
import type { QueryDeps } from '../query/deps.js'
import { spawnShellTask } from '../tasks/LocalShellTask/LocalShellTask.js'
ensureBootstrapMacro()

// issue #1786：用户点停止后，子 agent 的 killed 通知（stop_task 触发的 AbortError 收尾）不能再把
// 模型唤醒去继续调工具。链路：registerAsyncAgent → 用户 Stop → 子 agent abort → 通知入列 → drain。

const restores: Array<{ mockRestore(): void }> = []
const dirs: string[] = []
beforeEach(() => {
  restores.push(
    spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined),
    spyOn(diskOutput, 'initTaskOutputAsSymlink').mockResolvedValue(undefined),
  )
})
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  resetCommandQueue()
})

/** 与 print.ts drainCommandQueue 同形的出队决策：返回「会进 ask 的命令」。 */
function drainDecisions(gate: ReturnType<typeof createUserStopGate>) {
  const reachedAsk: string[] = []
  let command
  while ((command = dequeue(c => c.agentId === undefined))) {
    gate.onUserPrompt(command)
    if (gate.shouldSkip(command)) continue
    reachedAsk.push(command.mode)
  }
  return reachedAsk
}

async function setup() {
  const cwd = mkdtempSync(join(tmpdir(), 'stop-gate-')); dirs.push(cwd)
  let state = getDefaultAppState()
  const setAppState = (update: any) => { state = update(state) }
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const origin = controller.beginTurn('old-turn')!
  const registered = registerAsyncAgent({ agentId: 'agent', description: 'bg', prompt: 'p', selectedAgent: { agentType: 'test' } as never, setAppState, turnReview: origin } as any) as any
  await controller.finishTurn('old-turn', 'completed')
  expect(origin.service.readTurn('old-turn')!.snapshot.status).toBe('updating')
  return { controller, origin, registered, setAppState, getState: () => state }
}

function runAgent(ctx: Awaited<ReturnType<typeof setup>>) {
  // 流永远挂起，直到子 agent 的 abortController 被 stop_task abort。
  return runAsyncAgentLifecycle({
    taskId: 'agent',
    abortController: ctx.registered.abortController,
    makeStream: async function* () {
      await new Promise<void>(resolve => ctx.registered.abortController.signal.addEventListener('abort', () => resolve()))
      const error = new Error('aborted'); error.name = 'AbortError'
      throw error
      // eslint-disable-next-line no-unreachable
      yield createAssistantMessage({ content: 'unreachable' })
    },
    metadata: { prompt: 'p', resolvedAgentModel: 'claude-sonnet-4-6', isBuiltInAgent: false, startTime: Date.now(), agentType: 'test', isAsync: true },
    description: 'bg',
    toolUseContext: { options: { tools: [] }, getAppState: ctx.getState, toolUseId: 'bg-tool' } as never,
    rootSetAppState: ctx.setAppState,
    agentIdForCleanup: 'agent',
    enableSummarization: false,
    getWorktreeResult: async () => ({}),
    reviewContinuation: ctx.registered.reviewContinuation,
  } as any)
}

test('迟到：停止先于子 agent 的 killed 通知入列 → 通知不进 ask，continuation 被释放', async () => {
  const ctx = await setup()
  const gate = createUserStopGate()
  try {
    const lifecycle = gate.run({ mode: 'prompt', value: 'old' }, () => runAgent(ctx))
    // 用户 Stop：此时队列里还没有任何通知。
    expect(gate.onUserStop()).toBe(0)
    // stop_task 随后 abort 子 agent → AbortError 收尾入列 killed 通知（旧实现下这条会唤醒模型）。
    ctx.registered.abortController.abort()
    await lifecycle
    expect(getCommandQueue().map(c => c.mode)).toEqual(['task-notification'])

    expect(drainDecisions(gate)).toEqual([])
    await ctx.origin.service.flush(); await ctx.origin.service.flush()
    expect(ctx.origin.service.readTurn('old-turn')!.snapshot.status).toBe('ready')
  } finally { await ctx.controller.dispose() }
})

test('待执行：停止时通知保留给 SDK，释放快照且不允许模型续跑', async () => {
  const ctx = await setup()
  const gate = createUserStopGate()
  try {
    enqueueAgentNotification({ taskId: 'agent', description: 'bg', status: 'killed', setAppState: ctx.setAppState, reviewContinuation: ctx.registered.reviewContinuation })
    expect(getCommandQueue().map(c => c.mode)).toEqual(['task-notification'])

    expect(gate.onUserStop()).toBe(1)
    expect(getCommandQueue()).toHaveLength(1)
    expect(isTaskNotificationSuppressed(getCommandQueue()[0]!)).toBe(true)
    expect(drainDecisions(gate)).toEqual([])
    await ctx.origin.service.flush(); await ctx.origin.service.flush()
    expect(ctx.origin.service.readTurn('old-turn')!.snapshot.status).toBe('ready')
  } finally { await ctx.controller.dispose() }
})

test('反证：没有停止时通知照常进 ask（闸门不是常开）', async () => {
  const ctx = await setup()
  const gate = createUserStopGate()
  try {
    enqueueAgentNotification({ taskId: 'agent', description: 'bg', status: 'completed', setAppState: ctx.setAppState, reviewContinuation: ctx.registered.reviewContinuation })
    expect(drainDecisions(gate)).toEqual(['task-notification'])
  } finally { await ctx.controller.dispose() }
})

test('重试新 prompt 不恢复旧任务迟到通知的续跑资格', async () => {
  const ctx = await setup()
  const gate = createUserStopGate()
  try {
    const lifecycle = gate.run({ mode: 'prompt', value: 'old' }, () => runAgent(ctx))
    gate.onUserStop()
    enqueue({ mode: 'prompt', value: '继续', uuid: '00000000-0000-0000-0000-000000000009' })
    expect(drainDecisions(gate)).toEqual(['prompt'])
    ctx.registered.abortController.abort()
    await lifecycle
    await ctx.origin.service.flush(); await ctx.origin.service.flush()
    expect(ctx.origin.service.readTurn('old-turn')!.snapshot.status).toBe('ready')
    expect(drainDecisions(gate)).toEqual([])
    gate.run({ mode: 'prompt', value: 'new' }, () => {
      enqueue({ mode: 'task-notification', value: 'new task completed' })
    })
    expect(drainDecisions(gate)).toEqual(['task-notification'])
  } finally { await ctx.controller.dispose() }
})

test('子 agent 自己的通知（agentId 非空）不归闸门管', async () => {
  const gate = createUserStopGate()
  enqueue({ mode: 'task-notification', value: '<task-notification/>', agentId: 'sub' as never })
  expect(gate.onUserStop()).toBe(0)
  expect(getCommandQueue()).toHaveLength(1)
})

test('接线守卫：仅显式 opt-in 的 interrupt 取消代际，remote/bridge 保持默认行为', () => {
  const source = readFileSync(join(import.meta.dir, 'print.ts'), 'utf8')
  expect(source.match(/userStopGate\.onUserStop\(\)/g)?.length).toBe(1)
  expect(source).toContain('if (message.request.suppressTaskContinuations === true) userStopGate.onUserStop()')
  expect(source).toContain('await userStopGate.run(cmd, () => runHeadlessReviewTurn(')
  expect(source).toContain('userStopGate.shouldSkip(')
  expect(source).toContain('userStopGate.onUserPrompt(')
  // 跳过必须发生在 ask() 新建 AbortController 之前。
  expect(source.indexOf('userStopGate.shouldSkip(')).toBeLessThan(source.indexOf('abortController = createAbortController()'))
})

test('interrupt 协议缺省/false 保持兼容，true 保留且拒绝非 boolean', () => {
  const schema = SDKControlInterruptRequestSchema()
  for (const request of [
    { subtype: 'interrupt' },
    { subtype: 'interrupt', reviewOutcome: 'timeout' },
    { subtype: 'interrupt', suppressTaskContinuations: false },
    { subtype: 'interrupt', suppressTaskContinuations: true },
    { subtype: 'interrupt', stopBackgroundTasks: false },
    { subtype: 'interrupt', suppressTaskContinuations: true, stopBackgroundTasks: true },
  ]) expect(schema.parse(request)).toEqual(request)
  expect(schema.safeParse({ subtype: 'interrupt', suppressTaskContinuations: 'true' }).success).toBe(false)
  expect(schema.safeParse({ subtype: 'interrupt', stopBackgroundTasks: 'true' }).success).toBe(false)
})

test('新 prompt 不取消先前任务，但后续 Stop 覆盖之前所有 prompt 的后台链', async () => {
  const gate = createUserStopGate()
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  const first = gate.run({ mode: 'prompt', value: 'first' }, () => ready.then(() => enqueue({ mode: 'task-notification', value: 'first task' })))
  gate.onUserPrompt({ mode: 'prompt', value: 'second' })
  gate.run({ mode: 'prompt', value: 'second' }, () => enqueue({ mode: 'task-notification', value: 'second task' }))
  expect(drainDecisions(gate)).toEqual(['task-notification'])
  gate.onUserStop()
  gate.onUserPrompt({ mode: 'prompt', value: 'retry' })
  finish(); await first
  expect(drainDecisions(gate)).toEqual([])
})

test('真实 Shell task 收尾在外部 exit 事件后仍保留原取消代际和输出路径', async () => {
  const gate = createUserStopGate()
  let state = getDefaultAppState()
  const setAppState = (update: any) => { state = update(state) }
  const child = new EventEmitter()
  const result = new Promise<{ code: number; interrupted: boolean }>(resolve => {
    child.once('exit', () => resolve({ code: 0, interrupted: false }))
  })
  const shellCommand = {
    result, background: () => true, cleanup: () => {},
    taskOutput: { taskId: 'shell-old', flush: async () => {} },
  } as never
  restores.push(spyOn(diskOutput, 'evictTaskOutput').mockResolvedValue(undefined))
  const handle = await gate.run({ mode: 'prompt', value: 'old' }, () => spawnShellTask({ command: 'background command', description: 'background', shellCommand }, { abortController: new AbortController(), getAppState: () => state, setAppState }))
  gate.onUserStop()
  gate.onUserPrompt({ mode: 'prompt', value: 'retry' })
  let unsubscribe = () => {}
  const queued = new Promise<void>(resolve => {
    unsubscribe = subscribeToCommandQueue(() => { if (getCommandQueue().length > 0) resolve() })
  })
  try {
    // The event emitter is outside ask's async scope, just like child process I/O.
    child.emit('exit')
    await queued
    expect(state.tasks['shell-old']?.status).toBe('completed')
    const notification = getCommandQueue()[0]!
    expect(notification.value).toContain('<status>completed</status>')
    expect(notification.value).toContain('<output-file>')
    expect(isTaskNotificationSuppressed(notification)).toBe(true)
    expect(JSON.stringify(notification)).not.toContain('cancelled')
    expect(drainDecisions(gate)).toEqual([])
  } finally { unsubscribe(); handle.cleanup() }
})

test('真实 query 的 mid-turn Sleep 不消费已取消且无 review binding 的迟到通知', async () => {
  const gate = createUserStopGate()
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  const late = gate.run({ mode: 'prompt', value: 'old' }, () => ready.then(() => {
    enqueue({ mode: 'task-notification', priority: 'later', value: '<task-notification>old background output</task-notification>' })
  }))
  gate.onUserStop()
  gate.onUserPrompt({ mode: 'prompt', value: 'retry' })
  let state = getDefaultAppState()
  const modelInputs: string[] = []
  const deps: QueryDeps = {
    callModel: (async function* (input: any) {
      modelInputs.push(JSON.stringify(input.messages))
      if (modelInputs.length === 1) { finish(); await late }
      yield createAssistantMessage({ content: modelInputs.length === 1 ? [{ type: 'tool_use', id: 'sleep', name: 'Sleep', input: {} }] : 'finished' })
    }) as never,
    microcompact: (async messages => ({ messages })) as never,
    autocompact: (async () => ({ wasCompacted: false })) as never,
    uuid: () => '00000000-0000-4000-8000-000000000001',
  }
  const context = { options: { commands: [], tools: [], debug: false, mainLoopModel: 'claude-sonnet-4-6', verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [], allAgents: [] } }, abortController: new AbortController(), readFileState: new FileStateCache(10, 1024), getAppState: () => state, setAppState: (update: any) => { state = update(state) }, setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [] } as never
  for await (const _message of query({ messages: [createUserMessage({ content: 'new user' })], systemPrompt: asSystemPrompt(['test']), userContext: {}, systemContext: {}, canUseTool: (async () => ({ behavior: 'allow' })) as never, toolUseContext: context, querySource: 'sdk', deps })) {}
  expect(modelInputs).toHaveLength(2)
  expect(modelInputs.join('\n')).not.toContain('old background output')
  expect(getCommandQueue()).toHaveLength(1)
  expect(drainDecisions(gate)).toEqual([])
})
