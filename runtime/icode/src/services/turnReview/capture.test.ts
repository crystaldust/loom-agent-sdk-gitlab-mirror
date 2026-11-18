import { afterEach, expect, test, spyOn } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileWriteTool } from '../../tools/FileWriteTool/FileWriteTool.js'
import { FileEditTool } from '../../tools/FileEditTool/FileEditTool.js'
import { NotebookEditTool } from '../../tools/NotebookEditTool/NotebookEditTool.js'
import { createSubagentContext, runForkedAgent } from '../../utils/forkedAgent.js'
import { runAgent } from '../../tools/AgentTool/runAgent.js'
import * as queryModule from '../../query.js'
import * as sessionStorage from '../../utils/sessionStorage.js'
import * as hooks from '../../utils/hooks.js'
import * as debug from '../../utils/debug.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { createAssistantMessage } from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { writeTextContent } from '../../utils/file.js'
import type { ToolUseContext } from '../../Tool.js'
import { openTurnReview } from './service.js'
import { beginReviewCapture, completeReviewCapture, failReviewCapture } from './capture.js'
import type { TurnReviewService } from './types.js'

const roots: string[] = []
const services: TurnReviewService[] = []
afterEach(async () => { for (const s of services.splice(0)) await s.dispose(); for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'review-writer-')); roots.push(root)
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (opened.available === false) throw new Error(opened.reason)
  const service = opened.service; services.push(service); service.beginTurn('t')
  const ctx = {
    options: { commands: [], debug: false, mainLoopModel: 'test', tools: [], verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [], allAgents: [] } },
    abortController: new AbortController(), readFileState: createFileStateCacheWithSizeLimit(10), getAppState: () => ({}), setAppState: () => {}, setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [], turnReview: { service, turnId: 't' }, toolUseId: 'writer',
  } as unknown as ToolUseContext
  return { root, service, ctx }
}
const parent = { uuid: 'a0000000-0000-0000-0000-000000000001' } as Parameters<typeof FileWriteTool.call>[3]
test.each([false, true])('capture and diagnostic failures preserve the real Write result, including failed gap recording: %s', async gapFails => {
  const { root, service, ctx } = fixture()
  const path = join(root, 'written.txt')
  const identity = spyOn(service, 'identifyPath').mockImplementation(() => { throw new Error('identity unavailable') })
  const log = debug.logForDebugging
  const diagnostic = spyOn(debug, 'logForDebugging').mockImplementation((message, options) => {
    if (message.startsWith('Turn review ')) throw new Error('debug disk full')
    log(message, options)
  })
  const gap = gapFails ? spyOn(service, 'markGap').mockImplementation(() => { throw new Error('gap unavailable') }) : undefined
  try {
    await FileWriteTool.call({ file_path: path, content: 'authorized write' }, ctx, undefined, parent)
    expect(readFileSync(path, 'utf8')).toBe('authorized write')
    await service.finishTurn('t', 'completed')
    if (!gapFails) expect(service.readTurn('t')!.snapshot.trackingCoverage).toBe('partial')
  } finally { identity.mockRestore(); diagnostic.mockRestore(); gap?.mockRestore() }
})
test('real Edit and Write writers capture original bytes and immediate writer bytes', async () => {
  const { root, service, ctx } = fixture()
  const path = join(root, 'a.txt')
  const original = Buffer.from([0xef, 0xbb, 0xbf, 0x41, 0x0d, 0x0a])
  writeFileSync(path, original)
  ctx.readFileState.set(path, { content: '\ufeffA\n', timestamp: Date.now() + 10000, offset: undefined, limit: undefined })
  await FileEditTool.call({ file_path: path, old_string: 'A', new_string: 'B', replace_all: false }, ctx, undefined, parent)
  await FileWriteTool.call({ file_path: path, content: 'final\r\n' }, ctx, undefined, parent)
  writeFileSync(path, 'external-before-flush')
  await service.finishTurn('t', 'completed')
  const turn = service.readTurn('t')!
  expect(turn.snapshot.confirmedFileCount).toBe(1)
  const detail = service.readDetail('t', turn.files[0]!.fileId)
  if (detail.before.state !== 'available' || detail.after.state !== 'available') throw new Error('missing content')
  expect(Buffer.compare(Buffer.from(service.readChunk(detail.leaseId, detail.before.contentId, 0).base64, 'base64'), original)).toBe(0)
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0).base64, 'base64').toString()).toBe('final\r\n')
})
test('Notebook writer and nested child context retain root turn binding', async () => {
  const { root, service, ctx } = fixture()
  const child = createSubagentContext(createSubagentContext(ctx))
  expect(child.turnReview).toBe(ctx.turnReview)
  const path = join(root, 'a.ipynb')
  const text = JSON.stringify({ cells: [{ id: 'c', cell_type: 'code', metadata: {}, source: ['old'], outputs: [], execution_count: null }], metadata: { kernelspec: { language: 'python' } }, nbformat: 4, nbformat_minor: 5 })
  writeFileSync(path, text)
  child.readFileState.set(path, { content: text, timestamp: Date.now() + 10000, offset: undefined, limit: undefined })
  await NotebookEditTool.call({ notebook_path: path, cell_id: 'c', new_source: 'new', edit_mode: 'replace' }, child, undefined, parent)
  const actual = readFileSync(path)
  await service.finishTurn('t', 'completed')
  const turn = service.readTurn('t')!
  expect(turn.snapshot.confirmedFileCount).toBe(1)
  const detail = service.readDetail('t', turn.files[0]!.fileId)
  if (detail.after.state !== 'available') throw new Error('missing notebook bytes')
  expect(Buffer.compare(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0).base64, 'base64'), actual)).toBe(0)
})
test('writer returns encoded CRLF bytes; missing raw baseline and failed partial write stay unknown', async () => {
  const { root, service, ctx } = fixture()
  const path = join(root, 'a')
  const bytes = writeTextContent(path, 'A\r\nB\n', 'utf16le', 'CRLF')
  expect(Buffer.compare(Buffer.from(bytes), readFileSync(path))).toBe(0)
  const missing = beginReviewCapture(ctx.turnReview, path, 'missing', true, undefined)
  const written = writeTextContent(path, 'next', 'utf8', 'LF')
  completeReviewCapture(missing, written)
  const partial = join(root, 'partial')
  const capture = beginReviewCapture(ctx.turnReview, partial, 'failed', false, undefined)
  writeFileSync(partial, 'partial output')
  failReviewCapture(capture)
  await service.finishTurn('t', 'failed')
  expect(service.readTurn('t')!.snapshot.pendingFileCount).toBe(2)
})
test('real fork lifecycle keeps parent updating between child tools and releases on cancellation', async () => {
  const { root, service, ctx } = fixture()
  let arrived!: () => void, proceed!: () => void
  const reached = new Promise<void>(resolve => { arrived = resolve })
  const resume = new Promise<void>(resolve => { proceed = resolve })
  const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* ({ toolUseContext }) {
    await FileWriteTool.call({ file_path: join(root, 'first'), content: 'first' }, toolUseContext, undefined, parent)
    arrived()
    await resume
    await FileWriteTool.call({ file_path: join(root, 'second'), content: 'second' }, toolUseContext, undefined, parent)
    toolUseContext.abortController.abort()
    yield createAssistantMessage({ content: 'done' })
  })
  try {
    const fork = runForkedAgent({ promptMessages: [], cacheSafeParams: { toolUseContext: ctx, systemPrompt: asSystemPrompt([]), userContext: {}, systemContext: {}, forkContextMessages: [] }, canUseTool: undefined as never, querySource: 'agent:test' as never, forkLabel: 'test', skipTranscript: true })
    await reached
    await service.finishTurn('t', 'completed')
    expect(service.readTurn('t')!.snapshot.status).toBe('updating')
    service.beginTurn('next')
    proceed()
    await fork
    expect(service.readTurn('t')!.snapshot.status).toBe('ready')
    expect(service.readTurn('t')!.snapshot.confirmedFileCount).toBe(2)
    expect(service.readTurn('t')!.snapshot.reasons).toContain('tool_cancelled')
    expect(service.readTurn('next')!.files).toHaveLength(0)
  } finally { proceed(); querySpy.mockRestore() }
})
test('real runAgent generator.return releases its lifecycle reservation', async () => {
  const { service, ctx } = fixture()
  let appState = getDefaultAppState()
  ctx.getAppState = () => appState
  ctx.setAppState = update => { appState = update(appState) }
  ctx.options.mainLoopModel = 'claude-sonnet-5'
  const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* () {
    yield createAssistantMessage({ content: 'one' })
    yield createAssistantMessage({ content: 'two' })
  })
  const transcriptSpy = spyOn(sessionStorage, 'recordSidechainTranscript').mockImplementation(async () => {})
  const metadataSpy = spyOn(sessionStorage, 'writeAgentMetadata').mockImplementation(async () => {})
  const hooksSpy = spyOn(hooks, 'executeSubagentStartHooks').mockImplementation(async function* () {})
  try {
    const stream = runAgent({ agentDefinition: { agentType: 'test', model: 'inherit', source: 'built-in', getSystemPrompt: () => 'test' } as never, promptMessages: [], toolUseContext: ctx, canUseTool: undefined as never, isAsync: true, querySource: 'agent:test' as never, availableTools: [], useExactTools: true, override: { userContext: {}, systemContext: {}, systemPrompt: asSystemPrompt(['test']) } })
    expect((await stream.next()).done).toBe(false)
    await service.finishTurn('t', 'completed')
    expect(service.readTurn('t')!.snapshot.status).toBe('updating')
    await stream.return()
    expect(service.readTurn('t')!.snapshot.status).toBe('ready')
    expect(service.readTurn('t')!.snapshot.reasons).toContain('tool_cancelled')
  } finally { querySpy.mockRestore(); transcriptSpy.mockRestore(); metadataSpy.mockRestore(); hooksSpy.mockRestore() }
})
test('runAgent initialization error releases reservation and preserves the original failure', async () => {
  const { service, ctx } = fixture()
  const failure = new Error('fixture initialization failure')
  ctx.getAppState = () => { throw failure }
  const stream = runAgent({ agentDefinition: {} as never, promptMessages: [], toolUseContext: ctx, canUseTool: undefined as never, isAsync: true, querySource: 'agent:test' as never, availableTools: [] })
  await expect(stream.next()).rejects.toBe(failure)
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.snapshot.status).toBe('ready')
  expect(service.readTurn('t')!.snapshot.reasons).toContain('tool_failed')
})
