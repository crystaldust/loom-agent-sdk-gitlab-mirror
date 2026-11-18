import { afterEach, beforeEach, expect, test, spyOn } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TurnReviewControl } from './turnReviewControl.js'
import { openTurnReview } from '../services/turnReview/service.js'
import { ReviewWriterStateSchema, TurnReviewUpdatedSchema, ReviewFileDetailSchema, ReviewContentSchema, ReviewContentChunkSchema } from '@loom/host-protocol'
import { SDKReviewWriterStateSchema, SDKTurnReviewUpdatedSchema, SDKMessageSchema, SDKReviewFileDetailSchema, SDKReviewContentSchema, SDKReviewContentChunkSchema } from '../entrypoints/sdk/coreSchemas.js'
import { SDKControlRequestSchema } from '../entrypoints/sdk/controlSchemas.js'
import * as printModule from './print.js'
import { registerAsyncAgent, enqueueAgentNotification, markAgentsNotified, registerAgentForeground, unregisterAgentForeground } from '../tasks/LocalAgentTask/LocalAgentTask.js'
import { enqueue, dequeue, clearCommandQueue, removeByFilter, resetCommandQueue, getCommandQueue } from '../utils/messageQueueManager.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { FileStateCache } from '../utils/fileStateCache.js'
import { FileWriteTool } from '../tools/FileWriteTool/FileWriteTool.js'
import { createAssistantMessage, createUserMessage } from '../utils/messages.js'
import { ask } from '../QueryEngine.js'
import * as queryModule from '../query.js'
import * as inputModule from '../utils/processUserInput/processUserInput.js'
import * as storage from '../utils/sessionStorage.js'
import * as diskOutput from '../utils/task/diskOutput.js'
import { IcodeSession } from '../../../../packages/icode-sdk/src/session.js'
import { runAsyncAgentLifecycle } from '../tools/AgentTool/agentToolUtils.js'
import { setShellCapabilitiesForTests, resetShellCapabilitiesForTests } from '../utils/shell/shellCapabilities.js'
import { posixSnapshot } from '../utils/shell/shellCapabilities.testFixtures.js'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { asSystemPrompt } from '../utils/systemPromptType.js'
import type { QueryDeps } from '../query/deps.js'
import { reserveReviewContinuation } from '../services/turnReview/capture.js'
import { ReviewCapturedIdentitySchema, ReviewNegotiationSchema } from '@loom/host-protocol'
import { SDKReviewCapturedIdentitySchema, SDKReviewNegotiationSchema } from '../entrypoints/sdk/coreSchemas.js'
import { clearRegisteredHooks, registerHookCallbacks } from '../bootstrap/state.js'
import { executePreCompactHooks, executePostCompactHooks, executeInstructionsLoadedHooks, executeSessionStartHooks } from '../utils/hooks.js'
import type { TurnReviewBinding } from '../services/turnReview/types.js'
ensureBootstrapMacro()

test('Zod4 and shared Zod3 independently validate captured identity and negotiation exports', () => {
  const producer = { version: 1 as const, environmentId: '22e7c723-f1aa-4ec2-a356-44574e486a1d', storeId: '44e7c723-f1aa-4ec2-a356-44574e486a1d' }
  const identity = { producer, kind: 'file', canonicalPath: '/tmp/a', parentIdentity: '1:2:3', fileType: 'regular' }
  for (const schema of [ReviewCapturedIdentitySchema, SDKReviewCapturedIdentitySchema()]) {
    expect(schema.safeParse(identity).success).toBe(true)
    for (const invalid of [{ ...identity, producer: { ...producer, version: 2 } }, { ...identity, producer: { ...producer, environmentId: '' } }, { ...identity, producer: { ...producer, storeId: 12 } }, { ...identity, parentIdentity: '' }, { ...identity, canonicalPath: '' }, { ...identity, fileType: 'directory' }]) expect(schema.safeParse(invalid).success).toBe(false)
  }
  for (const schema of [ReviewNegotiationSchema, SDKReviewNegotiationSchema()]) {
    expect(schema.parse({ capability: 'turn-review-v1', producer, future: true })).toEqual({ capability: 'turn-review-v1', producer })
    expect(schema.safeParse({ capability: 'turn-review-v1' }).success).toBe(true)
    expect(schema.safeParse({ capability: 'turn-review-v2', producer }).success).toBe(false)
  }
})

const restores: Array<{ mockRestore(): void }> = []
let savedApiKey: string | undefined
beforeEach(() => { savedApiKey = process.env.LOOM_API_API_KEY; process.env.LOOM_API_API_KEY = 'test-key'; setShellCapabilitiesForTests(posixSnapshot) })
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); resetCommandQueue(); resetShellCapabilitiesForTests(); if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY; else process.env.LOOM_API_API_KEY = savedApiKey })

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
test.each(['PreCompact', 'PostCompact', 'InstructionsLoaded', 'SessionStart'] as const)('headless turn tracks %s writes without a tool context', async event => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-hook-scope-')); dirs.push(cwd)
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  registerHookCallbacks({
    [event]: [{ hooks: [{ type: 'callback', callback: async () => {
      writeFileSync(join(cwd, 'hook-write.txt'), event)
      return {}
    } }] }],
  })
  const abortController = new AbortController()
  let origin!: TurnReviewBinding
  try {
    await printModule.runHeadlessReviewTurn(controller, 't', undefined, abortController.signal, async (binding, onResult) => {
      origin = binding!
      if (event === 'PreCompact') await executePreCompactHooks({ trigger: 'auto', customInstructions: null })
      else if (event === 'PostCompact') await executePostCompactHooks({ trigger: 'auto', compactSummary: 'summary' })
      else if (event === 'InstructionsLoaded') await executeInstructionsLoadedHooks(join(cwd, 'LOOM.md'), 'Project', 'nested_traversal')
      else for await (const _ of executeSessionStartHooks('compact')) { /* consume hook */ }
      abortController.abort()
      await onResult(printModule.createHeadlessErrorResult(new Error('cancelled after hook')))
    })
    expect(readFileSync(join(cwd, 'hook-write.txt'), 'utf8')).toBe(event)
    expect(origin.service.readTurn('t')!.snapshot).toMatchObject({ status: 'ready', trackingCoverage: 'partial', confirmedFileCount: 0 })
    expect(origin.service.readTurn('t')!.snapshot.reasons).toContain('untracked_hook')
  } finally { clearRegisteredHooks(); await controller.dispose() }
})

test('late context-free hook keeps its original turn and leaves no ambient binding after the turn', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-late-hook-')); dirs.push(cwd)
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  registerHookCallbacks({
    PreCompact: [{ hooks: [{ type: 'callback', callback: async () => {
      writeFileSync(join(cwd, 'late-hook.txt'), 'late write')
      return {}
    } }] }],
  })
  let resume!: () => void
  const ready = new Promise<void>(resolve => { resume = resolve })
  let pending: Promise<unknown> | undefined
  let origin!: TurnReviewBinding
  try {
    await printModule.runHeadlessReviewTurn(controller, 'old', undefined, undefined, async (binding, onResult) => {
      origin = binding!
      pending = ready.then(() => executePreCompactHooks({ trigger: 'auto', customInstructions: null }))
      await onResult(printModule.createHeadlessErrorResult(new Error('old failure')))
    })
    await printModule.runHeadlessReviewTurn(controller, 'next', undefined, undefined, async (_binding, onResult) => {
      resume()
      await pending
      await printModule.runHeadlessReviewTurn(controller, undefined, undefined, undefined, async () => {
        await executePreCompactHooks({ trigger: 'auto', customInstructions: null })
      })
      await onResult(printModule.createHeadlessErrorResult(new Error('new failure')))
    })
    expect(readFileSync(join(cwd, 'late-hook.txt'), 'utf8')).toBe('late write')
    expect(origin.service.readTurn('old')!.snapshot.reasons).toContain('untracked_hook')
    expect(origin.service.readTurn('next')!.snapshot).toMatchObject({ trackingCoverage: 'complete', confirmedFileCount: 0, reasons: [] })
    const before = origin.service.readTurn('old')
    await executePreCompactHooks({ trigger: 'auto', customInstructions: null })
    await origin.service.flush()
    expect(origin.service.readTurn('old')).toEqual(before)
  } finally { resume(); await pending; clearRegisteredHooks(); await controller.dispose() }
})

test('print control negotiates stable identity, rejects stale binding and reads exact historical bytes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-print-')); dirs.push(cwd)
  const events: unknown[] = []
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: e => events.push(e) })
  const negotiate = { subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 'session-a', bindingId: 'binding-a', cwd }
  expect(await controller.handle(negotiate)).toMatchObject({ ok: true })
  const binding = controller.beginTurn('turn-1')!
  const path = join(cwd, 'a.txt')
  binding.service.recordMutation({ ...binding.service.identifyPath(path), turnId: 'turn-1', toolUseId: 'write', before: { exists: false }, after: { exists: true, bytes: Buffer.from('\ufeffhello\r\n'), mode: 0o100644 } })
  await controller.finishTurn('turn-1', 'completed')
  const envelope = (value: unknown) => ({ owner: { kind: 'session', sessionId: 'session-a' }, bindingId: 'binding-a', requestId: 'read-1', value })
  const read = await controller.handle({ subtype: 'review_read_turn', ...envelope({ turnId: 'turn-1' }) })
  expect(read).toMatchObject({ ok: true, value: { status: 'ready' } })
  if (!read.ok) throw new Error('read failed')
  const ref = (read.value as any).ref
  const page = await controller.handle({ subtype: 'review_list_files', ...envelope({ ref }) })
  expect(page.ok).toBe(true)
  const fileId = (page as any).value.files[0].fileId
  const detail = await controller.handle({ subtype: 'review_read_detail', ...envelope({ ref, fileId }) })
  expect(detail).toMatchObject({ ok: true, value: { path: 'a.txt', afterMode: 0o100644 } })
  const d = (detail as any).value
  const chunk = await controller.handle({ subtype: 'review_read_content', ...envelope({ ref, leaseId: d.leaseId, contentId: d.after.contentId, offset: 0 }) })
  expect(Buffer.from((chunk as any).value.base64, 'base64')).toEqual(Buffer.from('\ufeffhello\r\n'))
  expect(await controller.handle({ subtype: 'review_read_turn', ...envelope({ turnId: 'turn-1' }), bindingId: 'old' })).toMatchObject({ ok: false, error: { code: 'STALE' } })
  expect(events.some((e: any) => e.type === 'turn_review_updated' && e.turnId === 'turn-1')).toBe(true)
  await controller.dispose()
  const reopened = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await reopened.handle(negotiate)
  expect(await reopened.handle({ subtype: 'review_read_turn', ...envelope({ turnId: 'turn-1' }) })).toEqual(read)
  await reopened.dispose()
})

test('background completion queues the old binding across a newer user turn, then actual ask captures the continuation Write', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-continuation-')); dirs.push(cwd)
  let state = getDefaultAppState()
  const setAppState = (update: any) => { state = update(state) }
  restores.push(spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined), spyOn(storage, 'recordTranscript').mockResolvedValue(null as never), spyOn(diskOutput, 'initTaskOutputAsSymlink').mockResolvedValue(undefined))
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const origin = controller.beginTurn('old-turn')!
  const registered = registerAsyncAgent({ agentId: 'background-origin', description: 'background', prompt: 'test', selectedAgent: { agentType: 'test' } as never, setAppState, turnReview: origin } as any) as any
  await controller.finishTurn('old-turn', 'completed')
  expect(origin.service.readTurn('old-turn')!.snapshot.status).toBe('updating')
  // Both commands are pending. The newer user message wins queue priority.
  enqueue({ mode: 'prompt', value: 'new user', uuid: '00000000-0000-0000-0000-000000000002' })
  await runAsyncAgentLifecycle({ taskId: 'background-origin', abortController: registered.abortController, makeStream: async function* () { yield createAssistantMessage({ content: 'background completed' }) }, metadata: { prompt: 'test', resolvedAgentModel: 'claude-sonnet-4-6', isBuiltInAgent: false, startTime: Date.now(), agentType: 'test', isAsync: true }, description: 'background', toolUseContext: { options: { tools: [] }, getAppState: () => state, toolUseId: 'background-tool' } as never, rootSetAppState: setAppState, agentIdForCleanup: 'background-origin', enableSummarization: false, getWorktreeResult: async () => ({}), reviewContinuation: registered.reviewContinuation })
  expect(state.tasks['background-origin']?.status).toBe('completed')
  const next = dequeue()!
  expect(next.mode).toBe('prompt')
  const frames: any[] = []
  const run = (printModule as any).runHeadlessReviewTurn
  const execute = async (command: any, turnId?: string) => run(controller, turnId, command.reviewContinuation, undefined, async (binding: any, onResult: any) => {
    let cache = new FileStateCache(100, 1024 * 1024)
    for await (const message of ask({ commands: [], prompt: command.value, cwd, tools: [], mcpClients: [], canUseTool: (async () => ({ behavior: 'allow' })) as never, getAppState: () => state, setAppState, getReadFileCache: () => cache, setReadFileCache: value => { cache = value }, turnReview: binding })) {
      if (message.type === 'result') { await onResult(message); frames.push(message) }
    }
  })
  restores.push(spyOn(inputModule, 'processUserInput').mockImplementation((async () => ({ messages: [], shouldQuery: true, allowedTools: [] })) as never), spyOn(queryModule, 'query').mockImplementation(async function* ({ toolUseContext }) {
    const id = toolUseContext.turnReview!.turnId
    await FileWriteTool.call({ file_path: join(cwd, `${id}.txt`), content: id }, toolUseContext, undefined, createAssistantMessage({ content: 'write' }))
    yield createAssistantMessage({ content: 'done' })
  }))
  try {
    await execute(next, 'new-turn')
    const continuation = dequeue()!
    expect(continuation.mode).toBe('task-notification')
    expect(continuation.reviewContinuation?.binding).toBe(origin)
    expect(JSON.stringify(state)).not.toContain('reviewContinuation')
    await execute(continuation)
    expect(origin.service.readTurn('old-turn')!.files.map(file => file.path)).toEqual(['old-turn.txt'])
    expect(origin.service.readTurn('new-turn')!.files.map(file => file.path)).toEqual(['new-turn.txt'])
    expect(origin.service.readTurn('old-turn')!.snapshot.status).toBe('ready')
    expect(frames.map(frame => frame.turnId)).toEqual(['new-turn', 'old-turn'])
  } finally { await controller.dispose() }
})

test('ask throwing produces a failed fixed snapshot and SDK error result with the same host turnId', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-ask-error-')); dirs.push(cwd)
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  let error: unknown
  try { await printModule.runHeadlessReviewTurn(controller, 'failed-turn', undefined, undefined, async binding => {
    let state = getDefaultAppState()
    for await (const _message of ask({ commands: [], prompt: 'failure', cwd, tools: [], mcpClients: [], canUseTool: (async () => ({ behavior: 'allow' })) as never, getAppState: () => state, setAppState: update => { state = update(state) }, getReadFileCache: () => { throw new Error('ask cache fixture failed') }, setReadFileCache: () => {}, turnReview: binding })) {}
  }) }
  catch (caught) { error = caught }
  const frame = (printModule as any).createHeadlessErrorResult(error)
  const session = new IcodeSession({}, { kind: 'subprocess', binaryPath: '/unused' })
  const results: any[] = []; session.on('message', message => { if (message.type === 'result') results.push(message) })
  ;(session as any).handleLine(JSON.stringify(frame))
  expect(results).toMatchObject([{ type: 'result', isError: true, turnId: 'failed-turn' }])
  expect(await controller.handle({ subtype: 'review_read_turn', owner: { kind: 'session', sessionId: 's' }, bindingId: 'b', requestId: 'r', value: { turnId: 'failed-turn' } })).toMatchObject({ ok: true, value: { status: 'ready', trackingCoverage: 'complete', confirmedFileCount: 0, reasons: [], ref: { scopeKey: expect.stringContaining('failed-turn') } } })
  await controller.dispose()
})

test.each(['suppress', 'remove', 'clear', 'foreground-completed', 'foreground-failed', 'close'] as const)('continuation releases exactly once when %s', async path => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-release-')); dirs.push(cwd)
  let state = getDefaultAppState(); const setAppState = (update: any) => { state = update(state) }
  restores.push(spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined), spyOn(diskOutput, 'initTaskOutputAsSymlink').mockResolvedValue(undefined))
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const binding = controller.beginTurn('origin')!
  const finishes: string[] = []; const finish = binding.service.finishExecution.bind(binding.service)
  restores.push(spyOn(binding.service, 'finishExecution').mockImplementation(async (turn, token, outcome) => { finishes.push(token); await finish(turn, token, outcome) }))
  const input = { agentId: 'agent', description: 'test', prompt: 'test', selectedAgent: { agentType: 'test' } as never, setAppState, turnReview: binding }
  const registration = path.startsWith('foreground') ? registerAgentForeground(input) : registerAsyncAgent(input)
  await controller.finishTurn('origin', 'completed')
  expect(binding.service.readTurn('origin')!.snapshot.status).toBe('updating')
  if (path === 'suppress') markAgentsNotified('agent', setAppState)
  if (path === 'remove' || path === 'clear') {
    enqueueAgentNotification({ taskId: 'agent', description: 'test', status: 'completed', setAppState, reviewContinuation: registration.reviewContinuation })
    if (path === 'remove') removeByFilter(command => command.mode === 'task-notification')
    else clearCommandQueue()
  }
  if (path.startsWith('foreground')) unregisterAgentForeground('agent', setAppState, path === 'foreground-failed' ? 'failed' : 'completed')
  if (path === 'close') await controller.dispose()
  await binding.service.flush(); await binding.service.flush()
  expect(binding.service.readTurn('origin')!.snapshot.status).toBe('ready')
  expect(finishes).toHaveLength(1)
  await registration.reviewContinuation?.release('completed')
  expect(finishes).toHaveLength(1)
  if (path === 'foreground-completed') expect(binding.service.readTurn('origin')!.snapshot.trackingCoverage).toBe('complete')
  await controller.dispose()
})

test('new-turn Sleep drains later messages without consuming old-turn continuation', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-sleep-')); dirs.push(cwd)
  let state = getDefaultAppState(); const setAppState = (update: any) => { state = update(state) }
  restores.push(spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined), spyOn(diskOutput, 'initTaskOutputAsSymlink').mockResolvedValue(undefined))
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const origin = controller.beginTurn('old')!
  const registration = registerAsyncAgent({ agentId: 'agent', description: 'test', prompt: 'test', selectedAgent: { agentType: 'test' } as never, setAppState, turnReview: origin })
  await controller.finishTurn('old', 'completed')
  const next = controller.beginTurn('new')!
  let calls = 0
  const modelInputs: string[] = []
  const deps: QueryDeps = {
    callModel: (async function* (input: any) {
      modelInputs.push(JSON.stringify(input.messages))
      if (++calls === 1) {
        // The new user query has already started when the old background task finishes.
        enqueueAgentNotification({ taskId: 'agent', description: 'test', status: 'completed', setAppState, reviewContinuation: registration.reviewContinuation })
      }
      yield createAssistantMessage({ content: calls === 1 ? [{ type: 'tool_use', id: 'sleep', name: 'Sleep', input: {} }] : 'finished' })
    }) as never,
    microcompact: (async messages => ({ messages })) as never, autocompact: (async () => ({ wasCompacted: false })) as never,
    uuid: () => '00000000-0000-4000-8000-000000000001',
  }
  const context = { options: { commands: [], tools: [], debug: false, mainLoopModel: 'claude-sonnet-4-6', verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [], allAgents: [] } }, abortController: new AbortController(), readFileState: new FileStateCache(10, 1024), getAppState: () => state, setAppState, setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [], turnReview: next } as never
  try {
    for await (const _message of queryModule.query({ messages: [createUserMessage({ content: 'new user' })], systemPrompt: asSystemPrompt(['test']), userContext: {}, systemContext: {}, canUseTool: (async () => ({ behavior: 'allow' })) as never, toolUseContext: context, querySource: 'sdk', deps })) {}
    expect(calls).toBe(2)
    expect(modelInputs[1]).not.toContain('<task-notification>')
    expect(getCommandQueue()).toHaveLength(1)
    expect(getCommandQueue()[0]!.reviewContinuation?.binding).toBe(origin)
    clearCommandQueue(); await origin.service.flush(); await origin.service.flush()
    expect(origin.service.readTurn('old')!.snapshot.status).toBe('ready')
  } finally { await controller.dispose() }
})

test('timeout freezes the old snapshot and discards its continuation without running new tools', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-frozen-continuation-')); dirs.push(cwd)
  let state = getDefaultAppState(); const setAppState = (update: any) => { state = update(state) }
  restores.push(spyOn(storage, 'recordQueueOperation').mockResolvedValue(undefined), spyOn(diskOutput, 'initTaskOutputAsSymlink').mockResolvedValue(undefined))
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const origin = controller.beginTurn('old')!
  const registration = registerAsyncAgent({ agentId: 'agent', description: 'test', prompt: 'test', selectedAgent: { agentType: 'test' } as never, setAppState, turnReview: origin })
  await controller.finishTurn('old', 'timeout')
  const before = origin.service.readTurn('old')!
  let called = false
  await printModule.runHeadlessReviewTurn(controller, undefined, registration.reviewContinuation, undefined, async () => { called = true })
  const after = origin.service.readTurn('old')!
  expect(called).toBe(false)
  expect(after.snapshot.ref.snapshotId).toBe(before.snapshot.ref.snapshotId)
  expect(after.snapshot.ref.revision).toBeGreaterThan(before.snapshot.ref.revision)
  expect(after.snapshot.reasons).toContain('continuation_discarded_after_terminal')
  expect(after.files).toEqual(before.files)
  await controller.dispose()
})

test('closing the control service rejects new continuation reservations during async cleanup', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-closing-reservation-')); dirs.push(cwd)
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  await controller.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd })
  const origin = controller.beginTurn('old')!
  const first = reserveReviewContinuation(origin)!
  const closing = controller.dispose()
  const late = reserveReviewContinuation(origin)
  await closing
  expect(late).toBeUndefined()
  await first.release('completed')
})

test('shared events and core mirrors accept the same wire values; all six controls survive parsing', () => {
  const ref = { scopeKey: 'scope', snapshotId: 'snapshot', revision: 1 }
  for (const [shared, core, event] of [
    [TurnReviewUpdatedSchema, SDKTurnReviewUpdatedSchema(), { type: 'turn_review_updated', sessionId: 's', bindingId: 'b', turnId: 't', revision: 1, ref }],
    [ReviewWriterStateSchema, SDKReviewWriterStateSchema(), { type: 'review_writer_state', sessionId: 's', bindingId: 'b', turnId: 't', revision: 1, ref, pendingExecutions: 1, active: true }],
  ] as const) {
    for (const value of [event, { ...event, revision: -1 }, { ...event, revision: 2 }, { ...event, bindingId: '' }, { ...event, ref: { ...ref, snapshotId: '' } }]) expect(core.safeParse(value).success).toBe(shared.safeParse(value).success)
    expect(SDKMessageSchema().safeParse(event).success).toBe(true)
  }
  const envelope = { owner: { kind: 'session', sessionId: 's' }, bindingId: 'b', requestId: 'r' }
  const requests = [
    { subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd: '/tmp' },
    { subtype: 'review_read_turn', ...envelope, value: { turnId: 't' } },
    { subtype: 'review_list_files', ...envelope, value: { ref } },
    { subtype: 'review_read_detail', ...envelope, value: { ref, fileId: 'f' } },
    { subtype: 'review_read_content', ...envelope, value: { ref, contentId: 'c', leaseId: 'l', offset: 0 } },
    { subtype: 'review_release_lease', ...envelope, value: { ref, leaseId: 'l' } },
  ]
  for (const request of requests) {
    const frame = { type: 'control_request', request_id: 'request', request }
    expect(SDKControlRequestSchema().parse(frame).request).toEqual(frame.request)
  }
  const content = { state: 'available', contentId: 'c', sha256: 'a'.repeat(64), bytes: 2 }
  const detail = { ref, fileId: 'f', rootId: 'r', path: 'a', before: { state: 'absent' }, after: content, afterMode: 0o100644, leaseId: 'l' }
  const chunk = { contentId: 'c', offset: 0, base64: 'YWE=', totalBytes: 2, nextOffset: null }
  for (const [shared, core, values] of [
    [ReviewContentSchema, SDKReviewContentSchema(), [content, { ...content, bytes: -1 }, { state: 'absent' }, { state: 'unavailable', reason: 'missing' }]],
    [ReviewFileDetailSchema, SDKReviewFileDetailSchema(), [detail, { ...detail, beforeMode: 0o644 }, { ...detail, path: '' }, { ...detail, afterMode: -1 }]],
    [ReviewContentChunkSchema, SDKReviewContentChunkSchema(), [chunk, { ...chunk, offset: -1 }, { ...chunk, contentId: '' }]],
  ] as const) for (const value of values) expect(core.safeParse(value).success).toBe(shared.safeParse(value).success)
})

test('subscription observes committed snapshots and true late background writer state, despite a throwing observer', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-atomic-')); dirs.push(cwd)
  const opened = openTurnReview({ cwd, configDir: join(cwd, 'config'), sessionId: 'session' })
  if (!opened.available) throw new Error(opened.reason)
  const service = opened.service
  const states: any[] = []
  service.subscribe(() => { throw new Error('observer failure') })
  service.subscribe(record => { expect(service.readTurn(record.turnId)?.snapshot).toEqual(record.snapshot); states.push(record); record.snapshot.ref.revision = -1 })
  service.beginTurn('turn-1'); await service.prepareExecution('turn-1', 'background', 'captured')
  await service.finishTurn('turn-1', 'completed')
  expect(states.at(-1)).toMatchObject({ active: true, pendingExecutions: 1 })
  service.beginTurn('turn-2'); await service.finishTurn('turn-2', 'completed')
  await service.finishExecution('turn-1', 'background', 'completed')
  expect(states.at(-1)).toMatchObject({ turnId: 'turn-1', active: false, pendingExecutions: 0 })
  expect(service.readTurn('turn-1')?.snapshot.ref.revision).toBeGreaterThan(0)
  await service.dispose()
})

test('control rejects wrong owners, stale revisions, invalid cursors and unsupported daemon capability', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-boundary-')); dirs.push(cwd)
  const controller = new TurnReviewControl({ cwd, configDir: join(cwd, 'data'), emit: () => {} })
  const request = { subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 's', bindingId: 'b', cwd }
  expect(await new TurnReviewControl({ cwd, configDir: cwd, emit: () => {}, unsupported: true }).handle(request)).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED' } })
  await controller.handle(request)
  const binding = controller.beginTurn('t')!
  for (let i = 0; i < 201; i++) binding.service.recordMutation({ ...binding.service.identifyPath(join(cwd, `${i}.txt`)), turnId: 't', toolUseId: `${i}`, before: { exists: false }, after: { exists: true, bytes: Buffer.from('a'), mode: 0o100644 } })
  await controller.finishTurn('t', 'completed')
  const ref = binding.service.readTurn('t')!.snapshot.ref
  const envelope = (value: unknown) => ({ owner: { kind: 'session', sessionId: 's' }, bindingId: 'b', requestId: 'r', value })
  const first = await controller.handle({ subtype: 'review_list_files', ...envelope({ ref }) })
  expect((first as any).value.files).toHaveLength(200)
  const second = await controller.handle({ subtype: 'review_list_files', ...envelope({ ref, cursor: (first as any).value.nextCursor }) })
  expect((second as any).value.files).toHaveLength(1)
  expect(await controller.handle({ subtype: 'review_list_files', ...envelope({ ref: { ...ref, revision: 0 } }) })).toMatchObject({ ok: false, error: { code: 'STALE' } })
  expect(await controller.handle({ subtype: 'review_list_files', ...envelope({ ref }), owner: { kind: 'session', sessionId: 'other' } })).toMatchObject({ ok: false, error: { code: 'DENIED' } })
  expect(await controller.handle({ subtype: 'review_list_files', ...envelope({ ref, cursor: { ref, cursorId: 'unknown' } }) })).toMatchObject({ ok: false, error: { code: 'STALE' } })
  controller.beginTurn('timed-out')
  const timeoutStates: any[] = []
  binding.service.subscribe(record => timeoutStates.push(record))
  await binding.service.prepareExecution('timed-out', 'late-task', 'captured')
  await controller.finishActive('timeout')
  expect(binding.service.readTurn('timed-out')).toMatchObject({ outcome: 'timeout', snapshot: { status: 'ready', reasons: ['timeout'] } })
  expect(timeoutStates.at(-1)).toMatchObject({ active: true, pendingExecutions: 1 })
  await controller.dispose()
})
