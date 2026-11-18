import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import * as growthbookModule from '../analytics/growthbook.js'
import * as claudeModule from '../api/claude.js'
import type { QueryDeps } from '../../query/deps.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import type { ToolUseContext } from '../../Tool.js'
import { FileStateCache } from '../../utils/fileStateCache.js'
import { createUserMessage } from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { compactConversation } from './compact.js'

let growthbookSpy: ReturnType<typeof spyOn> | undefined
let querySpy: ReturnType<typeof spyOn> | undefined

afterEach(() => {
  growthbookSpy?.mockRestore()
  querySpy?.mockRestore()
  growthbookSpy = undefined
  querySpy = undefined
})

function createContext(): ToolUseContext {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      tools: [],
      debug: false,
      mainLoopModel: 'claude-sonnet-5',
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
      identitySystemPrompt: 'LOOM_ID',
    },
    abortController: new AbortController(),
    readFileState: new FileStateCache(10, 1024),
    getAppState: () => appState,
    setAppState: update => {
      appState = update(appState)
    },
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
  }
}

describe('compact fallback identity system prompt', () => {
  it('keeps identity last when cache sharing is disabled', async () => {
    growthbookSpy = spyOn(
      growthbookModule,
      'getFeatureValue_CACHED_MAY_BE_STALE',
    ).mockImplementation((key: string, fallback: unknown) =>
      key === 'tengu_compact_cache_prefix' ? false : fallback,
    )
    let seenSystemPrompt: string[] | undefined
    let seenIdentityOption: string | undefined
    querySpy = spyOn(claudeModule, 'queryModelWithStreaming').mockImplementation(
      (async function* ({
        systemPrompt,
        options,
      }: {
        systemPrompt: string[]
        options: { identitySystemPrompt?: string }
      }) {
        seenSystemPrompt = [...systemPrompt]
        seenIdentityOption = options.identitySystemPrompt
        throw new Error('stop after compact request capture')
      }) as QueryDeps['callModel'],
    )
    const context = createContext()
    const messages = [createUserMessage({ content: 'conversation to summarize' })]

    await expect(
      compactConversation(
        messages,
        context,
        {
          systemPrompt: asSystemPrompt(['MAIN', 'LOOM_ID']),
          userContext: {},
          systemContext: {},
          toolUseContext: context,
          forkContextMessages: messages,
        },
        false,
        undefined,
        true,
      ),
    ).rejects.toThrow('stop after compact request capture')
    expect(seenSystemPrompt).toEqual([
      'You are a helpful AI assistant tasked with summarizing conversations.',
      'LOOM_ID',
    ])
    expect(seenIdentityOption).toBe('LOOM_ID')
  })
})
