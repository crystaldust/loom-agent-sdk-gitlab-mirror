import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from '../../../bootstrapMacro.js'
import {
  getIsInteractive,
  getMainLoopModelOverride,
  resetCostState,
  setIsInteractive,
  setMainLoopModelOverride,
} from '../../../bootstrap/state.js'
import { query } from '../../../query.js'
import { getDefaultAppState } from '../../../state/AppStateStore.js'
import { FileStateCache } from '../../../utils/fileStateCache.js'
import { createUserMessage } from '../../../utils/messages.js'
import { drainSdkEvents } from '../../../utils/sdkEventQueue.js'
import { asSystemPrompt } from '../../../utils/systemPromptType.js'
import { queryModelWithStreaming } from '../../api/claude.js'
import { LlmTunnelRpcError } from '../../llmTunnel/tunnelClient.js'
import { wrapFetchWithLlmTunnel } from '../../llmTunnel/tunnelFetch.js'
import {
  __setMultimodalProbeForTest,
  __setMultimodalSupportForTest,
  effectiveMultimodalSupport,
  resetMultimodalCapabilityForTest,
  shouldAttemptDirectBaseModel,
} from '../capability.js'
import { resetMultimodalNoticesForTest } from '../notices.js'

ensureBootstrapMacro()

const ENV_KEYS = [
  'LOOM_API_API_KEY',
  'LOOM_API_BASE_URL',
  'LOOM_LLM_TUNNEL_DISABLE',
  'LOOM_TEST_FIXTURES_ROOT',
  'LOOM_CONFIG_DIR',
  'VCR_RECORD',
] as const

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
const originalFetch = globalThis.fetch
const originalInteractive = getIsInteractive()
let tempDir: string

let imgCounter = 0
const makeImageBlock = () => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: `BASE64IMG_${++imgCounter}` },
})

function makeToolUseContext(model = 'claude-sonnet-4-20250514') {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      tools: [],
      debug: false,
      mainLoopModel: model,
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(),
    readFileState: new FileStateCache(10, 1024),
    getAppState: () => appState,
    setAppState: (update: (s: typeof appState) => typeof appState) => {
      appState = update(appState)
    },
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
  }
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-mm-base-fallback-'))
  process.env.LOOM_API_API_KEY = 'test-key'
  process.env.LOOM_API_BASE_URL = 'https://api.example'
  process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
  process.env.LOOM_TEST_FIXTURES_ROOT = tempDir
  process.env.LOOM_CONFIG_DIR = tempDir
  process.env.VCR_RECORD = '1'
  setIsInteractive(false)
  resetCostState()
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  drainSdkEvents()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  globalThis.fetch = originalFetch
  setIsInteractive(originalInteractive)
  resetCostState()
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  drainSdkEvents()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('queryLoop 基座优先直发与两阶段回退闭环（spec 2026-11-09 §4.3）', () => {
  test.each(['pre-stream-422', 'mid-stream-after-keepalive'] as const)(
    '基座拒图（%s）且零语义输出时：静默拦截错误消息，自动降级为阶段一识图 + 阶段二纯文本主请求',
    async (failureMode) => {
      __setMultimodalSupportForTest('supported')
      __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

      const seenRequests: Array<{ purpose?: string; hasImageUrl: boolean; stream: boolean; hasTools: boolean }> = []
      const tunnel = wrapFetchWithLlmTunnel(
        async () => {
          throw new Error('unexpected HTTP fallback')
        },
        () =>
          ({
            available: async () => true,
            cacheControlSupported: () => false,
            multimodalSupported: () => 'supported',
            complete: async (body: any, opts: { purpose?: string; onChunk: (c: any) => void }) => {
              const wire = JSON.stringify(body)
              const hasImageUrl = wire.includes('"image_url"')
              const hasTools = Array.isArray(body.tools) && body.tools.length > 0
              seenRequests.push({
                purpose: opts.purpose,
                hasImageUrl,
                stream: body.stream === true,
                hasTools,
              })

              // 第 1 次请求：主链路基座优先直发，返回 -32052 base_model_unsupported
              if (seenRequests.length === 1) {
                if (failureMode === 'mid-stream-after-keepalive') {
                  opts.onChunk({ choices: [{ index: 0, delta: {}, finish_reason: null }] })
                }
                throw new LlmTunnelRpcError(
                  -32052,
                  { reason: 'base_model_unsupported', detail: 'model does not support image_url' },
                  'base model does not support image input',
                )
              }

              // 第 2 次请求：回退后的阶段一识图请求（带图、无 purpose=base_model_first）
              if (seenRequests.length === 2) {
                opts.onChunk({
                  id: 'c-parse',
                  model: body.model,
                  choices: [{ index: 0, delta: { role: 'assistant', content: '解析结果：栈回溯在第 42 行' }, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 10, completion_tokens: 8 },
                })
                return { stopReason: 'stop' }
              }

              // 第 3 次请求：回退后的阶段二主请求（纯文本、无 image_url、无 purpose=base_model_first）
              opts.onChunk({
                id: 'c-main',
                model: body.model,
                choices: [{ index: 0, delta: { role: 'assistant', content: '根据第 42 行报错，修复方案如下。' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 20, completion_tokens: 12 },
              })
              return { stopReason: 'stop' }
            },
          }) as any,
      )
      globalThis.fetch = tunnel as typeof globalThis.fetch

      const context = makeToolUseContext('model-text-only')
      const userMsg = createUserMessage({
        content: [{ type: 'text', text: '帮我看下这张报错截图' }, makeImageBlock()] as any,
      })

      const frames: any[] = []
      for await (const frame of query({
        messages: [userMsg],
        systemPrompt: asSystemPrompt(['You are helpful.']),
        userContext: {},
        systemContext: {},
        querySource: 'sdk',
        maxTurns: 2,
        toolUseContext: context as any,
        canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never,
        deps: {
          callModel: (args: any) =>
            queryModelWithStreaming({ ...args, options: { ...args.options, fetchOverride: tunnel as any } }),
          microcompact: async (messages: unknown) => ({ messages }),
          autocompact: async () => ({ wasCompacted: false }),
          uuid: () => '00000000-0000-4000-8000-000000000010',
        } as any,
      })) {
        frames.push(frame)
      }

      // 关键断言 1：共 3 次请求（1 次 direct_base + 1 次阶段一识图 + 1 次阶段二纯文本），流中失败也不触发 stream:false 非流式重发
      expect(seenRequests).toEqual([
        { purpose: 'base_model_first', hasImageUrl: true, stream: true, hasTools: false },
        { purpose: undefined, hasImageUrl: true, stream: true, hasTools: false },
        { purpose: undefined, hasImageUrl: false, stream: true, hasTools: false },
      ])

      // 关键断言 2：当前模型路由已切入 fallback_two_phase，但未触发 multimodal_not_configured 错误通知
      expect(shouldAttemptDirectBaseModel('model-text-only')).toBe(false)
      expect(effectiveMultimodalSupport('model-text-only')).toBe('supported')
      expect(drainSdkEvents().filter((e: any) => e.subtype === 'error_notice')).toHaveLength(0)

      // 关键断言 3：用户未收到 isApiErrorMessage，只收到恢复后的正常 assistant 回复
      const assistantFrames = frames.filter((f) => f.type === 'assistant')
      expect(assistantFrames).toHaveLength(1)
      expect(assistantFrames[0].isApiErrorMessage).toBeFalsy()
      expect(assistantFrames[0].message.content[0].text).toContain('根据第 42 行报错，修复方案如下。')
    },
  )

  test('流中已产出语义内容（text delta）后才收到 base_model_unsupported：禁止自动重入，保留已发流并按错误收尾', async () => {
    __setMultimodalSupportForTest('supported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

    let requestCount = 0
    const tunnel = wrapFetchWithLlmTunnel(
      async () => {
        throw new Error('unexpected HTTP fallback')
      },
      () =>
        ({
          available: async () => true,
          cacheControlSupported: () => false,
          multimodalSupported: () => 'supported',
          complete: async (_body: any, opts: { onChunk: (c: any) => void }) => {
            requestCount++
            opts.onChunk({
              id: 'c-partial',
              model: 'model-x',
              choices: [{ index: 0, delta: { role: 'assistant', content: '已经输出了一半正文' }, finish_reason: null }],
            })
            throw new LlmTunnelRpcError(
              -32052,
              { reason: 'base_model_unsupported', detail: 'late failure after content' },
              'base model does not support image input',
            )
          },
        }) as any,
    )
    globalThis.fetch = tunnel as typeof globalThis.fetch

    const context = makeToolUseContext('model-x')
    const userMsg = createUserMessage({
      content: [{ type: 'text', text: '看图' }, makeImageBlock()] as any,
    })

    const frames: any[] = []
    for await (const frame of query({
      messages: [userMsg],
      systemPrompt: asSystemPrompt(['You are helpful.']),
      userContext: {},
      systemContext: {},
      querySource: 'sdk',
      maxTurns: 2,
      toolUseContext: context as any,
      canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never,
      deps: {
        callModel: (args: any) =>
          queryModelWithStreaming({ ...args, options: { ...args.options, fetchOverride: tunnel as any } }),
        microcompact: async (messages: unknown) => ({ messages }),
        autocompact: async () => ({ wasCompacted: false }),
        uuid: () => '00000000-0000-4000-8000-000000000011',
      } as any,
    })) {
      frames.push(frame)
    }

    // 已向调用方吐出部分语义输出，不得重入阶段一+阶段二（否则 UI 会出现半截回答 + 新回答拼接），
    // 但该模型路由必须已被标记为 fallback_two_phase，避免下一轮继续重复失败首试
    expect(requestCount).toBe(1)
    expect(shouldAttemptDirectBaseModel('model-x')).toBe(false)
    const assistantFrames = frames.filter((f) => f.type === 'assistant')
    expect(assistantFrames.some((f) => f.isApiErrorMessage === true)).toBe(true)
  })

  test('辅助模型未配置但默认主模型首试：基座拒图后回退剥图、通知未配置多模态，并以纯文本完成当前轮', async () => {
    __setMultimodalSupportForTest('unsupported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

    const seenRequests: Array<{ purpose?: string; hasImageUrl: boolean }> = []
    const tunnel = wrapFetchWithLlmTunnel(
      async () => {
        throw new Error('unexpected HTTP fallback')
      },
      () =>
        ({
          available: async () => true,
          cacheControlSupported: () => false,
          multimodalSupported: () => 'unsupported',
          complete: async (body: any, opts: { purpose?: string; onChunk: (c: any) => void }) => {
            const hasImageUrl = JSON.stringify(body).includes('"image_url"')
            seenRequests.push({ purpose: opts.purpose, hasImageUrl })
            if (seenRequests.length === 1) {
              throw new LlmTunnelRpcError(
                -32052,
                { reason: 'base_model_unsupported', detail: 'base model rejected image' },
                'base model does not support image input',
              )
            }
            opts.onChunk({
              id: 'c-stripped',
              model: body.model,
              choices: [{ index: 0, delta: { role: 'assistant', content: '图片虽已剔除，但我可以根据文字回答。' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 10, completion_tokens: 10 },
            })
            return { stopReason: 'stop' }
          },
        }) as any,
    )
    globalThis.fetch = tunnel as typeof globalThis.fetch

    const context = makeToolUseContext('model-no-aux')
    const userMsg = createUserMessage({
      content: [{ type: 'text', text: '看图回答文字问题' }, makeImageBlock()] as any,
    })

    const frames: any[] = []
    for await (const frame of query({
      messages: [userMsg],
      systemPrompt: asSystemPrompt(['You are helpful.']),
      userContext: {},
      systemContext: {},
      querySource: 'sdk',
      maxTurns: 2,
      toolUseContext: context as any,
      canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never,
      deps: {
        callModel: (args: any) =>
          queryModelWithStreaming({ ...args, options: { ...args.options, fetchOverride: tunnel as any } }),
        microcompact: async (messages: unknown) => ({ messages }),
        autocompact: async () => ({ wasCompacted: false }),
        uuid: () => '00000000-0000-4000-8000-000000000012',
      } as any,
    })) {
      frames.push(frame)
    }

    // 第 1 次直发基座失败 → 回退时发现辅助多模态 unsupported → 直接剥图并发起第 2 次纯文本主请求（不发阶段一识图）
    expect(seenRequests).toEqual([
      { purpose: 'base_model_first', hasImageUrl: true },
      { purpose: undefined, hasImageUrl: false },
    ])
    expect(effectiveMultimodalSupport('model-no-aux')).toBe('unsupported')
    const sdkEvents = drainSdkEvents() as any[]
    expect(sdkEvents.some((e) => e.subtype === 'error_notice' && e.error_code === 'multimodal_not_configured')).toBe(true)
    expect(sdkEvents.some((e) => e.subtype === 'ade_capabilities' && e.multimodal === 'unsupported')).toBe(true)

    const assistantFrames = frames.filter((f) => f.type === 'assistant')
    expect(assistantFrames).toHaveLength(1)
    expect(assistantFrames[0].isApiErrorMessage).toBeFalsy()
    expect(assistantFrames[0].message.content[0].text).toContain('图片虽已剔除，但我可以根据文字回答。')
  })

  test('plan 模式下 opusplan（mainLoopModel 与 runtimeModel 不同）触发 -32052 时：回退迭代正常进入阶段一解析而非跳过', async () => {
    __setMultimodalSupportForTest('supported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const prevOverride = getMainLoopModelOverride()
    setMainLoopModelOverride('opusplan')

    try {
      const seenRequests: Array<{ purpose?: string; hasImageUrl: boolean; hasTools: boolean }> = []
      const tunnel = wrapFetchWithLlmTunnel(
        async () => {
          throw new Error('unexpected HTTP fallback')
        },
        () =>
          ({
            available: async () => true,
            cacheControlSupported: () => false,
            multimodalSupported: () => 'supported',
            complete: async (body: any, opts: { purpose?: string; onChunk: (c: any) => void }) => {
              const hasImageUrl = JSON.stringify(body).includes('"image_url"')
              const hasTools = Array.isArray(body.tools) && body.tools.length > 0
              seenRequests.push({ purpose: opts.purpose, hasImageUrl, hasTools })
              if (seenRequests.length === 1) {
                throw new LlmTunnelRpcError(
                  -32052,
                  { reason: 'base_model_unsupported' },
                  'opus in plan mode does not support image input',
                )
              }
              if (seenRequests.length === 2) {
                opts.onChunk({
                  id: 'c-plan-parse',
                  model: body.model,
                  choices: [{ index: 0, delta: { role: 'assistant', content: '阶段一：计划架构图描述' }, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 10, completion_tokens: 10 },
                })
                return { stopReason: 'stop' }
              }
              opts.onChunk({
                id: 'c-plan-final',
                model: body.model,
                choices: [{ index: 0, delta: { role: 'assistant', content: '阶段二：根据架构图描述输出计划' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 15, completion_tokens: 10 },
              })
              return { stopReason: 'stop' }
            },
          }) as any,
      )
      globalThis.fetch = tunnel as typeof globalThis.fetch

      const context = makeToolUseContext('claude-sonnet-4-6')
      context.setAppState((s) => ({
        ...s,
        toolPermissionContext: { ...s.toolPermissionContext, mode: 'plan' as const },
      }))
      const userMsg = createUserMessage({
        content: [{ type: 'text', text: '按这张架构图制定计划' }, makeImageBlock()] as any,
      })

      const frames: any[] = []
      for await (const frame of query({
        messages: [userMsg],
        systemPrompt: asSystemPrompt(['You are helpful.']),
        userContext: {},
        systemContext: {},
        querySource: 'sdk',
        maxTurns: 2,
        toolUseContext: context as any,
        canUseTool: (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never,
        deps: {
          callModel: (args: any) =>
            queryModelWithStreaming({ ...args, options: { ...args.options, fetchOverride: tunnel as any } }),
          microcompact: async (messages: unknown) => ({ messages }),
          autocompact: async () => ({ wasCompacted: false }),
          uuid: () => '00000000-0000-4000-8000-000000000013',
        } as any,
      })) {
        frames.push(frame)
      }

      expect(seenRequests).toEqual([
        { purpose: 'base_model_first', hasImageUrl: true, hasTools: false },
        { purpose: undefined, hasImageUrl: true, hasTools: false },
        { purpose: undefined, hasImageUrl: false, hasTools: false },
      ])
      const assistantFrames = frames.filter((f) => f.type === 'assistant')
      expect(assistantFrames).toHaveLength(1)
      expect(assistantFrames[0].message.content[0].text).toContain('阶段二：根据架构图描述输出计划')
    } finally {
      setMainLoopModelOverride(prevOverride)
    }
  })
})
