import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

import { ensureBootstrapMacro } from './bootstrapMacro.js'
import { QueryEngine } from './QueryEngine.js'
import { getDefaultAppState, type AppState } from './state/AppStateStore.js'
import type { Command } from './types/command.js'
import type { Message } from './types/message.js'
import { FileStateCache } from './utils/fileStateCache.js'
import {
  createCompactBoundaryMessage,
  createUserMessage,
} from './utils/messages.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './utils/shell/shellCapabilities.js'
import { posixSnapshot } from './utils/shell/shellCapabilities.testFixtures.js'

ensureBootstrapMacro()

let savedApiKey: string | undefined

beforeEach(() => {
  savedApiKey = process.env.LOOM_API_API_KEY
  process.env.LOOM_API_API_KEY = 'test-key'
  setShellCapabilitiesForTests(posixSnapshot)
})

afterEach(() => {
  resetShellCapabilitiesForTests()
  if (savedApiKey === undefined) {
    delete process.env.LOOM_API_API_KEY
  } else {
    process.env.LOOM_API_API_KEY = savedApiKey
  }
})

function makeCompactCommand(): Command {
  return {
    type: 'local',
    name: 'compact',
    description: 'test compact',
    supportsNonInteractive: true,
    load: async () => ({
      call: async () => ({
        type: 'compact',
        displayText: 'Compacted',
        compactionResult: {
          boundaryMarker: createCompactBoundaryMessage('manual', 90_000),
          summaryMessages: [
            createUserMessage({
              content: 'Summary after compaction.',
              isCompactSummary: true,
            }),
          ],
          attachments: [],
          hookResults: [],
          preCompactTokenCount: 90_000,
        },
      }),
    }),
  }
}

function makeEngine(initialMessages: Message[]): QueryEngine {
  let appState: AppState = getDefaultAppState()
  return new QueryEngine({
    cwd: process.cwd(),
    tools: [],
    commands: [makeCompactCommand()],
    mcpClients: [],
    agents: [],
    canUseTool: (async () => ({ behavior: 'allow' })) as never,
    getAppState: () => appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    initialMessages,
    readFileCache: new FileStateCache(100, 1024 * 1024),
    replayUserMessages: true,
  })
}

describe('QueryEngine manual compact token usage', () => {
  it('emits a post-compact token_usage snapshot for slash-only /compact turns', async () => {
    const engine = makeEngine([
      createUserMessage({
        content: 'A long conversation happened before compact.',
      }),
    ])

    const output = []
    for await (const message of engine.submitMessage('/compact')) {
      output.push(message)
    }

    const usage = output.find(message => message.type === 'token_usage')

    expect(usage).toBeDefined()
    expect(usage?.type).toBe('token_usage')
    if (usage?.type === 'token_usage') {
      // 扁平形状（顶层 current/threshold）：SDK messageNormalizer 与 AppServerNormalizer
      // 都只读顶层字段，嵌套 {type,data} 会被归一成 current=0（QueryEngine emit 处注释）
      expect(usage.data).toBeUndefined()
      // compact 后无 model call 跟随：纯 context 刷新，不得被 timing 当 ModelCall 起点
      expect(usage.phase).toBe('turn_end')
      expect(usage.current).toBeGreaterThan(0)
      expect(usage.current).toBeLessThan(90_000)
      expect(usage.threshold).toBeGreaterThan(usage.current as number)
    }
  })

  it('splices pre-compaction messages from mutableMessages on manual /compact so post-turn estimation drops', async () => {
    const preUser = createUserMessage({ content: 'Pre-compact user prompt' })
    const preAssistant = {
      type: 'assistant',
      uuid: '00000000-0000-4000-8000-000000000001',
      timestamp: new Date().toISOString(),
      message: {
        id: 'msg-pre-compact',
        role: 'assistant',
        model: 'claude-sonnet-4-20250514',
        content: [{ type: 'text', text: 'Huge pre-compact reply' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 85_000,
          output_tokens: 5_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    } as unknown as Message
    const mutable: Message[] = [preUser, preAssistant]
    const engine = makeEngine(mutable)

    for await (const _ of engine.submitMessage('/compact')) {
      // drain
    }

    const postMessages = engine.getMessages()
    expect(postMessages[0]?.type).toBe('system')
    expect(postMessages.some(m => m.uuid === preAssistant.uuid)).toBe(false)
  })

  it('keeps post-compact timestamps monotonic and does not classify completed /compact as interrupted on resume', async () => {
    const { buildPostCompactMessages } = await import('./services/compact/compact.js')
    const { deserializeMessagesWithInterruptDetection } = await import('./utils/conversationRecovery.js')

    const now = Date.now()
    const boundaryMarker = createCompactBoundaryMessage('manual', 50_000)
    const summary = createUserMessage({
      content: 'Post-compact summary.',
      isCompactSummary: true,
      timestamp: new Date(now).toISOString(),
    })
    const commandMsg = createUserMessage({
      content: '<command-name>/compact</command-name>',
      timestamp: new Date(now + 10).toISOString(),
    })
    const stdoutMsg = createUserMessage({
      content: '<local-command-stdout>Compacted</local-command-stdout>',
      timestamp: new Date(now + 100).toISOString(),
    })
    const attachmentMsg = {
      type: 'attachment',
      uuid: '00000000-0000-4000-8000-000000000099',
      timestamp: new Date(now + 5).toISOString(),
      attachment: { type: 'file', filename: 'notes.md', content: 'hello' },
    } as unknown as Message

    const built = buildPostCompactMessages({
      boundaryMarker,
      summaryMessages: [summary],
      messagesToKeep: [commandMsg, stdoutMsg],
      attachments: [attachmentMsg],
      hookResults: [],
    })

    const tsList = built.map(m => ('timestamp' in m && typeof m.timestamp === 'string' ? Date.parse(m.timestamp) : 0))
    for (let i = 1; i < tsList.length; i++) {
      expect(tsList[i]!).toBeGreaterThan(tsList[i - 1]!)
    }

    const resumed = deserializeMessagesWithInterruptDetection(built)
    expect(resumed.turnInterruptionState.kind).toBe('none')
    expect(
      resumed.messages.some(m => JSON.stringify(m).includes('Continue from where you left off.')),
    ).toBe(false)
  })
})
