import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { getIsInteractive, setIsInteractive, getTotalCostUSD, getModelUsage, resetCostState } from '../../bootstrap/state.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { createAssistantMessage, createUserMessage } from '../../utils/messages.js'
import { query } from '../../query.js'
import { FileStateCache } from '../../utils/fileStateCache.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { drainSdkEvents } from '../../utils/sdkEventQueue.js'
import { wrapFetchWithLlmTunnel } from '../llmTunnel/tunnelFetch.js'
import { queryModelWithStreaming } from './claude.js'

ensureBootstrapMacro()
const keys = ['LOOM_API_API_KEY', 'LOOM_API_BASE_URL', 'LOOM_LLM_TUNNEL_DISABLE', 'LOOM_TEST_FIXTURES_ROOT', 'VCR_RECORD'] as const
const original = Object.fromEntries(keys.map(k => [k, process.env[k]]))
const originalFetch = globalThis.fetch
const originalInteractive = getIsInteractive()

beforeEach(() => {
  process.env.LOOM_API_API_KEY = 'test-key'
  process.env.LOOM_API_BASE_URL = 'https://api.example'
  process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
  process.env.LOOM_TEST_FIXTURES_ROOT = mkdtempSync(join(tmpdir(), 'loom-refusal-query-'))
  process.env.VCR_RECORD = '1'
  setIsInteractive(false)
  resetCostState()
  drainSdkEvents()
})

afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
  globalThis.fetch = originalFetch
  setIsInteractive(originalInteractive)
  resetCostState()
  drainSdkEvents()
})

describe.each(['content_filter', 'sensitive'])('actual query refusal paths: %s', reason => {
  test.each([{ count: 1, mode: 'stream' }, { count: 2, mode: 'stream' },
    { count: 1, mode: '404-fallback' }, { count: 1, mode: 'stream-fallback' }])('refused $mode response with $count tools cannot execute queued tools or continue the model loop', async ({ count, mode }) => {
    let requests = 0
    let modelCalls = 0
    const tunnel = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected fallback') }, () => ({
      available: async () => true, cacheControlSupported: () => false, multimodalSupported: () => 'unknown',
      complete: async (_body: unknown, opts: { onChunk: (chunk: unknown) => void }) => {
        requests++
        opts.onChunk({ usage: { prompt_tokens: 1000, completion_tokens: 20 }, choices: [{ index: 0, delta: { tool_calls: Array.from({ length: count }, (_, index) => ({
          index, id: `blocked-${index}`, function: { name: 'RefusalProbeNoSuchTool', arguments: '{}' },
        })) }, finish_reason: null }] })
        return { stopReason: reason }
      },
    }) as any)
    const attempts: boolean[] = []
    const fetch = async (input: unknown, init: any) => {
      const streaming = JSON.parse(init.body).stream === true
      attempts.push(streaming)
      if (streaming && mode === '404-fallback') {
        return Response.json({ error: { type: 'not_found_error', message: 'stream unavailable' } }, { status: 404 })
      }
      if (streaming && mode === 'stream-fallback') {
        return new Response('event: error\ndata: {"type":"error","error":{"type":"api_error","message":"stream unavailable"}}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      return tunnel(input, init)
    }
    globalThis.fetch = fetch as typeof globalThis.fetch
    let appState = getDefaultAppState()
    const context = {
      options: { commands: [], tools: [], debug: false, mainLoopModel: 'claude-sonnet-4-20250514', verbose: false,
        thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
        agentDefinitions: { activeAgents: [], allAgents: [] } },
      abortController: new AbortController(), readFileState: new FileStateCache(10, 1024),
      getAppState: () => appState, setAppState: (update: (state: typeof appState) => typeof appState) => { appState = update(appState) },
      setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {},
      updateAttributionState: () => {}, messages: [],
    }
    const frames: any[] = []
    for await (const frame of query({
      messages: [createUserMessage({ content: 'test filtered tools' })], systemPrompt: asSystemPrompt(['test']),
      userContext: {}, systemContext: {}, querySource: 'sdk', maxTurns: 2, toolUseContext: context as any,
      canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never,
      deps: {
        callModel: async function* (args: any) {
          modelCalls++
          if (modelCalls > 1) { yield createAssistantMessage({ content: 'unexpected continuation' }); return }
          yield* queryModelWithStreaming({ ...args, options: { ...args.options, fetchOverride: fetch } })
        },
        microcompact: async (messages: unknown) => ({ messages }), autocompact: async () => ({ wasCompacted: false }),
        uuid: () => '00000000-0000-4000-8000-000000000001',
      } as any,
    })) frames.push(frame)
    expect(requests).toBe(1)
    expect(attempts).toEqual(mode === 'stream' ? [true] : [true, false])
    expect(modelCalls).toBe(1)
    expect(frames.filter(f => f.type === 'user')).toEqual([])
    expect(frames.at(-1)).toMatchObject({ isApiErrorMessage: true, message: { stop_reason: 'refusal' } })
    expect(frames.at(-1).message.usage).toMatchObject({ input_tokens: 1000, output_tokens: 20 })
    expect(getTotalCostUSD()).toBeCloseTo(0.0033)
    expect(getModelUsage()['claude-sonnet-4-20250514']).toMatchObject({ inputTokens: 1000, outputTokens: 20 })
    expect(drainSdkEvents().filter(f => f.type === 'system' && f.subtype === 'error_notice')).toHaveLength(1)
  })

  test.each(['tunnel', '404-fallback', 'stream-fallback'])('%s preserves refusal without retrying the rejected request', async mode => {
    const requests: boolean[] = []
    const tunnel = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected tunnel fallback') }, () => ({
      available: async () => true, cacheControlSupported: () => false, multimodalSupported: () => 'unknown',
      complete: async (_body: unknown, options: { onChunk: (chunk: unknown) => void }) => {
        options.onChunk({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })
        return { stopReason: reason }
      },
    }) as any)
    const fetch = async (input: unknown, init: any) => {
      const body = JSON.parse(init.body)
      requests.push(body.stream === true)
      if (mode === 'tunnel') return tunnel(input, init)
      if (body.stream && mode === '404-fallback') {
        return Response.json({ type: 'error', error: { type: 'not_found_error', message: 'stream unavailable' } }, { status: 404 })
      }
      if (body.stream) {
        return new Response('event: error\ndata: {"type":"error","error":{"type":"api_error","message":"stream unavailable"}}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      return Response.json({ id: 'filtered', type: 'message', role: 'assistant', model: 'test-model', content: [],
        stop_reason: 'refusal', stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 } })
    }
    globalThis.fetch = fetch as typeof globalThis.fetch
    const frames: any[] = []
    for await (const frame of queryModelWithStreaming({
      messages: [createUserMessage({ content: 'test refusal' })], systemPrompt: asSystemPrompt(['test']),
      thinkingConfig: { type: 'disabled' }, tools: [], signal: new AbortController().signal,
      options: { getToolPermissionContext: async () => getDefaultAppState().toolPermissionContext,
        model: 'test-model', isNonInteractiveSession: true, querySource: 'sdk', agents: [],
        hasAppendSystemPrompt: false, mcpTools: [], fetchOverride: fetch as any },
    })) frames.push(frame)
    expect(requests).toEqual(mode === 'tunnel' ? [true] : [true, false])
    expect(frames.filter(f => f.subtype === 'api_retry')).toHaveLength(0)
    const notices = drainSdkEvents().filter(f => f.type === 'system' && f.subtype === 'error_notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ error_code: 'content_filter', terminal: true, retryable: false })
    const assistants = frames.filter(f => f.type === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0]).toMatchObject({ error: 'invalid_request', isApiErrorMessage: true, message: { stop_reason: 'refusal' } })
    expect(assistants[0].message.content[0].text).toContain('内容安全策略')
    expect(JSON.stringify(frames)).not.toContain('tunnel_empty_stream')
  })
})
