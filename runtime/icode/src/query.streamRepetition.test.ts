import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { query } from './query.js'
import type { QueryDeps } from './query/deps.js'
import * as stopHooks from './query/stopHooks.js'
import { getDefaultAppState } from './state/AppStateStore.js'
import type { ToolUseContext } from './Tool.js'
import { FileStateCache } from './utils/fileStateCache.js'
import { createAssistantMessage, createUserMessage } from './utils/messages.js'
import { asSystemPrompt } from './utils/systemPromptType.js'
import { getAssistantMessageFromError } from './services/api/errors.js'
import { StreamRepetitionError } from './services/api/repetitionGuard.js'

const originalSimple = process.env.LOOM_SIMPLE
afterEach(() => {
  if (originalSimple === undefined) delete process.env.LOOM_SIMPLE
  else process.env.LOOM_SIMPLE = originalSimple
})

describe('stream repetition recovery budget', () => {
  it('ends after exhausted model retries without extra compaction or stop-hook continuation', async () => {
    process.env.LOOM_SIMPLE = '1'
    let appState = getDefaultAppState()
    const context: ToolUseContext = {
      options: {
        commands: [], tools: [], debug: false, mainLoopModel: 'claude-sonnet-4-5',
        verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [],
        mcpResources: {}, isNonInteractiveSession: true,
        agentDefinitions: { activeAgents: [], allAgents: [] },
      },
      abortController: new AbortController(), readFileState: new FileStateCache(10, 1024),
      getAppState: () => appState, setAppState: update => { appState = update(appState) },
      setInProgressToolUseIDs: () => {}, setResponseLength: () => {},
      updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [],
    }
    let calls = 0
    let compactions = 0
    const deps: QueryDeps = {
      callModel: async function* () {
        calls++
        yield getAssistantMessageFromError(new StreamRepetitionError('text', {
          kind: 'tandem', period: 2, repeats: 2048, totalLen: 4096, sample: '检查',
        }), { model: 'claude-sonnet-4-5' })
      },
      microcompact: async messages => ({ messages }),
      autocompact: async () => { compactions++; return { wasCompacted: false } },
      uuid: () => '00000000-0000-4000-8000-000000000001',
    }
    const hooks = spyOn(stopHooks, 'handleStopHooks')
    try {
      const frames = []
      for await (const frame of query({
        messages: [createUserMessage({ content: 'continue' }), createAssistantMessage({ content: 'prior work' })],
        systemPrompt: asSystemPrompt(['test']), userContext: {}, systemContext: {},
        canUseTool: (async (_tool, input) => ({ behavior: 'allow', updatedInput: input })) as never,
        toolUseContext: context, querySource: 'sdk', deps,
      })) frames.push(frame)
      expect(calls).toBe(1)
      // Only the normal pre-request compaction check, never a repetition-specific recovery.
      expect(compactions).toBe(1)
      expect(hooks).not.toHaveBeenCalled()
      expect(frames.some(frame => frame.type === 'assistant' && frame.isApiErrorMessage)).toBe(true)
      expect(JSON.stringify(frames)).toContain('stream_repetition_loop')
    } finally {
      hooks.mockRestore()
    }
  })
})
