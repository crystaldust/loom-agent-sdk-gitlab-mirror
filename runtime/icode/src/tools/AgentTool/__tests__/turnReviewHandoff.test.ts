import '../AgentTool.js'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentTool } from '../AgentTool.js'
import { FileWriteTool } from '../../FileWriteTool/FileWriteTool.js'
import type { ToolUseContext } from '../../../Tool.js'
import { getDefaultAppState } from '../../../state/AppStateStore.js'
import { createFileStateCacheWithSizeLimit } from '../../../utils/fileStateCache.js'
import { createAssistantMessage } from '../../../utils/messages.js'
import { openTurnReview } from '../../../services/turnReview/service.js'
import * as queryModule from '../../../query.js'
import * as contextModule from '../../../context.js'
import * as prompts from '../../../constants/prompts.js'
import * as hooks from '../../../utils/hooks.js'
import * as storage from '../../../utils/sessionStorage.js'
import * as tasks from '../../../tasks/LocalAgentTask/LocalAgentTask.js'
import * as fork from '../forkSubagent.js'
import * as toolsModule from '../../../tools.js'

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore() })
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }

test.each(['completed', 'failed', 'cancelled'] as const)('actual AgentTool handoff retains the parent turn through delayed iterator.return: %s', async outcome => {
  const root = mkdtempSync(join(tmpdir(), 'review-handoff-'))
  const opened = openTurnReview({ sessionId: 'handoff', cwd: root, configDir: root })
  if (opened.available === false) throw new Error(opened.reason)
  const service = opened.service
  service.beginTurn('parent')
  const background = gate(), oldReturn = gate(), newStarted = gate(), newFinish = gate(), notified = gate(), released = gate()
  const taskAbort = new AbortController()
  const releases: string[] = []
  const finishExecution = service.finishExecution.bind(service)
  spies.push(spyOn(service, 'finishExecution').mockImplementation(async (turn, token, result) => {
    releases.push(token)
    await finishExecution(turn, token, result)
    if (service.readTurn('parent')?.snapshot.status === 'ready') released.resolve()
  }))
  let appState = getDefaultAppState()
  const definition = { agentType: 'handoff-test', model: 'inherit', source: 'built-in', getSystemPrompt: () => 'test' }
  const ctx = {
    options: { commands: [], debug: false, mainLoopModel: 'claude-sonnet-5', tools: [], verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [definition], allAgents: [definition] } },
    abortController: new AbortController(), readFileState: createFileStateCacheWithSizeLimit(10), getAppState: () => appState, setAppState: update => { appState = update(appState) }, setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [], turnReview: { service, turnId: 'parent' }, toolUseId: 'parent-agent-tool',
  } as unknown as ToolUseContext
  spies.push(
    spyOn(fork, 'isForkSubagentEnabled').mockReturnValue(false),
    spyOn(toolsModule, 'assembleToolPool').mockReturnValue([]),
    spyOn(prompts, 'enhanceSystemPromptWithEnvDetails').mockResolvedValue(['test']),
    spyOn(contextModule, 'getUserContext').mockResolvedValue({}),
    spyOn(contextModule, 'getSystemContext').mockResolvedValue({}),
    spyOn(hooks, 'executeSubagentStartHooks').mockImplementation(async function* () {}),
    spyOn(storage, 'recordSidechainTranscript').mockImplementation(async () => {}),
    spyOn(storage, 'writeAgentMetadata').mockImplementation(async () => {}),
    spyOn(tasks, 'registerAgentForeground').mockImplementation(({ agentId, setAppState }) => {
      setAppState(previous => ({ ...previous, tasks: { ...previous.tasks, [agentId]: { type: 'local_agent', status: 'running', isBackgrounded: true, abortController: taskAbort } as never } }))
      return { taskId: agentId, backgroundSignal: background.promise }
    }),
    spyOn(tasks, 'enqueueAgentNotification').mockImplementation(() => { notified.resolve() }),
    spyOn(tasks, 'completeAgentTask').mockImplementation(() => {}),
    spyOn(tasks, 'failAgentTask').mockImplementation(() => {}),
    spyOn(tasks, 'killAsyncAgent').mockImplementation(() => {}),
  )
  let queries = 0
  spies.push(spyOn(queryModule, 'query').mockImplementation(async function* ({ toolUseContext }) {
    if (++queries === 1) {
      background.resolve()
      await oldReturn.promise
      yield createAssistantMessage({ content: 'foreground yielded' })
      return
    }
    newStarted.resolve()
    await newFinish.promise
    await FileWriteTool.call({ file_path: join(root, 'background.txt'), content: 'background bytes' }, toolUseContext, undefined, createAssistantMessage({ content: 'write' }))
    if (outcome === 'failed') throw new Error('controlled background failure')
    if (outcome === 'cancelled') taskAbort.abort()
    yield createAssistantMessage({ content: 'background finished' })
  }))
  try {
    const result = await AgentTool.call({ prompt: 'test', description: 'handoff', subagent_type: definition.agentType }, ctx, (async () => ({ behavior: 'allow' })) as never, createAssistantMessage({ content: 'agent' }))
    expect(result.data.status).toBe('async_launched')
    await service.finishTurn('parent', 'completed')
    expect(service.readTurn('parent')!.snapshot.status).toBe('updating')
    oldReturn.resolve()
    await newStarted.promise
    expect(service.readTurn('parent')!.snapshot.status).toBe('updating')
    service.beginTurn('next')
    newFinish.resolve()
    await notified.promise
    await released.promise
    await service.flush()
    expect(service.readTurn('parent')!.snapshot.confirmedFileCount).toBe(1)
    expect(service.readTurn('next')!.files).toHaveLength(0)
    expect(service.readTurn('parent')!.snapshot.reasons).not.toContain('execution_after_freeze')
    if (outcome === 'completed') {
      expect(service.readTurn('parent')!.snapshot.trackingCoverage).toBe('complete')
      expect(service.readTurn('parent')!.snapshot.totals).toEqual({ additions: 1, deletions: 0 })
    } else {
      expect(service.readTurn('parent')!.snapshot.trackingCoverage).toBe('partial')
      expect(service.readTurn('parent')!.snapshot.reasons).toContain(`tool_${outcome}`)
    }
    expect(new Set(releases).size).toBe(releases.length)
  } finally {
    oldReturn.resolve(); newFinish.resolve()
    await notified.promise
    await released.promise
    await service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
