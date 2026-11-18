import { describe, expect, test } from 'bun:test'
import type { AcpSocketEvents } from '../../../tools/AdeSubsessionTool/acpClient.js'
import { LlmTunnelClient, LlmTunnelUnavailable, LlmTunnelUpstreamError, TUNNEL_SESSION_TITLE } from '../tunnelClient.js'
import { setTunnelLogSinkForTest } from '../tunnelLog.js'

/** 漂移告警已改道 tunnelLog（默认落盘 cli_event）：断言结构化事件而非 debug 文案。 */
function driftWhats(events: Record<string, unknown>[]): string[] {
  return events
    .filter((e) => e.message === 'llm_tunnel_dialect_drift')
    .map((e) => String((e.meta as Record<string, unknown>).what))
}

const ENV = {
  endpoint: 'ws://test',
  bearer: 'tok',
  sessionId: 'sess-icode',
  workspaceId: 'ws1',
  adeResourceId: 'ade1',
  identity: { user_id: 'u1', ade_id: 'a1', workspace_id: 'ws1', ade_role: '', project_id: '' },
}

function makeClient(f: { factory: any }, extra?: Record<string, unknown>) {
  return new LlmTunnelClient({ env: ENV, factory: f.factory, ...extra })
}

/**
 * 钉死宿主会话 id 的解析结果（session/new 的 title 带它）。单测里 ALS 为空，resolveHostSessionId
 * 退到 env —— 不显式设/删，在 Loom 会话里跑测试就会读到开发机的 LOOM_SESSION_ID，断言随环境漂移。
 */
async function withHostSessionId(id: string | undefined, fn: () => Promise<void>): Promise<void> {
  const prev = { loom: process.env.LOOM_SESSION_ID, icode: process.env.ICODE_SESSION_ID }
  const restore = (key: 'LOOM_SESSION_ID' | 'ICODE_SESSION_ID', v: string | undefined) => {
    if (v === undefined) delete process.env[key]
    else process.env[key] = v
  }
  restore('LOOM_SESSION_ID', id)
  restore('ICODE_SESSION_ID', undefined)
  try {
    await fn()
  } finally {
    restore('LOOM_SESSION_ID', prev.loom)
    restore('ICODE_SESSION_ID', prev.icode)
  }
}

/** 假 socket：脚本化服务端（session/new 由服务端生成会话 id + initialize 能力应答）。
 *  真实 adeworker `_handle_new_session` 是 `params.get("user_session_id") or f"session_{uuid4().hex[:12]}"`，
 *  这里同构：客户端不传就发一个确定性的服务端 id（传了则回显，兼容仍传 id 的历史用例）。
 *  sent 收帧；reply() 注入入站帧；sessionNewError 注入建会话失败。 */
function fakeFactory(opts?: { capabilities?: unknown; agentCapabilities?: unknown; initError?: unknown; sessionNewError?: unknown; replyHeartbeat?: boolean }) {
  const sent: any[] = []
  let serverSidSeq = 0
  let dials = 0
  let events: AcpSocketEvents | null = null
  const urls: string[] = []
  const factory = async (url: string, ev: AcpSocketEvents) => {
    dials++
    urls.push(url)
    events = ev
    return {
      send(data: string) {
        const frame = JSON.parse(data)
        sent.push(frame)
        if (frame.type === 'heartbeat') {
          if (opts?.replyHeartbeat) queueMicrotask(() => events!.onMessage(JSON.stringify({ type: 'heartbeat_ack' })))
          return
        }
        if (frame.method === 'session/new') {
          if (opts?.sessionNewError) {
            queueMicrotask(() => events!.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: opts.sessionNewError })))
            return
          }
          const sid = frame.params.user_session_id ?? `session_srv${++serverSidSeq}`
          queueMicrotask(() => events!.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: sid } })))
          return
        }
        if (frame.method === 'initialize') {
          if (opts?.initError) {
            queueMicrotask(() => events!.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: opts.initError })))
            return
          }
          const caps = opts?.capabilities === undefined
            ? { _meta: { 'aicoda.tech': { llmTunnel: true } } }
            : opts.capabilities
          // agentCapabilities 是 adeworker feat/acp_lqs 的真实根键（format_initialize_response），
          // capabilities 是历史用例沿用的根；两者都要能构造，故分列两个可选项。
          const result: Record<string, unknown> = { protocolVersion: 2, capabilities: caps }
          if (opts?.agentCapabilities !== undefined) result.agentCapabilities = opts.agentCapabilities
          queueMicrotask(() => events!.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })))
        }
      },
      close() { events?.onClose(1000) },
    }
  }
  return {
    factory,
    sent,
    urls,
    reply: (frame: unknown) => events!.onMessage(JSON.stringify(frame)),
    disconnect: () => events?.onClose(1006),
    dialCount: () => dials,
    /** 首个 session/new 帧携带的会话 id：统一由服务端生成后，客户端不再发该字段，此处恒 undefined
     *  （保留 helper 供仍显式传 id 的用例；要拿会话身份请读 client.platformSessionIdForTrace()）。 */
    createdSessionId: () => sent.find((x) => x.method === 'session/new')?.params.user_session_id as string | undefined,
  }
}

/**
 * 逐代独立的假 socket：每次 dial 产出自己的 gen，close() **不**回 close 事件——由用例决定那条
 * 迟到的 close 什么时候到。上面那个 fakeFactory 只留最后一次 dial 的 events，跨代竞态模拟不了。
 */
function generationalFake() {
  const gens: Array<{ sent: any[]; reply: (f: unknown) => void; closeLate: () => void; closeRequested: () => boolean }> = []
  const factory = async (_url: string, ev: AcpSocketEvents) => {
    const sent: any[] = []
    const sid = `session_srv${gens.length + 1}`
    let closeRequested = false
    gens.push({
      sent,
      reply: (frame: unknown) => ev.onMessage(JSON.stringify(frame)),
      closeLate: () => ev.onClose(1006),
      closeRequested: () => closeRequested,
    })
    return {
      send(data: string) {
        const frame = JSON.parse(data)
        sent.push(frame)
        if (frame.method === 'session/new') {
          queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: sid } })))
          return
        }
        if (frame.method === 'initialize') {
          queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: {} } })))
        }
      },
      close() {
        closeRequested = true
      },
    }
  }
  return { gens, factory }
}

describe('LlmTunnelClient', () => {
  test('initialize 带 serviceMode=LLM 和服务端 sessionId；能力未广告（acp_ade 现状）→ 暂定可用', async () => {
    const f = fakeFactory({ capabilities: {} })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(f.sent[0].method).toBe('session/new')
    expect(f.sent[1].method).toBe('initialize')
    expect(f.sent[1].params._meta).toMatchObject({ serviceMode: 'LLM', sessionId: 'session_srv1' })
  })

  test('能力显式 false → sticky 不可用，后续不再重连', async () => {
    const f = fakeFactory({ capabilities: { _meta: { 'aicoda.tech': { llmTunnel: false } } } })
    const c = makeClient(f)
    expect(await c.available()).toBe(false)
    expect(await c.available()).toBe(false)
    expect(f.dialCount()).toBe(1)
    await expect(c.complete({ model: 'm' }, { clientRequestId: 'r1' })).rejects.toBeInstanceOf(LlmTunnelUnavailable)
  })

  // 单键判定（2026-08-05）：唯一权威是标准 ACP 的 promptCapabilities.image —— adeworker
  // format_initialize_response 按 ADE 的 multimodal 配置动态返回它。
  test('multimodal 能力：image=true → supported', async () => {
    const f = fakeFactory({
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
      },
    })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('supported')
  })

  test('multimodal 能力：image=false（ADE 未配多模态）→ unsupported', async () => {
    const f = fakeFactory({
      agentCapabilities: {
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
      },
    })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('unsupported')
  })

  test('multimodal 能力：能力挂 capabilities 根同样能读到（双前缀回退，与相邻两个能力同构）', async () => {
    const f = fakeFactory({ capabilities: { promptCapabilities: { image: true } } })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('supported')
  })

  test('multimodal 能力：无 promptCapabilities（更旧服务端）→ unknown；未握手也是 unknown', async () => {
    const f = fakeFactory({ capabilities: {} })
    const c = makeClient(f)
    expect(c.multimodalSupported()).toBe('unknown') // 握手前
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('unknown')
  })

  test('断线后 multimodal 广告打回 unknown（不让陈旧读数决定剥不剥图）', async () => {
    const f = fakeFactory({
      agentCapabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: true } },
    })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('unsupported')
    // 断线：与 capAdvertised / cacheControlAdvertised 不同，multimodalSupported() 是在
    // queryModel 的出站规整里读的，早于任何 available() —— 不复位的话重连后的首个请求
    // 会拿断线前的冻结值去决定剥不剥图（codex R2 P2）。
    c.close()
    expect(c.multimodalSupported()).toBe('unknown')
  })

  test.each([
    { name: '未广告', advertisement: undefined },
    { name: '显式 false', advertisement: false },
    { name: '未知扩展值', advertisement: { future: true } },
  ])('complete 透传调用方 purpose，不依赖首试能力广告（$name）', async ({ advertisement }) => {
    const f = fakeFactory({
      agentCapabilities: {
        promptCapabilities: { image: false },
        _meta: { 'aicoda.tech': {
          ...(advertisement === undefined ? {} : { multimodalBaseFirst: advertisement }),
          futureCapability: { arbitrary: true },
        } },
        futureField: 'ignored',
      },
    })
    const c = makeClient(f)
    try {
      expect(await c.available()).toBe(true)
      expect(c.multimodalSupported()).toBe('unsupported')

      const first = c.complete({ model: 'm' }, { clientRequestId: 'r1', purpose: 'base_model_first' })
      await Bun.sleep(0)
      const firstRequest = f.sent.find((frame) => frame.method === '_aicoda.tech/llm/complete')
      expect(firstRequest.params._meta.purpose).toBe('base_model_first')
      expect(firstRequest.params._meta).not.toHaveProperty('futureCapability')
      f.reply({ jsonrpc: '2.0', id: firstRequest.id, result: { stopReason: 'stop' } })
      await expect(first).resolves.toEqual({ stopReason: 'stop' })

      const next = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
      await Bun.sleep(0)
      const nextRequest = f.sent.filter((frame) => frame.method === '_aicoda.tech/llm/complete')[1]
      expect(nextRequest.params._meta).not.toHaveProperty('purpose')
      f.reply({ jsonrpc: '2.0', id: nextRequest.id, result: { stopReason: 'stop' } })
      await expect(next).resolves.toEqual({ stopReason: 'stop' })
    } finally {
      c.close()
    }
  })

  test('隧道 sticky 判负后 multimodal 读数回 unknown（SSE 回退期全链路 legacy）', async () => {
    const f = fakeFactory({
      agentCapabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: true } },
    })
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    expect(c.multimodalSupported()).toBe('unsupported')
    // complete 收 -32601 → sticky 判负 → 之后全走 SSE legacy。此时若还报 unsupported，
    // 出站总闸会把本该按 legacy 原样发出去的图剥成占位（codex R4 P2；spec §11）。
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } })
    await expect(p).rejects.toBeDefined()
    expect(c.multimodalSupported()).toBe('unknown')
  })

  test('complete 收 -32601（老服务端无此方法）→ sticky LlmTunnelUnavailable，后续直接回退', async () => {
    const f = fakeFactory({ capabilities: {} })
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found', data: { method: '_aicoda.tech/llm/complete' } } })
    await expect(p).rejects.toBeInstanceOf(LlmTunnelUnavailable)
    await expect(c.complete({ model: 'm' }, { clientRequestId: 'r2' })).rejects.toBeInstanceOf(LlmTunnelUnavailable)
    expect(f.dialCount()).toBe(1)
  })

  test('initialize -32602（Service mode not specified）→ sticky；Session not found → 非 sticky 可重试', async () => {
    const f1 = fakeFactory({ initError: { code: -32602, message: 'Invalid params', data: { detail: 'Service mode not specified' } } })
    const c1 = makeClient(f1)
    expect(await c1.available()).toBe(false)
    expect(await c1.available()).toBe(false)
    expect(f1.dialCount()).toBe(1)

    // Session not found：单次 available 内重建一次（2 拨号），非 sticky，下次调用再来一轮
    const f2 = fakeFactory({ initError: { code: -32602, message: 'Invalid params', data: { detail: 'Session sess1 not found' } } })
    const c2 = makeClient(f2)
    expect(await c2.available()).toBe(false)
    expect(f2.dialCount()).toBe(2)
    expect(await c2.available()).toBe(false)
    expect(f2.dialCount()).toBe(4)
  })

  test('首连不带 session_id、session/new 不传 user_session_id → 会话 id 由服务端产；断线重连带服务端 id 复用会话不重建', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    // 宿主会话 id 显式清空：title 会带上它，不钉死则在 Loom 会话里跑测试会被开发机
    // LOOM_SESSION_ID 污染（golden 不依赖开发机 env）
    await withHostSessionId(undefined, async () => {
      expect(await c.available()).toBe(true)
    })
    const sn = f.sent.find((x) => x.method === 'session/new')
    // 首连 connect query 只带 user_id：服务端仅对首帧 session/new 放行无 session_id 的连接
    expect(f.urls[0]).toBe('ws://test?user_id=u1')
    expect(sn.params).toEqual({
      // 无 user_session_id：平台会话 id 唯一来源是服务端（2026-07-23 决策）
      workspace_id: 'ws1',
      // 会话归属用户：四条建会话路径同口径的顶层字段，与 connect query 的 user_id 同源
      user_id: 'u1',
      ade_id: 'a1',
      ade_role: '',
      project_id: '',
      process_mode: 'default',
      // 取不到宿主会话 id 时退回裸前缀（见下一条用例的带 id 形态）
      title: 'llm-tunnel',
      // client_type=app：与其余面向 adeworker 的建会话帧同口径（缺省会落 web 致归属错乱）；
      // 隧道会话的内部分类由服务端 agent_kind 承担（2026-07-24 并入，见 tunnelClient.ts 注释）
      client_type: 'app',
      // session_type=3（MAIN）：隧道服务的是主 agent 的用户对话（子会话走 A2A=2）。此前不发、靠
      // 服务端 `params.get("session_type") or 0` 兜底成普通对话，现显式发主 agent 专用类型。
      session_type: 3,
    })
    // 会话身份 = 服务端返回值
    const sid = c.platformSessionIdForTrace()!
    expect(sid).toBe('session_srv1')
    // 帧序：session/new → initialize
    expect(f.sent.map((x) => x.method).slice(0, 2)).toEqual(['session/new', 'initialize'])
    // 断线重连：会话缓存复用，不再发 session/new，query 带服务端给的 id
    f.disconnect()
    expect(await c.available()).toBe(true)
    expect(f.dialCount()).toBe(2)
    expect(f.urls[1]).toBe(`ws://test?session_id=${sid}&user_id=u1`)
    expect(f.sent.filter((x) => x.method === 'session/new').length).toBe(1)
  })

  test('session/new 的 title 带拨号者宿主会话 id；complete 透传的 id 优先于 env', async () => {
    // 死文案时整张表的隧道会话同名、回指不到具体 IDE 会话；带 id 才能与 llm_tunnel_* 日志
    // （同一 sessionId 归属口径）和宿主历史会话 join。刻意不是聊天标题——一条隧道会话会被
    // 多 tab / 子 agent 复用，见 tunnelClient.newSessionTitle 注释。
    const f = fakeFactory()
    const c = makeClient(f)
    await withHostSessionId('host-sess-1', async () => {
      expect(await c.available()).toBe(true)
    })
    expect(f.sent.find((x) => x.method === 'session/new').params.title).toBe(`${TUNNEL_SESSION_TITLE} · host-sess-1`)

    // 池排队路径下 env 不变、归属靠 complete 透传的已解析字符串（LlmCompleteOpts.hostSessionId），
    // 它必须赢过 env——否则同 daemon 的第二个 tab 拨号时会把标题记成第一个 tab 的 id
    const f2 = fakeFactory()
    const c2 = makeClient(f2)
    await withHostSessionId('host-sess-1', async () => {
      const p = c2.complete({ model: 'm' }, { clientRequestId: 'r1', hostSessionId: 'host-sess-2' })
      await Bun.sleep(0)
      const req = f2.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
      f2.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32050, message: 'upstream', data: { status: 500 } } })
      await expect(p).rejects.toBeDefined()
    })
    expect(f2.sent.find((x) => x.method === 'session/new').params.title).toBe(`${TUNNEL_SESSION_TITLE} · host-sess-2`)
  })

  test('identity.user_id 为空（未注入 ICODE_USER_ID）→ session/new 整键省略 user_id，不发空串', async () => {
    // 空串会顶掉服务端自己的兜底归属（现状按 workspace_metadata.user_id），故不把空值发出去；
    // connect query 同口径（buildConnectUrl 空 userId 时不拼该参数）。
    const f = fakeFactory()
    const c = new LlmTunnelClient({
      env: { ...ENV, identity: { ...ENV.identity, user_id: '' } },
      factory: f.factory,
    })
    expect(await c.available()).toBe(true)
    const sn = f.sent.find((x) => x.method === 'session/new')
    expect(sn.params).not.toHaveProperty('user_id')
    expect(sn.params.workspace_id).toBe('ws1')
    expect(f.urls[0]).toBe('ws://test')
  })

  test('session/new 失败（如 Workspace not found）→ 按连接错误上抛（非 sticky），下次重试重建', async () => {
    const f = fakeFactory({ sessionNewError: { code: -32602, message: 'Invalid params', data: { detail: 'Workspace not found' } } })
    const c = makeClient(f)
    expect(await c.available()).toBe(false)
    // 关键：session/new 的 -32602 不得触发 initialize 的 sticky 判定
    expect(await c.available()).toBe(false)
    expect(f.dialCount()).toBe(2)
    await expect(c.complete({ model: 'm' }, { clientRequestId: 'r1' })).rejects.toThrow(/rpc error -32602/)
    expect(f.sent.filter((x) => x.method === 'session/new').length).toBe(3)
  })

  // ---- -32051 网关错误后作废会话（2026-08-01，现场 session_fbfb51945ed0 卡死 11 分钟）----

  test('-32051 网关错误 → 弃用当前会话，下次请求走新的 session/new', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    const sid1 = c.platformSessionIdForTrace()
    expect(sid1).toBeTruthy()

    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const reqId = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')!.id
    f.reply({ jsonrpc: '2.0', id: reqId, error: { code: -32051, message: 'llm gateway error', data: { reason: 'gateway_unreachable' } } })
    await expect(p).rejects.toThrow(/rpc error -32051/)

    // 会话身份已丢弃：不丢的话重发会复用同一个已成黑洞的会话（现场就是这么卡死的）
    expect(c.platformSessionIdForTrace()).toBeNull()

    // 下一次请求重新拨号 + 重新 session/new，且拿到不同的会话 id
    expect(await c.available()).toBe(true)
    expect(f.dialCount()).toBe(2)
    expect(f.sent.filter((x) => x.method === 'session/new').length).toBe(2)
    const sid2 = c.platformSessionIdForTrace()
    expect(sid2).toBeTruthy()
    expect(sid2).not.toBe(sid1)
  })

  test('-32051 只弃会话、不判负隧道（网关是服务端瞬态故障，不该整条回落 SSE）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    expect(await c.available()).toBe(true)

    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const reqId = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')!.id
    f.reply({ jsonrpc: '2.0', id: reqId, error: { code: -32051, message: 'llm gateway error', data: { reason: 'upstream_timeout' } } })
    await expect(p).rejects.toThrow(/rpc error -32051/)

    // sink 未被置 sticky：隧道仍可用，后续请求照常走隧道而不是回落
    expect(await c.available()).toBe(true)
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const req2 = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')
    expect(req2.length).toBe(2)
    f.reply({ jsonrpc: '2.0', id: req2[1].id, result: { stopReason: 'stop' } })
    await expect(p2).resolves.toEqual({ stopReason: 'stop' })
  })

  test('-32051 落 llm_tunnel_session_discarded 观测事件（排查时的自愈分界点）', async () => {
    const logs: Record<string, unknown>[] = []
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    try {
      const f = fakeFactory()
      const c = makeClient(f)
      expect(await c.available()).toBe(true)
      const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
      await Bun.sleep(0)
      const reqId = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')!.id
      f.reply({ jsonrpc: '2.0', id: reqId, error: { code: -32051, message: 'llm gateway error', data: { reason: 'gateway_unreachable' } } })
      await expect(p).rejects.toThrow(/-32051/)
      const ev = logs.find((l) => l.message === 'llm_tunnel_session_discarded')
      expect(ev).toBeDefined()
      expect((ev!.meta as Record<string, unknown>).reason).toBe('gateway_error')
      expect((ev!.meta as Record<string, unknown>).rpcCode).toBe(-32051)
      // 服务端故障分类必须落盘：546ms 的 gateway_unreachable 与长时间 upstream_timeout
      // 在日志里长得一样，排查方向却完全不同（2026-08-01 现场教训）
      expect((ev!.meta as Record<string, unknown>).upstreamReason).toBe('gateway_unreachable')
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('auth_expired 的 -32051 不走弃会话路径（它已被映射成 401 upstream 错误）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    expect(await c.available()).toBe(true)
    const sid1 = c.platformSessionIdForTrace()

    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const reqId = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')!.id
    f.reply({ jsonrpc: '2.0', id: reqId, error: { code: -32051, message: 'auth expired', data: { reason: 'auth_expired' } } })
    await expect(p).rejects.toBeInstanceOf(LlmTunnelUpstreamError)

    // 鉴权失效走内核既有 401 链路，会话本身没坏，不该被弃用
    expect(c.platformSessionIdForTrace()).toBe(sid1!)
  })

  test('-32051 弃会话在同步段收尾：旧代迟到的 close 不碰新连接（跨代竞态）', async () => {
    const f = generationalFake()
    const c = makeClient(f)
    expect(await c.available()).toBe(true)

    const p1 = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const reqId = f.gens[0].sent.find((x) => x.method === '_aicoda.tech/llm/complete')!.id
    f.gens[0].reply({ jsonrpc: '2.0', id: reqId, error: { code: -32051, message: 'llm gateway error', data: { reason: 'gateway_unreachable' } } })
    await expect(p1).rejects.toThrow(/rpc error -32051/)
    expect(f.gens[0].closeRequested()).toBe(true) // socket 确实关了，只是 close 事件还没回来

    // 上层整请求重发 → 新连接 + 新会话
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    expect(f.gens.length).toBe(2)

    // 旧代 close 此刻才到（黑洞网关不回关闭帧，ws 要等自己的关闭握手超时才派发）
    f.gens[0].closeLate()
    await Bun.sleep(0)

    // 新连接必须毫发无损：socket 还在（否则每请求重拨且心跳半开判死失效），在途请求没被旧代判负
    expect(c.isReady()).toBe(true)
    const req2 = f.gens[1].sent.find((x) => x.method === '_aicoda.tech/llm/complete')!
    f.gens[1].reply({ jsonrpc: '2.0', id: req2.id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('服务端自选会话 id → 客户端全盘采用（llm/complete 帧与重连 query 都用它）', async () => {
    const f = fakeFactory()
    // 覆盖 fake：服务端返回一个与任何客户端输入无关的 id（真实 adeworker 用 uuid 生成）
    const factory = async (url: string, ev: AcpSocketEvents) => {
      const s = await f.factory(url, ev)
      return {
        send(data: string) {
          const frame = JSON.parse(data)
          if (frame.method === 'session/new') {
            f.sent.push(frame)
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'server_made_up' } })))
            return
          }
          s.send(data)
        },
        close: s.close,
      }
    }
    const c = new LlmTunnelClient({ env: ENV, factory: factory as any })
    expect(await c.available()).toBe(true)
    expect(c.platformSessionIdForTrace()).toBe('server_made_up')
    // 出站信封帧按服务端 id 发（服务端逐帧校验 params.sessionId == 连接级 session_id）
    void c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    expect(req.params.sessionId).toBe('server_made_up')
    // 黑名单裁决能力声明（spec 2026-08-04 §5.1）：服务端见此字段才走全透传 + 流尾 verdict 新路径
    expect(req.params._meta.blacklistVerdict).toBe(1)
  })

  test('Session not found 后重建走服务端新建的会话 id 并连通（单次重建成功路径）', async () => {
    let inits = 0
    let srvSeq = 0
    const sent: any[] = []
    const urls: string[] = []
    const factory = async (url: string, ev: AcpSocketEvents) => {
      urls.push(url)
      return {
        send(data: string) {
          const frame = JSON.parse(data)
          sent.push(frame)
          if (frame.method === 'session/new') {
            const sid = frame.params.user_session_id ?? `session_srv${++srvSeq}`
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: sid } })))
            return
          }
          if (frame.method === 'initialize') {
            inits++
            if (inits === 1) {
              queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32602, message: 'Invalid params', data: { detail: 'Session xxx not found' } } })))
            } else {
              queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: {} } })))
            }
          }
        },
        close() { ev.onClose(1000) },
      }
    }
    const c = new LlmTunnelClient({ env: ENV, factory: factory as any })
    expect(await c.available()).toBe(true)
    const creates = sent.filter((x) => x.method === 'session/new')
    expect(creates.length).toBe(2)
    // 两次建会话都不带 user_session_id：id 由服务端产
    expect(creates.every((x) => x.params.user_session_id === undefined)).toBe(true)
    // 首连无 session_id query；重建前先清空失效会话 id，故第二次 connect 同样无 query
    expect(urls[0]).not.toContain('session_id=')
    expect(urls[1]).not.toContain('session_id=')
    // 最终会话身份 = 服务端第二次建会话给的 id
    expect(c.platformSessionIdForTrace()).toBe('session_srv2')
  })

  test('complete 发信封帧（sessionId=平台会话 id），流帧按 clientRequestId 分流，{stopReason} 收尾原样 resolve', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const chunks: unknown[] = []
    const p = c.complete({ model: 'm', stream: true }, { clientRequestId: 'r1', onChunk: (ch) => chunks.push(ch) })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    expect(req.params).toEqual({
      sessionId: c.platformSessionIdForTrace(),
      body: { model: 'm', stream: true },
      _meta: { clientRequestId: 'r1', blacklistVerdict: 1, workspaceId: 'ws1', adeResourceId: 'ade1' },
    })
    f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'sess1', body: { choices: [] }, _meta: { clientRequestId: 'r1' } } })
    f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'sess1', body: { choices: [] }, _meta: { clientRequestId: 'other' } } })
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
    expect(chunks).toEqual([{ choices: [] }])
  })

  test('母 spec 信封收尾（result.body）原样 resolve，null result 归一空对象', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p1 = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req1 = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[0]
    f.reply({ jsonrpc: '2.0', id: req1.id, result: { sessionId: 'sess1', body: { finish_reason: 'stop' } } })
    expect(await p1).toEqual({ sessionId: 'sess1', body: { finish_reason: 'stop' } })
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const req2 = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[1]
    f.reply({ jsonrpc: '2.0', id: req2.id, result: null })
    expect(await p2).toEqual({})
  })

  test('-32050 错误映射为 LlmTunnelUpstreamError（status/errorBody/retryAfterMs）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32050, message: 'upstream', data: { status: 429, error: { error: { message: 'slow' } }, retryAfterMs: 1200 } } })
    const err = await p.then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(LlmTunnelUpstreamError)
    expect((err as LlmTunnelUpstreamError).status).toBe(429)
    expect((err as LlmTunnelUpstreamError).retryAfterMs).toBe(1200)
    expect((err as LlmTunnelUpstreamError).errorBody).toEqual({ error: { message: 'slow' } })
  })

  test.each([false, true])('adeworker data.detail 经 SDK 保留完整错误且不重试（stream=%s）', async (stream) => {
    const { default: Anthropic, APIError } = await import('@anthropic-ai/sdk')
    const { wrapFetchWithLlmTunnel } = await import('../tunnelFetch.js')
    const f = fakeFactory()
    const c = makeClient(f)
    const detail = `litellm.BadRequestError: ${'upstream diagnostic '.repeat(40)}prompt is too long: 137500 tokens > 135000 maximum`
    const sdk = new Anthropic({
      apiKey: 'test', maxRetries: 2,
      fetch: wrapFetchWithLlmTunnel(async () => { throw new Error('Unexpected HTTP fallback') }, () => c),
    })
    try {
      expect(await c.available()).toBe(true)
      const result = sdk.messages.create({ model: 'm', max_tokens: 64, stream, messages: [{ role: 'user', content: 'hello' }] })
        .then(() => null, (error: unknown) => error)
      await Bun.sleep(0)
      const req = f.sent.find((frame) => frame.method === '_aicoda.tech/llm/complete')
      f.reply({ jsonrpc: '2.0', id: req.id, error: {
        code: -32050, message: '上游服务异常',
        data: { status: 400, reason: 'upstream_err_state', detail, futureField: 'ignored' },
      } })
      const error = await result
      expect(error).toBeInstanceOf(APIError)
      expect(error).toMatchObject({ status: 400, error: { type: 'error', error: { type: 'invalid_request_error', message: detail } } })
      expect(f.sent.filter((frame) => frame.method === '_aicoda.tech/llm/complete')).toHaveLength(1)
    } finally {
      c.close()
    }
  })

  test.each([
    { detail: undefined, message: '模型拒绝请求', expected: '模型拒绝请求' },
    { detail: '', message: '模型拒绝请求', expected: '模型拒绝请求' },
    { detail: '  ', message: '模型拒绝请求', expected: '模型拒绝请求' },
    { detail: { unexpected: true }, message: '模型拒绝请求', expected: '模型拒绝请求' },
    { detail: undefined, message: undefined, expected: '上游服务异常' },
  ])('上游详情缺失或非法时保留可用文案（detail=$detail）', async ({ detail, message, expected }) => {
    const f = fakeFactory()
    const c = makeClient(f)
    try {
      const result = c.complete({ model: 'm' }, { clientRequestId: 'r1' }).then(() => null, (error: unknown) => error)
      await Bun.sleep(0)
      const req = f.sent.find((frame) => frame.method === '_aicoda.tech/llm/complete')
      f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32050, message, data: { status: 400, detail } } })
      expect(await result).toMatchObject({ status: 400, errorBody: { error: { message: expected } } })
    } finally {
      c.close()
    }
  })

  test('-32051 auth_expired 映射 401 上游错误（走内核鉴权失效链路）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    // 服务端 d5a99f64 实测形状：{code:-32051, message:'llm gateway error', data:{reason, message}}
    f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32051, message: 'llm gateway error', data: { reason: 'auth_expired', message: 'llm gateway auth failed (status=401)' } } })
    const err = await p.then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(LlmTunnelUpstreamError)
    expect((err as LlmTunnelUpstreamError).status).toBe(401)
    // 鉴权失效不是「服务端瞬态故障」：不得被 gateway 判定捞走去重发流式（重发解决不了过期 token）
    const { isGatewayRpcError } = await import('../gatewayError.js')
    expect(isGatewayRpcError(err)).toBe(false)
  })

  test('-32051 非 auth reason（gateway_unreachable / upstream_timeout）按连接类错误上抛（SDK 整请求重发）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req.id, error: { code: -32051, message: 'llm gateway error', data: { reason: 'upstream_timeout', message: 'upstream timeout: ...' } } })
    const err = await p.then(() => null, (e: unknown) => e)
    expect(String((err as Error).message)).toMatch(/rpc error -32051/)
    // mapRpcError 产出的这个错误正是 claude.ts 要据以「重发流式而非回落非流式」的那一个：
    // 本断言同时钉住 gatewayError.ts 的 TUNNEL_GATEWAY_RPC_CODE 与 mapRpcError 里的字面量一致
    const { isGatewayRpcError } = await import('../gatewayError.js')
    expect(isGatewayRpcError(err)).toBe(true)
    // 首帧前失败要靠 SDK 的 cause 保真才能被认出，而 SDK（client.js:245）对连接类失败先跑
    // 这条启发式：命中即抛 APIConnectionTimeoutError()——不带 cause 也不带原 message，gateway
    // 标记整条丢失、静默走回非流式回落。故服务端顶层 message 不得含 timeout 字样是**承重前提**：
    // 改 mapRpcError 的模板或按新服务端形状更新 fixture 时，本断言先红，别顺手改绿。
    const sdkTimeoutHeuristic = (e: unknown) =>
      /timed? ?out/i.test(String(e) + ('cause' in (e as object) ? String((e as { cause: unknown }).cause) : ''))
    expect(sdkTimeoutHeuristic(err)).toBe(false)
  })

  test('在途 abort → 发 session/cancel（acp_ade 取消方法）并本地 reject', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const ac = new AbortController()
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', signal: ac.signal })
    await Bun.sleep(0)
    ac.abort()
    await expect(p).rejects.toThrow(/abort/i)
    const cancel = f.sent.find((x) => x.method === 'session/cancel')
    expect(cancel.params).toEqual({ sessionId: c.platformSessionIdForTrace() })
    expect(cancel.id).toBeUndefined()
  })

  test('三条判负路径的 session/cancel 各带正确 reason 落盘（防调用点漏传形参——resources/icode 无 typecheck gate）', async () => {
    const cancels = async (run: (c: LlmTunnelClient, f: ReturnType<typeof fakeFactory>) => Promise<void>) => {
      const events: Record<string, unknown>[] = []
      setTunnelLogSinkForTest((ev) => events.push(ev))
      try {
        const f = fakeFactory()
        await run(makeClient(f, { idleTimeoutMs: 30 }), f)
      } finally {
        setTunnelLogSinkForTest(null)
      }
      return events
        .filter((e) => e.message === 'llm_tunnel_cancel')
        .map((e) => (e.meta as Record<string, unknown>).reason)
    }

    // ① abort
    expect(
      await cancels(async (c) => {
        const ac = new AbortController()
        const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', signal: ac.signal })
        await Bun.sleep(0)
        ac.abort()
        await expect(p).rejects.toThrow(/abort/i)
      }),
    ).toEqual(['abort'])

    // ② idle 超时
    expect(
      await cancels(async (c) => {
        await expect(c.complete({ model: 'm' }, { clientRequestId: 'r1' })).rejects.toThrow(/idle timeout/)
      }),
    ).toEqual(['idle-timeout'])

    // ③ 帧翻译抛错
    expect(
      await cancels(async (c, f) => {
        const p = c.complete({ model: 'm', stream: true }, {
          clientRequestId: 'r1',
          onChunk: () => {
            throw new Error('translate boom')
          },
        })
        await Bun.sleep(0)
        f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: { choices: [{ index: 0, delta: { content: 'x' } }] }, _meta: { clientRequestId: 'r1' } } })
        await expect(p).rejects.toThrow(/translate boom/)
      }),
    ).toEqual(['chunk-translate-failed'])
  })

  test('已收尾请求的晚到 abort 不发 session/cancel（防误杀同会话后续在途请求）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const ac = new AbortController()
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', signal: ac.signal })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
    ac.abort()
    expect(f.sent.some((x) => x.method === 'session/cancel')).toBe(false)
  })

  test('本地 settle 后晚到的 cancelled 收尾帧无副作用（服务端 session/cancel 后仍会回 {stopReason:cancelled}）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const ac = new AbortController()
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', signal: ac.signal })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    ac.abort()
    await expect(p).rejects.toThrow(/abort/i)
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'cancelled' } })
    // 无未处理异常/状态污染：新请求照常收尾
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const req2 = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[1]
    f.reply({ jsonrpc: '2.0', id: req2.id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('断线：在途 reject（可重发语义），下次 complete 自动重连', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    // Transport loss is recoverable. Explicit client.close() permanently revokes this client.
    f.disconnect()
    await expect(p).rejects.toThrow(/closed/i)
    // 重连后新请求可发出
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const req2 = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[1]
    f.reply({ jsonrpc: '2.0', id: req2.id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('complete 携带 traceId → 信封 _meta.traceId 注入（spec §3）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', traceId: 'a'.repeat(32) })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    expect(req.params._meta.traceId).toBe('a'.repeat(32))
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('complete 每轮携带 modelRoutingRevision，且不覆盖既有 trace/clientRequestId', async () => {
    const f = fakeFactory()
    const c = new LlmTunnelClient({
      env: { ...ENV, modelRoutingRevision: ' route-81 ' },
      factory: f.factory,
    })
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', traceId: 'a'.repeat(32) })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    expect(f.sent.find((x) => x.method === 'session/new').params.model_routing_revision).toBe('route-81')
    expect(f.sent.find((x) => x.method === 'initialize').params._meta.modelRoutingRevision).toBe('route-81')
    expect(req.params._meta).toMatchObject({
      clientRequestId: 'r1',
      traceId: 'a'.repeat(32),
      modelRoutingRevision: 'route-81',
    })
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    await p
  })

  test('complete 携带 hostSessionId → 信封 _meta.hostSessionId 注入（隧道路补回宿主会话归因）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1', hostSessionId: 's-host-1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    // body 顶层 session_id 没有 OpenAI 承载、转换时被 drop，服务端归因只能靠 _meta 补回；
    // params.sessionId 是进程级池化的平台会话，不能替代 per-tab 宿主会话 id
    expect(req.params._meta.hostSessionId).toBe('s-host-1')
    expect(req.params.sessionId).not.toBe('s-host-1')
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('无宿主会话上下文时 _meta 不带 hostSessionId 空键（不发空串污染服务端归因）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    expect('hostSessionId' in req.params._meta).toBe(false)
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('连接超时：晚到的 factory 成功结果被 close，其回调不污染后续重连', async () => {
    let lateEvents: AcpSocketEvents | null = null
    let resolveLate: ((s: unknown) => void) | null = null
    let lateClosed = false
    let calls = 0
    const good = fakeFactory()
    const factory = async (url: string, ev: AcpSocketEvents) => {
      calls++
      if (calls === 1) {
        lateEvents = ev
        return new Promise<any>((res) => {
          resolveLate = res
        })
      }
      return good.factory(url, ev)
    }
    const c = new LlmTunnelClient({ env: ENV, factory: factory as any, connectTimeoutMs: 10 })
    await expect(c.complete({ model: 'm' }, { clientRequestId: 'r1' })).rejects.toThrow(/timeout/)
    // 晚到成功：必须被关闭防连接泄漏
    resolveLate!({
      send() {},
      close() {
        lateClosed = true
        lateEvents!.onClose(1000)
      },
    })
    await Bun.sleep(0)
    expect(lateClosed).toBe(true)
    // 重连成功后，被放弃代的重复回调不得清掉新连接的在途请求
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    lateEvents!.onError(new Error('stale boom'))
    lateEvents!.onClose(1006)
    const req2 = good.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    good.reply({ jsonrpc: '2.0', id: req2.id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('已断线 socket 的重复 error 事件不打扰新连接（代际隔离）', async () => {
    const gens: { ev: AcpSocketEvents; sent: any[] }[] = []
    const factory = async (_url: string, ev: AcpSocketEvents) => {
      const sent: any[] = []
      gens.push({ ev, sent })
      return {
        send(data: string) {
          const frame = JSON.parse(data)
          sent.push(frame)
          if (frame.method === 'session/new') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: frame.params.user_session_id ?? 'session_srv1' } })))
            return
          }
          if (frame.method === 'initialize') {
            queueMicrotask(() =>
              ev.onMessage(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: frame.id,
                  result: { protocolVersion: 2, capabilities: { _meta: { 'aicoda.tech': { llmTunnel: true } } } },
                }),
              ),
            )
          }
        },
        close() {
          ev.onClose(1000)
        },
      }
    }
    const c = new LlmTunnelClient({ env: ENV, factory: factory as any })
    const p1 = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    gens[0]!.ev.onError(new Error('first drop'))
    await expect(p1).rejects.toThrow(/first drop/)
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    gens[0]!.ev.onError(new Error('stale duplicate'))
    const req2 = gens[1]!.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    gens[1]!.ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: req2.id, result: { stopReason: 'stop' } }))
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('单飞 FIFO：并发两请求串行发帧，前一收尾后放行下一（alignment T5）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p1 = c.complete({ model: 'm', n: 1 }, { clientRequestId: 'r1' })
    const p2 = c.complete({ model: 'm', n: 2 }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    expect(f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete').length).toBe(1)
    const req1 = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req1.id, result: { stopReason: 'stop' } })
    expect(await p1).toEqual({ stopReason: 'stop' })
    await Bun.sleep(0)
    const reqs = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')
    expect(reqs.length).toBe(2)
    expect(reqs[1].params.body).toEqual({ model: 'm', n: 2 })
    f.reply({ jsonrpc: '2.0', id: reqs[1].id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('单飞 FIFO：队首失败不卡队列，后续请求继续', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const p1 = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    const p2 = c.complete({ model: 'm' }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const req1 = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req1.id, error: { code: -32050, message: 'upstream', data: { status: 500, error: {} } } })
    await expect(p1).rejects.toBeInstanceOf(LlmTunnelUpstreamError)
    await Bun.sleep(0)
    const reqs = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')
    expect(reqs.length).toBe(2)
    f.reply({ jsonrpc: '2.0', id: reqs[1].id, result: { stopReason: 'stop' } })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('排队中 abort：出队 reject，不发帧也不发 session/cancel（防误杀在途请求）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const ac = new AbortController()
    const p1 = c.complete({ model: 'm', n: 1 }, { clientRequestId: 'r1' })
    const p2 = c.complete({ model: 'm', n: 2 }, { clientRequestId: 'r2', signal: ac.signal })
    await Bun.sleep(0)
    ac.abort()
    await expect(p2).rejects.toThrow(/aborted while queued/)
    expect(f.sent.some((x) => x.method === 'session/cancel')).toBe(false)
    const req1 = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    f.reply({ jsonrpc: '2.0', id: req1.id, result: { stopReason: 'stop' } })
    expect(await p1).toEqual({ stopReason: 'stop' })
    await Bun.sleep(0)
    // 被出队的请求不补发
    expect(f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete').length).toBe(1)
  })

  test('空闲超时：静默超阈值 → 发 session/cancel + 按连接类错误 reject（alignment T6）', async () => {
    const f = fakeFactory()
    const c = makeClient(f, { idleTimeoutMs: 30 })
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await expect(p).rejects.toThrow(/idle timeout after 30ms/)
    expect(f.sent.some((x) => x.method === 'session/cancel')).toBe(true)
  })

  test('空闲超时：流帧持续到达时不触发，正常收尾后计时器清理', async () => {
    const f = fakeFactory()
    const c = makeClient(f, { idleTimeoutMs: 60 })
    const chunks: unknown[] = []
    const p = c.complete({ model: 'm', stream: true }, { clientRequestId: 'r1', onChunk: (ch) => chunks.push(ch) })
    await Bun.sleep(0)
    const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(25)
      f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: { choices: [{ index: 0, delta: { content: 'x' }, finish_reason: null }] }, _meta: { clientRequestId: 'r1' } } })
    }
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
    expect(chunks.length).toBe(3)
    expect(f.sent.some((x) => x.method === 'session/cancel')).toBe(false)
  })

  test('reasoning_content 流帧原样透传、不再记「忽略」日志（B8 后由状态机合成 thinking 块）', async () => {
    const events: Record<string, unknown>[] = []
    setTunnelLogSinkForTest((ev) => events.push(ev))
    try {
      const f = fakeFactory()
      const c = makeClient(f)
      const chunks: unknown[] = []
      const p = c.complete({ model: 'm', stream: true }, { clientRequestId: 'r1', onChunk: (ch) => chunks.push(ch) })
      await Bun.sleep(0)
      const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
      const rcBody = { choices: [{ index: 0, delta: { reasoning_content: 'thinking...' }, finish_reason: null }] }
      f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: rcBody, _meta: { clientRequestId: 'r1' } } })
      f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: rcBody, _meta: { clientRequestId: 'r1' } } })
      f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
      await p
      // chunk 原样透传给 onChunk（thinking 合成发生在状态机层，客户端传输层零感知）
      expect(chunks.length).toBe(2)
      expect(driftWhats(events).length).toBe(0)
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('异常形状 reasoning_content（非字符串）：透传不炸 + 真·进程级记一次漂移告警（跨 client 去重，codex R2 P3）', async () => {
    const { resetMalformedReasoningNoteForTest } = await import('../tunnelClient.js')
    resetMalformedReasoningNoteForTest()
    const events: Record<string, unknown>[] = []
    setTunnelLogSinkForTest((ev) => events.push(ev))
    try {
      const runOnce = async () => {
        const f = fakeFactory()
        const c = makeClient(f)
        const chunks: unknown[] = []
        const p = c.complete({ model: 'm', stream: true }, { clientRequestId: 'r1', onChunk: (ch) => chunks.push(ch) })
        await Bun.sleep(0)
        const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
        const badBody = { choices: [{ index: 0, delta: { reasoning_content: { nested: true } }, finish_reason: null }] }
        f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: badBody, _meta: { clientRequestId: 'r1' } } })
        f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: badBody, _meta: { clientRequestId: 'r1' } } })
        f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
        await p
        expect(chunks.length).toBe(2) // 主内容流不受影响
      }
      await runOnce()
      // 池场景 = 多个 client 实例：第二个 client 再遇漂移不得重复告警（进程级去重，非 per-client）
      await runOnce()
      expect(driftWhats(events).filter((w) => w.includes('malformed reasoning_content')).length).toBe(1)
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  /**
   * 流帧路的 noteMalformedReasoning 在 socket 的 message 回调里跑，其 ALS 继承的是**拨号那一轮**
   * 的上下文 ⇒ 现场解析会把告警记进拨号 tab 的日志。而它是**进程级 once**，记错就没有第二次
   * 机会（内部 sweep 同族第 2 条）。故必须透传捕获值。
   */
  test('漂移告警按本请求的会话归属，不落到拨号轮上下文（进程级 once，记错无第二次机会）', async () => {
    const { resetMalformedReasoningNoteForTest } = await import('../tunnelClient.js')
    resetMalformedReasoningNoteForTest()
    const events: Array<{ message: unknown; route: string | undefined }> = []
    setTunnelLogSinkForTest((ev, route) => events.push({ message: ev.message, route }))
    try {
      const f = fakeFactory()
      const c = makeClient(f)
      const p = c.complete(
        { model: 'm', stream: true },
        { clientRequestId: 'r1', hostSessionId: 'sess-owner', onChunk: () => {} },
      )
      await Bun.sleep(0)
      const req = f.sent.find((x) => x.method === '_aicoda.tech/llm/complete')
      const badBody = { choices: [{ index: 0, delta: { reasoning_content: { nested: true } }, finish_reason: null }] }
      f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: badBody, _meta: { clientRequestId: 'r1' } } })
      f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
      await p
      const drift = events.filter((e) => e.message === 'llm_tunnel_dialect_drift')
      expect(drift.length).toBe(1)
      expect(drift[0].route).toBe('sess-owner')
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('心跳 liveness：整周期零入站（半开死连）→ 主动判死清 socket，下次 complete 重连', async () => {
    const f = fakeFactory() // 不回 heartbeat_ack、不发任何入站帧 = 模拟半开死连
    const c = makeClient(f, { heartbeatIntervalMs: 15 })
    expect(await c.available()).toBe(true)
    expect(f.dialCount()).toBe(1)
    // 两个心跳周期：tick1 发心跳置 awaiting；tick2 仍 awaiting → 判死 handleClose
    await Bun.sleep(45)
    // 死连已清 socket，下次 complete 惰性重连（新 dial）
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    expect(f.dialCount()).toBe(2)
    const req = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete').at(-1)
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('心跳判死代际隔离：旧 socket 被显式 close，其迟到 onClose 不误杀重连后的新连接与在途请求', async () => {
    // 每次拨号独立留存 events/closed：模拟 OS 层对被弃 socket 迟到的 FIN/RST（close 事件晚几分钟才来）
    const dials: { events: AcpSocketEvents; closed: boolean }[] = []
    const sent: any[] = []
    const factory = async (_url: string, ev: AcpSocketEvents) => {
      const rec = { events: ev, closed: false }
      dials.push(rec)
      return {
        send(data: string) {
          const frame = JSON.parse(data)
          sent.push(frame)
          if (frame.type === 'heartbeat') return // 不回 ack = 半开死连
          if (frame.method === 'session/new') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: frame.params.user_session_id ?? 'session_srv1' } })))
          } else if (frame.method === 'initialize') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: { _meta: { 'aicoda.tech': { llmTunnel: true } } } } })))
          }
        },
        // 真实 ws：close() 不同步触发 onClose（事件异步迟到），这里显式解耦
        close() { rec.closed = true },
      }
    }
    const c = new LlmTunnelClient({ env: ENV, factory: factory as any, heartbeatIntervalMs: 15 })
    expect(await c.available()).toBe(true)
    await Bun.sleep(45) // tick1 发心跳置 awaiting；tick2 零入站 → 判死
    // 判死必须显式 close 被弃 socket（原实现漏 close = 每次误判泄漏一个 FD/WS）
    expect(dials[0].closed).toBe(true)
    // 惰性重连 + 新在途请求
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    expect(dials.length).toBe(2)
    // 被弃 socket 的迟到 close 事件：其代际已 stale，不得清掉新连接的 socket/pending
    dials[0].events.onClose(1006)
    await Bun.sleep(0)
    expect(c.isReady()).toBe(true)
    const req = sent.filter((x) => x.method === '_aicoda.tech/llm/complete').at(-1)
    dials[1].events.onMessage(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } }))
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('心跳 liveness：收到 heartbeat_ack → 不判死，连接保持（不重连）', async () => {
    const f = fakeFactory({ replyHeartbeat: true })
    const c = makeClient(f, { heartbeatIntervalMs: 15 })
    expect(await c.available()).toBe(true)
    await Bun.sleep(60) // 多个心跳周期，每次都收到 ack → awaiting 恒被清
    expect(f.dialCount()).toBe(1) // 未重连
    const p = c.complete({ model: 'm' }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const req = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete').at(-1)
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('心跳 liveness：流帧持续到达也算活着（不误判）', async () => {
    const f = fakeFactory() // 不回 ack，但用例手动灌流帧充当入站活动
    const c = makeClient(f, { heartbeatIntervalMs: 15 })
    expect(await c.available()).toBe(true)
    const p = c.complete({ model: 'm', stream: true }, { clientRequestId: 'r1', onChunk: () => {} })
    await Bun.sleep(0)
    // 每个心跳周期内灌一帧流 → awaiting 被入站帧清除，不判死
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(12)
      f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: 'ps1', body: { choices: [{ index: 0, delta: { content: 'x' }, finish_reason: null }] }, _meta: { clientRequestId: 'r1' } } })
    }
    expect(f.dialCount()).toBe(1) // 未因心跳误判断连
    const req = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete').at(-1)
    f.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'stop' } })
    expect(await p).toEqual({ stopReason: 'stop' })
  })

  test('sticky 降级 / 显式广告 / 暂定可用三态均落盘（cli_event，非 DEBUG-only）', async () => {
    // 改道 tunnelLog 后断言结构化字段而非 debug 文案（spec 2026-07-22 §4.4）
    const events: Record<string, unknown>[] = []
    setTunnelLogSinkForTest((ev) => events.push(ev))
    try {
      const metaOf = (message: string) =>
        events.filter((e) => e.message === message).map((e) => e.meta as Record<string, unknown>)

      const f1 = fakeFactory({ capabilities: { _meta: { 'aicoda.tech': { llmTunnel: false } } } })
      const c1 = makeClient(f1)
      expect(await c1.available()).toBe(false)
      expect(metaOf('llm_tunnel_disabled').some((m) => String(m.reason).includes('llmTunnel === false'))).toBe(true)

      const f2 = fakeFactory()
      const c2 = makeClient(f2)
      expect(await c2.available()).toBe(true)
      expect(metaOf('llm_tunnel_initialize').some((m) => m.capAdvertised === true)).toBe(true)
      expect(metaOf('llm_tunnel_connect').some((m) => typeof m.connectMs === 'number')).toBe(true)

      const f3 = fakeFactory({ capabilities: {} })
      const c3 = makeClient(f3)
      expect(await c3.available()).toBe(true)
      expect(metaOf('llm_tunnel_initialize').some((m) => m.capAdvertised === false)).toBe(true)
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })
})

describe('onChunk 抛错不得穿透到 socket message 监听器（codex R4 P1）', () => {
  // 非流式重建路径的 onChunk 是裸 `acc.feed(c)`（tunnelFetch.ts），而 feed 对畸形 tool_call
  // （缺 index）是有意 fail-closed 抛错。该异常若不就地接住，会沿
  // handler → handleNotification → AcpRpcCore.handleOne → handleFrame → ws onMessage 逐层外抛，
  // 落成 daemon 未捕获异常，且本请求无人判负、空等到 idle 超时。流式路径的 onChunk 早已
  // try/catch（落 event:error 帧），本用例把非流式一侧钉到同一口径。
  test('handler 抛错 → 不外抛，本请求就地判负（不空等 idle 超时）', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const boom = new Error('[llmTunnel] tool_call delta missing index (cannot pair argument fragments)')
    const p = c.complete({ model: 'm' }, {
      clientRequestId: 'r1',
      onChunk: () => {
        throw boom
      },
    })
    await Bun.sleep(0)
    // 投递畸形流帧：reply 直连 ws onMessage，异常外抛即在此炸出（钉住"不穿透"）
    expect(() =>
      f.reply({
        jsonrpc: '2.0',
        method: '_aicoda.tech/llm/stream',
        params: { sessionId: 'sess1', body: { choices: [{ index: 0, delta: { tool_calls: [{ id: 'x' }] } }] }, _meta: { clientRequestId: 'r1' } },
      }),
    ).not.toThrow()
    // 且请求被判负（而不是留在 pending 等 idle 超时）
    await expect(p).rejects.toThrow(/missing index/)
    // 服务端也要收工：只判负本地会让服务端继续生成，上层重发落到另一 client 就两边并行烧模型
    // （codex R5 P2——与 idle 超时 / abort 两路同一口径）
    expect(f.sent.some((x: any) => x.method === 'session/cancel')).toBe(true)
  })

  test('一个请求的 handler 抛错不影响同连接上其它在途请求', async () => {
    const f = fakeFactory()
    const c = makeClient(f)
    const bad = c.complete({ model: 'm' }, { clientRequestId: 'bad', onChunk: () => { throw new Error('boom') } })
    const good: unknown[] = []
    const okP = c.complete({ model: 'm' }, { clientRequestId: 'ok', onChunk: (ch) => good.push(ch) })
    await Bun.sleep(0)
    f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { body: { choices: [] }, _meta: { clientRequestId: 'bad' } } })
    await expect(bad).rejects.toThrow(/boom/)
    const okReq = f.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[1]
    f.reply({ jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { body: { choices: [] }, _meta: { clientRequestId: 'ok' } } })
    f.reply({ jsonrpc: '2.0', id: okReq.id, result: { stopReason: 'stop' } })
    expect(await okP).toEqual({ stopReason: 'stop' })
    expect(good).toEqual([{ choices: [] }])
  })
})
