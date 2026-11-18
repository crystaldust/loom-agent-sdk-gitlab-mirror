import { describe, it, expect } from 'bun:test'
import { AdeSubsessionTool, orchestrate, activityToMessage, __setSocketFactoryForTest, __setTimeoutMsForTest } from '../AdeSubsessionTool.js'
import type { AcpSocket, AcpSocketFactory } from '../acpClient.js'
import { withEnv as withEnvVars } from './testHelpers.js'

const HTTP_ENV: Record<string, string> = {
  LOOM_SUBSESSION_CREATE_MODE: 'http',
  LOOM_SERVER_URL: 'https://loom.example',
  LOOM_ADE_RESOURCE_ID: '29',
  LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok',
}

const BASE_ENV: Record<string, string> = {
  LOOM_ACP_SUBSESSION_ENDPOINT: 'ws://x',
  LOOM_SUBSESSION_CREATE_MODE: 'acp',
  LOOM_WORKSPACE_ID: 'ws-1',
  ICODE_USER_ID: '1',
  ICODE_ADE_ID: '2',
  LOOM_ADE_ROLE: 'Op',
  NODE_ENV: 'test',
}
const withEnv = (over: Record<string, string>, fn: () => void | Promise<void>) => withEnvVars({ ...BASE_ENV, ...over }, fn)

describe('AdeSubsessionTool.isEnabled', () => {
  it('endpoint 非空 → 可见', () => withEnv({}, () => { expect(AdeSubsessionTool.isEnabled()).toBe(true) }))
  it('endpoint 空 → 不可见', () => withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: '' }, () => { expect(AdeSubsessionTool.isEnabled()).toBe(false) }))
  // 私有化 http 部署：宿主派生出 ws://，非受控环境下内核拒连 → 工具不能可见（否则是死工具）
  it('非受控环境的 ws:// → 不可见（与 readSubsessionEnv 同尺）', () =>
    withEnv({ NODE_ENV: 'production' }, () => { expect(AdeSubsessionTool.isEnabled()).toBe(false) }))
  it('ws:// + LOOM_ALLOW_INSECURE_ACP=1 → 仍可见（开发逃生口）', () =>
    withEnv({ NODE_ENV: 'production', LOOM_ALLOW_INSECURE_ACP: '1' }, () => {
      expect(AdeSubsessionTool.isEnabled()).toBe(true)
    }))
})

describe('activityToMessage — 子 agent 同款帧形状（spec §5.6）', () => {
  it('thinking → assistant thinking block', () => {
    const m = activityToMessage({ kind: 'thinking', text: '想一想' }) as any
    expect(m.type).toBe('assistant')
    expect(m.message.content[0]).toMatchObject({ type: 'thinking', thinking: '想一想' })
  })
  it('text → assistant text block', () => {
    const m = activityToMessage({ kind: 'text', text: '正文' }) as any
    expect(m.message.content[0]).toMatchObject({ type: 'text', text: '正文' })
  })
  it('tool_use → assistant tool_use block', () => {
    const m = activityToMessage({ kind: 'tool_use', id: 'tc1', name: 'search', input: { q: 1 } }) as any
    expect(m.message.content[0]).toMatchObject({ type: 'tool_use', id: 'tc1', name: 'search', input: { q: 1 } })
  })
  it('tool_result → user tool_result block', () => {
    const m = activityToMessage({ kind: 'tool_result', id: 'tc1', content: 'ok', isError: false }) as any
    expect(m.type).toBe('user')
    expect(m.message.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tc1', is_error: false })
  })
})

describe('orchestrate — 活动经 onProgress 发 agent_progress（进 SubagentFolder 折叠链）', () => {
  it('acp 模式：活动帧转 agent_progress，message 为 normalized 帧', () =>
    withEnv({}, async () => {
      const factory: AcpSocketFactory = async (_url, ev) => {
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            const notify = (params: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, capabilities: { session: {} } })
            // ade 分支须原样回显 user_session_id（acpClient fail-closed 校验，Task 14）
            if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
            if (msg.method === 'session/prompt') {
              reply({})
              notify({ sessionId: msg.params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', title: '查资讯', kind: 'search' } })
              notify({ sessionId: msg.params.sessionId, update: { sessionUpdate: 'state_update', state: 'idle' } })
            }
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const progress: any[] = []
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal, (p) => progress.push(p))
        expect(res.error).toBeUndefined()
        expect(progress.length).toBe(2) // tool_use + tool_result
        expect(progress[0].data.type).toBe('agent_progress')
        expect((progress[0].data.message as any).message.content[0].type).toBe('tool_use')
        expect((progress[1].data.message as any).message.content[0].type).toBe('tool_result')
      } finally {
        __setSocketFactoryForTest(null)
      }
    }))
})

describe('orchestrate — 通用 ade_subsession 不删会话（回归守护，spec 2026-07-09 §3.1）', () => {
  // 通用子会话的记录在 ADE 会话列表对用户可见，删掉是数据损失；deleteOnClose 只给 ask_knowledge_base 开。
  it('不传 options → 收尾只发 session/close，不发 session/delete', () =>
    withEnv({}, async () => {
      const methods: string[] = []
      const factory: AcpSocketFactory = async (_url, ev) => ({
        send(data: string) {
          const msg = JSON.parse(data)
          methods.push(msg.method)
          const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
          if (msg.method === 'initialize') reply({ protocolVersion: 2, capabilities: { session: {} } })
          if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
          if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
          if (msg.method === 'session/close') reply({})
        },
        close() {},
      })
      __setSocketFactoryForTest(factory)
      try {
        const { result: res, meta } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        expect(methods).toContain('session/close')
        expect(methods).not.toContain('session/delete')
        expect(meta.deleteOutcome).toBe('disabled')
      } finally {
        __setSocketFactoryForTest(null)
      }
    }))
})

describe('orchestrate — acp 模式由服务端建会话产 id（2026-07-23 决策）', () => {
  it('connect URL 只带 user_id（会话未建），session/new 不传 id、会话身份取服务端返回值', () =>
    withEnv({}, async () => {
      const connectUrls: string[] = []
      const factory: AcpSocketFactory = async (url, ev) => {
        connectUrls.push(url)
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: {} })
            if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
            if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
            if (msg.method === 'session/close') reply({})
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        // 首连没有会话 id 可带：服务端仅对首帧 session/new 放行无 session_id 的连接
        expect(new URL(connectUrls[0].replace(/^ws/, 'http')).searchParams.get('session_id')).toBeNull()
        expect(connectUrls[0]).toContain('user_id=1')
        // 会话身份 = 服务端 session/new 返回值
        expect(res.user_session_id).toBe('session_srv1')
      } finally {
        __setSocketFactoryForTest(null)
      }
    }))
})

describe('orchestrate — http REST 先行建会话（2026-07-07 对照 feat/acp_lqs 改序）+ 删自动重试', () => {
  // ade 服务端 connect 必须带 session_id query 且 initialize 期 register 查库 →
  // REST create 必须先于 WS connect；原「换序防孤儿」不再可行，孤儿会话由服务端 remove_session 清理
  it('http 模式：REST create 先行，connect URL 带 session_id/user_id query，跳过 session/new', () =>
    withEnv(HTTP_ENV, async () => {
      const order: string[] = []
      const connectUrls: string[] = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        order.push('rest-create')
        return new Response(JSON.stringify({ code: 200, success: true, data: { user_session_id: 'pre-1' } }), { status: 200 })
      }) as unknown as typeof fetch
      const factory: AcpSocketFactory = async (url, ev) => {
        order.push('connect')
        connectUrls.push(url)
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: { loadSession: true } })
            if (msg.method === 'session/new') throw new Error('session/new 不应被发送（外建 id）')
            if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
            if (msg.method === 'session/close') reply({})
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        expect(order).toEqual(['rest-create', 'connect'])
        expect(connectUrls[0]).toContain('session_id=pre-1')
        expect(connectUrls[0]).toContain('user_id=1')
        expect(res.user_session_id).toBe('pre-1')
      } finally {
        __setSocketFactoryForTest(null)
        globalThis.fetch = originalFetch
      }
    }))

  it('http 模式：REST create 失败但 signal 已 abort → 恒归 cancelled（不误判 backend_error，原 runner 层语义上移）', () =>
    withEnv(HTTP_ENV, async () => {
      const ac = new AbortController()
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        ac.abort() // REST 内部感知到已取消，抛的是业务错误而非 AbortError
        throw new Error('rest create failed after abort')
      }) as unknown as typeof fetch
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, ac.signal)
        expect(res.error?.code).toBe('cancelled')
      } finally {
        globalThis.fetch = originalFetch
      }
    }))

  it('http 模式：REST create 失败 → backend_error，且不再发起 WS connect（fail fast）', () =>
    withEnv(HTTP_ENV, async () => {
      let connectCalls = 0
      const factory: AcpSocketFactory = async () => {
        connectCalls++
        throw new Error('不应 connect')
      }
      __setSocketFactoryForTest(factory)
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        throw new Error('rest create boom')
      }) as unknown as typeof fetch
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error?.code).toBe('backend_error')
        expect(res.error?.retryable).toBe(false)
        expect(connectCalls).toBe(0)
      } finally {
        __setSocketFactoryForTest(null)
        globalThis.fetch = originalFetch
      }
    }))

  it('timeout 不再自动重试（单次 run，模型侧凭 retryable 重调）', () =>
    withEnv({}, async () => {
      let factoryCalls = 0
      const factory: AcpSocketFactory = async (_url, ev) => {
        factoryCalls++
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, capabilities: { session: {} } })
            if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
            if (msg.method === 'session/prompt') reply({}) // 故意不发 idle：模拟超时
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      __setTimeoutMsForTest(30)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(factoryCalls).toBe(1)
        expect(res.error?.code).toBe('timeout')
        expect(res.error?.retryable).toBe(true)
      } finally {
        __setSocketFactoryForTest(null)
        __setTimeoutMsForTest(null)
      }
    }))
})

describe('orchestrate — fail-closed', () => {
  it('workspace_id 缺失 → unavailable', () =>
    withEnv({ LOOM_WORKSPACE_ID: '' }, async () => {
      const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
      expect(res.error?.code).toBe('unavailable')
    }))
  it('http 模式 Bearer 缺失（前置配置问题）→ unavailable，非 backend_error', () =>
    withEnv({ LOOM_SUBSESSION_CREATE_MODE: 'http', LOOM_SERVER_URL: 'https://loom.example', LOOM_ADE_RESOURCE_ID: '29', LOOM_API_CUSTOM_HEADERS: '' }, async () => {
      const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
      expect(res.error?.code).toBe('unavailable')
    }))
  it('acp 模式 LOOM_ADE_ROLE 缺失（前置配置问题）→ unavailable，fail fast 不发起 WS connect（Task 14）', () =>
    withEnv({ LOOM_ADE_ROLE: '' }, async () => {
      let connectCalls = 0
      const factory: AcpSocketFactory = async () => {
        connectCalls++
        throw new Error('不应 connect')
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error?.code).toBe('unavailable')
        expect(res.error?.message).toContain('LOOM_ADE_ROLE')
        expect(connectCalls).toBe(0)
      } finally {
        __setSocketFactoryForTest(null)
      }
    }))
})

describe('orchestrate — traceId 端到端关联（服务端 _start_acp_span 逐帧提取）', () => {
  it('生成去横线 UUID v4（32 位 hex）注入出站帧 _meta，并随 meta 返回进日志（宿主会话 id 不进 traceId，企业 trace 规范）', () =>
    withEnv({}, async () => {
      const savedSid = process.env.LOOM_SESSION_ID
      process.env.LOOM_SESSION_ID = 'host-sess-9' // 有宿主 id 也不进 traceId：会话归因走会话日志 trace= 字段
      const sent: any[] = []
      let connectHeaders: Record<string, string> | undefined
      const factory: AcpSocketFactory = async (_url, ev, opts) => {
        connectHeaders = opts?.headers
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            sent.push(msg)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, capabilities: { session: {} } })
            if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
            if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
            if (msg.method === 'session/close') reply({})
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res, meta } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        expect(meta.traceId).toMatch(/^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/)
        const promptMsg = sent.find((m) => m.method === 'session/prompt')
        expect(promptMsg.params._meta.traceId).toBe(meta.traceId)
        // 同一 traceId 贯穿 WS upgrade 头：网关访问日志与 ACP span / REST 预建同链可查
        expect(connectHeaders?.['X-Trace-Id']).toBe(meta.traceId)
      } finally {
        __setSocketFactoryForTest(null)
        if (savedSid === undefined) delete process.env.LOOM_SESSION_ID
        else process.env.LOOM_SESSION_ID = savedSid
      }
    }))
})

describe('orchestrate — REST create 纳入全程预算（review P1：无自身超时的 create 会绕过 45s 预算挂死）', () => {
  it('http 模式：REST create 永挂 → 预算内返回 timeout（retryable:true），不无限等待', () =>
    withEnv(HTTP_ENV, async () => {
      const originalFetch = globalThis.fetch
      let fetchSignal: AbortSignal | undefined
      globalThis.fetch = ((_url: any, init: any) => {
        fetchSignal = init?.signal
        // 永不 resolve（挂死的 REST create）；但忠实模拟真实 fetch：signal abort 时 reject
        return new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('The operation was aborted')), { once: true })
        })
      }) as unknown as typeof fetch
      __setTimeoutMsForTest(50)
      const start = Date.now()
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(Date.now() - start).toBeLessThan(1000)
        expect(res.error?.code).toBe('timeout')
        expect(res.error?.retryable).toBe(true)
        // 传给 fetch 的 signal 已被 abort（真正中止请求，不留 dangling fetch）
        expect(fetchSignal?.aborted).toBe(true)
      } finally {
        __setTimeoutMsForTest(null)
        globalThis.fetch = originalFetch
      }
    }))

  it('http 模式：create 挂死绑 connect 死线 + runner connect 死线 → 总耗时有界，不无限等', () =>
    withEnv(HTTP_ENV, async () => {
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        await new Promise((r) => setTimeout(r, 30)) // create 花掉 30ms（在 connect 死线内成功）
        return new Response(JSON.stringify({ code: 200, success: true, data: { user_session_id: 'slow-1' } }), { status: 200 })
      }) as unknown as typeof fetch
      // 活性模型：create 与 runner 各自 connect 死线界定（不再共享单一预算）。initialize 永不回
      // → runner 在 connect 死线（50ms）内超时；总耗时 ≈ create(30ms) + connect(50ms) 有界。
      const factory: AcpSocketFactory = async () => ({ send() {}, close() {} })
      __setSocketFactoryForTest(factory)
      __setTimeoutMsForTest(50)
      const start = Date.now()
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error?.code).toBe('timeout')
        expect(Date.now() - start).toBeLessThan(500) // 有界（不无限等）；留 CI 余量
      } finally {
        __setTimeoutMsForTest(null)
        __setSocketFactoryForTest(null)
        globalThis.fetch = originalFetch
      }
    }))
})

describe('orchestrate — WS connect 带网关 Bearer 头（loom-dev 实测：网关层 401 拦无头升级）', () => {
  it('http 模式：factory 收到 connectHeaders.Authorization（与 REST 同一 Bearer）', () =>
    withEnv(HTTP_ENV, async () => {
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ code: 200, success: true, data: { user_session_id: 'h-1' } }), { status: 200 })) as unknown as typeof fetch
      let seenHeaders: Record<string, string> | undefined
      const factory: AcpSocketFactory = async (_url, ev, opts) => {
        seenHeaders = opts?.headers
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: {} })
            if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
            if (msg.method === 'session/close') reply({})
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        expect(seenHeaders?.Authorization).toBe('Bearer tok')
      } finally {
        __setSocketFactoryForTest(null)
        globalThis.fetch = originalFetch
      }
    }))
})

describe('orchestrate — 子会话 SID 与宿主主会话 id 独立（2026-07-23 决策 §3）', () => {
  // 宿主 spawn 时注入 ICODE_SESSION_ID / LOOM_SESSION_ID（主 agent 的会话 id）。子会话建会话必须
  // 自成一套 id：acp 模式本地生成 session_<16hex>、http 模式用 REST 返回的 user_session_id，
  // 任何路径都不得复用主会话 id——撞 id 会让主会话与子会话在服务端指向同一条 session 记录。
  it('acp 模式：connect query 与 session/new 都不带宿主主会话 id，会话身份取服务端返回值', () =>
    withEnv({ ICODE_SESSION_ID: 'host-main-session', LOOM_SESSION_ID: 'host-main-session' }, async () => {
      const urls: string[] = []
      const sent: any[] = []
      const factory: AcpSocketFactory = async (url, ev) => {
        urls.push(url)
        const socket: AcpSocket = {
          send(data: string) {
            const msg = JSON.parse(data)
            sent.push(msg)
            const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
            if (msg.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: {} })
            if (msg.method === 'session/new') reply({ sessionId: msg.params.user_session_id ?? 'session_srv1' })
            if (msg.method === 'session/prompt') reply({ stopReason: 'end_turn' })
            if (msg.method === 'session/close') reply({})
          },
          close() {},
        }
        return socket
      }
      __setSocketFactoryForTest(factory)
      try {
        const { result: res } = await orchestrate({ prompt: 'q' }, new AbortController().signal)
        expect(res.error).toBeUndefined()
        // 建会话帧不带任何客户端 id（更不会是宿主主会话 id）
        expect(sent.find((m) => m.method === 'session/new').params.user_session_id).toBeUndefined()
        // 会话身份来自服务端，与宿主主会话 id 无关
        expect(res.user_session_id).toBe('session_srv1')
        expect(res.user_session_id).not.toBe('host-main-session')
        expect(urls[0]).not.toContain('host-main-session')
      } finally {
        __setSocketFactoryForTest(null)
      }
    }))
})
