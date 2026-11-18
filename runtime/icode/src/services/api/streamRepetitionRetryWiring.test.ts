import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import * as growthbookModule from '../analytics/growthbook.js'
import * as claudeModule from './claude.js'
import { streamRepetitionNotice } from './errorNotice.js'
import {
  classifyAPIError,
  getAssistantMessageFromError,
  isStreamRepetitionMessage,
} from './errors.js'
import {
  STREAM_REPETITION_ERROR_MESSAGE,
  StreamRepetitionError,
} from './repetitionGuard.js'
import type { QueryDeps } from '../../query/deps.js'
import {
  compactConversation,
  partialCompactConversation,
} from '../compact/compact.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import type { ToolUseContext } from '../../Tool.js'
import { FileStateCache } from '../../utils/fileStateCache.js'
import {
  createUserMessage,
  normalizeMessagesForAPI,
} from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'

const API_DIR = import.meta.dir

let growthbookSpy: ReturnType<typeof spyOn> | undefined
let querySpy: ReturnType<typeof spyOn> | undefined

afterEach(() => {
  growthbookSpy?.mockRestore()
  querySpy?.mockRestore()
  growthbookSpy = undefined
  querySpy = undefined
})

function createTestContext(): ToolUseContext {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      tools: [],
      debug: false,
      mainLoopModel: 'claude-sonnet-4-5',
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

describe('stream repetition 实时阻断与流式重发（claude.ts 接线）', () => {
  const src = readFileSync(join(API_DIR, 'claude.ts'), 'utf-8')

  it('在 content_block_delta 实时检测重复死循环并掐流抛 StreamRepetitionError', () => {
    expect(src).toContain('new StreamRepetitionTracker(options.getEditFileContent)')
    expect(src).toContain('repetitionTracker.check(')
    expect(src).toContain('throw new StreamRepetitionError(')
    expect(src).toContain('repetitionHit.totalLen')
  })

  it('把 streamRepetition 接入 pickStreamRetryBudget 与 shouldRetryStreamAfterWatchdog', () => {
    expect(src).toContain(
      'const streamRepetition = isStreamRepetitionApiError(streamingError)',
    )
    const budgetIdx = src.indexOf('pickStreamRetryBudget({')
    expect(budgetIdx).toBeGreaterThan(-1)
    const budgetArgs = src.slice(budgetIdx, src.indexOf('})', budgetIdx))
    expect(budgetArgs).toContain('streamRepetition')
    expect(budgetArgs).toContain('repetitionRetriesLeft')

    const guardIdx = src.indexOf('shouldRetryStreamAfterWatchdog({')
    expect(guardIdx).toBeGreaterThan(-1)
    const guardArgs = src.slice(guardIdx, src.indexOf('})', guardIdx))
    expect(guardArgs).toContain('streamRepetition')
  })

  it('预算耗尽（含重发预算设为 0）后绝不回落非流式，且在已有先序块时调用 onStreamingFallback 清理孤儿消息', () => {
    const idx = src.indexOf('const disableFallback =')
    expect(idx).toBeGreaterThan(-1)
    const expr = src.slice(idx, src.indexOf('\n\n', idx))
    expect(expr).toContain('streamRepetition ||')

    const fallbackBlockIdx = src.indexOf('if (disableFallback) {', idx)
    expect(fallbackBlockIdx).toBeGreaterThan(-1)
    const fallbackBlock = src.slice(
      fallbackBlockIdx,
      src.indexOf('throw streamingError', fallbackBlockIdx),
    )
    expect(fallbackBlock).toContain('streamRepetition')
    expect(fallbackBlock).toContain('newMessages.length > 0')
    expect(fallbackBlock).toContain('options.onStreamingFallback()')
  })
})

describe('errors.ts / errorNotice.ts / compact.ts / autoCompact.ts / messages.ts 行为验证', () => {
  it('getAssistantMessageFromError 与 classifyAPIError 识别 StreamRepetitionError', () => {
    const err = new StreamRepetitionError('text', {
      kind: 'tandem',
      period: 2,
      repeats: 300,
      totalLen: 600,
      sample: '检查',
    })
    expect(classifyAPIError(err)).toBe('stream_repetition')
    const msg = getAssistantMessageFromError(err, 'glm-5')
    expect(msg.isApiErrorMessage).toBe(true)
    expect(msg.apiError as string).toBe('stream_repetition')
    expect(isStreamRepetitionMessage(msg)).toBe(true)

    const notice = streamRepetitionNotice()
    expect(notice.error_code).toBe('stream_repetition_loop')
    expect(notice.message).toBe(STREAM_REPETITION_ERROR_MESSAGE)
  })

  it('compactConversation 与 partialCompactConversation 在摘要发生 StreamRepetitionError 时抛错失败，绝不把错误文本当作压缩摘要', async () => {
    growthbookSpy = spyOn(
      growthbookModule,
      'getFeatureValue_CACHED_MAY_BE_STALE',
    ).mockImplementation((key: string, fallback: unknown) =>
      key === 'tengu_compact_cache_prefix' ? false : fallback,
    )
    querySpy = spyOn(
      claudeModule,
      'queryModelWithStreaming',
    ).mockImplementation((async function* () {
      yield getAssistantMessageFromError(
        new StreamRepetitionError('text', {
          kind: 'tandem',
          period: 2,
          repeats: 300,
          totalLen: 600,
          sample: '检查',
        }),
        'test-model',
      )
    }) as QueryDeps['callModel'])

    const context = createTestContext()
    const messages = [
      createUserMessage({ content: 'turn 1' }),
      createUserMessage({ content: 'turn 2' }),
    ]
    const cacheSafeParams = {
      systemPrompt: asSystemPrompt(['MAIN', 'LOOM_ID']),
      userContext: {},
      systemContext: {},
      toolUseContext: context,
      forkContextMessages: messages,
    }

    await expect(
      compactConversation(
        messages,
        context,
        cacheSafeParams,
        true,
        undefined,
        true,
      ),
    ).rejects.toThrow(STREAM_REPETITION_ERROR_MESSAGE)

    await expect(
      partialCompactConversation(
        messages,
        1,
        context,
        cacheSafeParams,
        undefined,
        'from',
      ),
    ).rejects.toThrow(STREAM_REPETITION_ERROR_MESSAGE)
  })

  it('normalizeMessagesForAPI 保留历史 text 与带 signature 的 thinking 块原文', () => {
    const repeatedThinking = '检查'.repeat(400)
    const assistantMsg = {
      type: 'assistant' as const,
      uuid: '00000000-0000-4000-8000-000000000001' as `${string}-${string}-${string}-${string}-${string}`,
      timestamp: new Date().toISOString(),
      message: {
        id: 'msg_poisoned',
        type: 'message' as const,
        role: 'assistant' as const,
        model: 'claude-sonnet-4-5',
        stop_reason: 'end_turn' as const,
        stop_sequence: null,
        usage: {
          input_tokens: 100,
          output_tokens: 32768,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        content: [
          {
            type: 'thinking' as const,
            thinking: repeatedThinking,
            signature: 'existing-provider-signature',
          },
          {
            type: 'text' as const,
            text:
              '我需要检查一下当前的情况。\n\n' +
              '让我检查一下当前的工作目录。\n\n'.repeat(45) +
              '检查'.repeat(600),
            citations: [],
          },
        ],
      },
    }
    const normalized = normalizeMessagesForAPI([assistantMsg as never], [])
    expect(normalized).toHaveLength(1)
    const thinkingBlock = normalized[0]!.message.content[0] as {
      type: string
      thinking: string
      signature: string
    }
    expect(thinkingBlock.type).toBe('thinking')
    expect(thinkingBlock.thinking).toBe(repeatedThinking)
    expect(thinkingBlock.signature).toBe('existing-provider-signature')

    const textBlock = normalized[0]!.message.content[1] as {
      type: string
      text: string
    }
    expect(textBlock.type).toBe('text')
    expect(textBlock.text).toContain('我需要检查一下当前的情况。')
    expect(textBlock.text).toBe(assistantMsg.message.content[1]!.text!)
  })
})
