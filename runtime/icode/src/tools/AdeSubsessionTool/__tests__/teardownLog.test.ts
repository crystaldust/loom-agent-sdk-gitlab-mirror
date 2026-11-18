import { describe, it, expect, afterEach } from 'bun:test'
import { orchestrate, __setSocketFactoryForTest, __setTeardownLogForTest } from '../AdeSubsessionTool.js'
import { runConfiguredSubsession } from '../configuredSubsession.js'
import type { AcpSocketFactory } from '../acpClient.js'
import { makeAcpSocketFactory, withEnv as withEnvVars } from './testHelpers.js'
import { setKernelPayloadCaptureConfig } from '../../../utils/traceableHttp.js'

// 子会话诊断默认落 SessionLogger：subsession_initialize 记录 IntegrationTool 的握手结果，
// subsession_teardown 记录 close/delete。两者都是 WS 帧，不经 traceableFetch。
// 断言复用 __setTeardownLogForTest 注入捕获（保留导出名以兼容既有测试）；落盘/redact/队列本身
// 由 sessionLogger.queue.test.ts 守护。

const ENV: Record<string, string> = {
  LOOM_ACP_SUBSESSION_ENDPOINT: 'ws://x',
  LOOM_SUBSESSION_CREATE_MODE: 'acp',
  LOOM_WORKSPACE_ID: 'ws-1',
  ICODE_USER_ID: '1',
  ICODE_ADE_ID: '2',
  LOOM_ADE_ROLE: 'Op',
  NODE_ENV: 'test',
}

const withEnv = (fn: () => Promise<void>) => withEnvVars(ENV, fn)
const makeFactory = () => makeAcpSocketFactory()
const DIAGNOSTIC_ENVIRONMENT = {
  endpoint: 'ws://integration.example/acp',
  createMode: 'acp' as const,
  serverUrl: '',
  adeResourceId: '',
  bearer: '',
  identity: {
    user_id: '1',
    ade_id: '2',
    workspace_id: 'ws-1',
    ade_role: 'Op',
    project_id: 'project-1',
  },
}

afterEach(() => {
  __setSocketFactoryForTest(null)
  __setTeardownLogForTest(null)
  setKernelPayloadCaptureConfig(null)
})

describe('子会话生命周期诊断默认落 SessionLogger', () => {
  it('debug initialize 响应预览严格服从 UTF-8 字节预算', async () => {
    const maxBytes = 256
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes })
    const captured: Array<{ message: string; meta: any }> = []
    __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
    const factory: AcpSocketFactory = async (_url, events) => ({
      send(data: string) {
        const frame = JSON.parse(data)
        const reply = (result: unknown) => queueMicrotask(() => events.onMessage(JSON.stringify({
          jsonrpc: '2.0',
          id: frame.id,
          result,
        })))
        if (frame.method === 'session/new') {
          reply({ sessionId: 'child-multibyte-preview' })
        } else if (frame.method === 'initialize') {
          reply({
            protocolVersion: 2,
            agentCapabilities: {
              '_aicoda.tech/integrationCapabilities': [],
              diagnostic: '汉'.repeat(512),
            },
          })
        } else if (frame.method === 'session/prompt') {
          reply({ stopReason: 'end_turn' })
        } else if (frame.method === 'session/close') {
          reply({})
        }
      },
      close() {
        queueMicrotask(() => events.onClose(1000))
      },
    })

    const { result } = await runConfiguredSubsession(
      { prompt: 'P' },
      new AbortController().signal,
      {
        environment: DIAGNOSTIC_ENVIRONMENT,
        socketFactory: factory,
        caller: 'integration_subsession',
        initializeGuard: () => ({ ok: true }),
      },
    )

    expect(result.error).toBeUndefined()
    const initialize = captured.find(event => event.message === 'subsession_initialize')
    const responsePreview = initialize?.meta.responsePreview
    expect(typeof responsePreview).toBe('string')
    expect(new TextEncoder().encode(responsePreview).byteLength).toBeLessThanOrEqual(maxBytes)
    expect(initialize?.meta.responseTruncated).toBe(true)
  })

  it('child initialize 被 guard 拒绝时记录脱敏响应预览与具体错误原因，且不发送 prompt', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 })
    const captured: Array<{ message: string; meta: any }> = []
    __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
    const sent: any[] = []
    const factory: AcpSocketFactory = async (_url, events) => ({
      send(data: string) {
        const frame = JSON.parse(data)
        sent.push(frame)
        const reply = (result: unknown) => queueMicrotask(() => events.onMessage(JSON.stringify({
          jsonrpc: '2.0',
          id: frame.id,
          result,
        })))
        if (frame.method === 'session/new') {
          reply({ sessionId: 'child-diagnostic' })
        } else if (frame.method === 'initialize') {
          reply({
            protocolVersion: 2,
            agentCapabilities: {
              '_aicoda.tech/integrationCapabilities': [
                { name: 'lark-subagent', summary: '飞书', description: '发送飞书消息' },
                { name: 'invalid_name', description: 'invalid entry' },
              ],
              access_token: 'secret-value-123',
            },
          })
        } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
          reply({})
        }
      },
      close() {
        queueMicrotask(() => events.onClose(1000))
      },
    })

    const { result } = await runConfiguredSubsession(
      { prompt: 'P' },
      new AbortController().signal,
      {
        environment: DIAGNOSTIC_ENVIRONMENT,
        socketFactory: factory,
        caller: 'integration_subsession',
        deleteOnClose: true,
        initializeGuard: () => ({
          ok: false,
          code: 'protocol_error',
          message: 'child integration capability catalog contains invalid entries',
          diagnostics: {
            validCount: 1,
            droppedCount: 1,
            targetPresent: true,
            droppedIssues: [
              { index: 1, name: 'invalid_name', reason: 'invalid_name' },
            ],
          },
        }),
      },
    )

    expect(result.error).toMatchObject({
      code: 'protocol_error',
      message: 'child integration capability catalog contains invalid entries',
    })
    expect(sent.map(frame => frame.method)).not.toContain('session/prompt')

    const initialize = captured.find(event => event.message === 'subsession_initialize')
    expect(initialize?.meta).toMatchObject({
      tool: 'integration_subsession',
      userSessionId: 'child-diagnostic',
      protocolVersion: 2,
      dialect: 'ade',
      outcome: 'rejected',
      errorCode: 'protocol_error',
      errorReason: 'child integration capability catalog contains invalid entries',
      capturePolicy: 'debug',
      validCount: 1,
      droppedCount: 1,
      targetPresent: true,
      droppedIssues: [
        { index: 1, name: 'invalid_name', reason: 'invalid_name' },
      ],
    })
    expect(initialize?.meta.responsePreview).toContain('"invalid_name"')
    expect(initialize?.meta.responsePreview).toContain('***')
    expect(initialize?.meta.responsePreview).not.toContain('secret-value-123')

    const teardown = captured.find(event => event.message === 'subsession_teardown')
    expect(teardown?.meta.transportError).toBe('protocol_error')
    expect(teardown?.meta.transportErrorDetail).toBe(
      'child integration capability catalog contains invalid entries',
    )
    expect(teardown?.meta.failureStage).toBe('initialize_guard')
    expect(teardown?.meta.rpcCode).toBeNull()
  })

  it('deleteOnClose + caller（ask_knowledge_base 形态）→ 事件记 delete=ok / userSessionId / trace', () =>
    withEnv(async () => {
      const captured: Array<{ message: string; meta: any }> = []
      __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
      __setSocketFactoryForTest(makeFactory())
      await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
        deleteOnClose: true,
        caller: 'ask_knowledge_base',
      })
      expect(captured.length).toBe(1)
      expect(captured[0].message).toBe('subsession_teardown')
      const meta = captured[0].meta
      expect(meta.tool).toBe('ask_knowledge_base')
      expect(meta.createMode).toBe('acp')
      expect(meta.delete).toBe('ok')
      expect(meta.close).toBe('not-awaited')
      // acp 模式的会话 id 由服务端 session/new 生成（2026-07-23 决策）；测试 fake 回 'S'
      expect(meta.userSessionId).toBe('S')
      expect(meta.transportError).toBeNull()
      expect(typeof meta.trace).toBe('string')
      expect(meta.trace.length).toBeGreaterThan(0)
    }))

  it('默认 ACP 缺 adeRole（IntegrationTool 形态）→ 建会话前失败也记录有效模式', () =>
    withEnvVars(
      { ...ENV, LOOM_ADE_ROLE: '' },
      async () => {
        const captured: Array<{ message: string; meta: any }> = []
        __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
        const { result } = await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
          caller: 'gitlab-subagent',
        })
        expect(result.error?.code).toBe('unavailable')
        expect(captured.length).toBe(1)
        expect(captured[0].message).toBe('subsession_teardown')
        expect(captured[0].meta.tool).toBe('gitlab-subagent')
        expect(captured[0].meta.createMode).toBe('acp')
        expect(captured[0].meta.close).toBeNull()
        expect(captured[0].meta.delete).toBeNull()
        expect(captured[0].meta.userSessionId).toBeNull()
        expect(captured[0].meta.transportError).toBe('unavailable')
        expect(typeof captured[0].meta.trace).toBe('string')
      },
    ))

  it('显式 HTTP 的 REST create 失败 → 建会话前也记录有效模式', () =>
    withEnvVars(
      {
        ...ENV,
        LOOM_SUBSESSION_CREATE_MODE: 'http',
        LOOM_SERVER_URL: 'https://loom.example',
        LOOM_ADE_RESOURCE_ID: '29',
        LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok',
      },
      async () => {
        const captured: Array<{ message: string; meta: any }> = []
        __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch
        try {
          const { result } = await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
            caller: 'ask_knowledge_base',
          })
          expect(result.error?.code).toBe('backend_error')
        } finally {
          globalThis.fetch = originalFetch
        }
        expect(captured.length).toBe(1)
        expect(captured[0].meta.tool).toBe('ask_knowledge_base')
        expect(captured[0].meta.createMode).toBe('http')
        expect(captured[0].meta.close).toBeNull()
        expect(captured[0].meta.delete).toBeNull()
        expect(captured[0].meta.userSessionId).toBeNull()
        expect(captured[0].meta.transportError).toBe('backend_error')
        expect(captured[0].meta.failureStage).toBe('session_create')
        expect(captured[0].meta.rpcCode).toBeNull()
      },
    ))

  it('http 预建成功但 initialize 失败 → 事件回退记录预建会话 id（teardown 用它执行了 delete）', () =>
    withEnvVars(
      {
        ...ENV,
        LOOM_SUBSESSION_CREATE_MODE: 'http',
        LOOM_SERVER_URL: 'https://loom.example',
        LOOM_ADE_RESOURCE_ID: '29',
        LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok',
      },
      async () => {
        const captured: Array<{ message: string; meta: any }> = []
        __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
        __setSocketFactoryForTest(makeAcpSocketFactory([], { failInitialize: true }))
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ code: 200, success: true, data: { user_session_id: 'ext-42' } }), { status: 200 })) as unknown as typeof fetch
        try {
          const { result } = await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
            deleteOnClose: true,
            caller: 'ask_knowledge_base',
          })
          expect(result.error?.code).toBe('protocol_error')
        } finally {
          globalThis.fetch = originalFetch
        }
        expect(captured.length).toBe(1)
        const meta = captured[0].meta
        // result 无 user_session_id（握手失败 sessionIdRef 未赋值），但 delete 已用预建 id 执行——
        // 日志必须能关联被删/泄漏的服务端会话，不得记 null
        expect(meta.createMode).toBe('http')
        expect(meta.userSessionId).toBe('ext-42')
        expect(meta.delete).toBe('ok')
        expect(meta.close).toBe('no-session')
        expect(meta.transportError).toBe('protocol_error')
      },
    ))

  it('http 预建成功但 connect 失败（socket 都没建起来）→ 事件记预建 id + delete=socket-dead：泄漏会话可关联', () =>
    withEnvVars(
      {
        ...ENV,
        LOOM_SUBSESSION_CREATE_MODE: 'http',
        LOOM_SERVER_URL: 'https://loom.example',
        LOOM_ADE_RESOURCE_ID: '29',
        LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok',
      },
      async () => {
        const captured: Array<{ message: string; meta: any }> = []
        __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
        __setSocketFactoryForTest(async () => {
          throw new Error('connect refused')
        })
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ code: 200, success: true, data: { user_session_id: 'ext-42' } }), { status: 200 })) as unknown as typeof fetch
        try {
          const { result } = await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
            deleteOnClose: true,
            caller: 'ask_knowledge_base',
          })
          expect(result.error?.code).toBe('unavailable')
        } finally {
          globalThis.fetch = originalFetch
        }
        expect(captured.length).toBe(1)
        const meta = captured[0].meta
        // delete 发不出去（socket 未建立）→ 服务端预建会话泄漏；日志记下 id + socket-dead，
        // 排查会话泄漏时可直接对账（服务端 remove_session 生命周期兜底负责清理）
        expect(meta.createMode).toBe('http')
        expect(meta.userSessionId).toBe('ext-42')
        expect(meta.delete).toBe('socket-dead')
        expect(meta.transportError).toBe('unavailable')
        expect(meta.failureStage).toBe('connect')
        expect(meta.rpcCode).toBeNull()
      },
    ))

  it('prompt 成功但 delete 失败时单独标记 teardown，不污染业务结果', () =>
    withEnv(async () => {
      const captured: Array<{ message: string; meta: any }> = []
      __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
      __setSocketFactoryForTest(makeAcpSocketFactory([], { deleteReply: 'error' }))

      const { result } = await orchestrate({ prompt: 'P' }, new AbortController().signal, undefined, {
        deleteOnClose: true,
        caller: 'ask_knowledge_base',
      })

      expect(result.error).toBeUndefined()
      expect(captured[0].meta.delete).toBe('failed')
      expect(captured[0].meta.failureStage).toBe('teardown')
      expect(captured[0].meta.rpcCode).toBeNull()
    }))

  it('通用 ade_subsession（无 options）→ delete=disabled 显式可查，不是无声缺席', () =>
    withEnv(async () => {
      const captured: Array<{ message: string; meta: any }> = []
      __setTeardownLogForTest((message, meta) => captured.push({ message, meta: meta as any }))
      __setSocketFactoryForTest(makeFactory())
      await orchestrate({ prompt: 'P' }, new AbortController().signal)
      expect(captured.length).toBe(1)
      expect(captured[0].meta.tool).toBe('ade_subsession')
      expect(captured[0].meta.createMode).toBe('acp')
      expect(captured[0].meta.delete).toBe('disabled')
      // 'ok' 是应答型 fake 下的值（对齐 deleteOnClose.test.ts 惯例）；真实 adeworker 不应答
      // session/close，生产环境该路径恒为 2s 超时后的 'failed'——别按本断言去生产日志找 'ok'
      expect(captured[0].meta.close).toBe('ok')
    }))
})
