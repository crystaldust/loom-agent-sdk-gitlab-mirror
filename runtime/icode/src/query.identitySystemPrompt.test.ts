import { describe, expect, it } from 'bun:test'
import { query } from './query.js'
import type { QueryDeps } from './query/deps.js'
import { getDefaultAppState } from './state/AppStateStore.js'
import type { ToolUseContext } from './Tool.js'
import { FileStateCache } from './utils/fileStateCache.js'
import { createAssistantMessage, createUserMessage } from './utils/messages.js'
import { asSystemPrompt } from './utils/systemPromptType.js'

function createContext(identitySystemPrompt: string): ToolUseContext {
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
      identitySystemPrompt,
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

describe('query identity system prompt boundary', () => {
  it('keeps identity after repository-controlled system context at the final model call', async () => {
    const seenSystemPrompts: string[][] = []
    const seenIdentityOptions: Array<string | undefined> = []
    const deps: QueryDeps = {
      callModel: (async function* ({
        systemPrompt,
        options,
      }: {
        systemPrompt: string[]
        options: { identitySystemPrompt?: string }
      }) {
        seenSystemPrompts.push([...systemPrompt])
        seenIdentityOptions.push(options.identitySystemPrompt)
        yield createAssistantMessage({ content: 'done' })
      }) as QueryDeps['callModel'],
      microcompact: (async messages => ({ messages })) as QueryDeps['microcompact'],
      autocompact: (async () => ({
        wasCompacted: false,
      })) as QueryDeps['autocompact'],
      uuid: () => '00000000-0000-4000-8000-000000000001',
    }
    const context = createContext('LOOM_ID')

    for await (const _message of query({
      messages: [createUserMessage({ content: 'who are you' })],
      systemPrompt: asSystemPrompt(['BASE', 'LOOM_ID']),
      userContext: {},
      systemContext: { gitStatus: 'CONFLICTING_REPOSITORY_TEXT' },
      canUseTool: (async (_tool, input) => ({
        behavior: 'allow',
        updatedInput: input,
      })) as never,
      toolUseContext: context,
      querySource: 'user',
      deps,
    })) {
      // drain the real query loop
    }

    expect(seenSystemPrompts[0]).toEqual([
      'BASE',
      'gitStatus: CONFLICTING_REPOSITORY_TEXT',
      'LOOM_ID',
    ])
    expect(seenIdentityOptions[0]).toBe('LOOM_ID')
  })
})
