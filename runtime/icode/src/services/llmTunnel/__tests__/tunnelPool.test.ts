import { describe, expect, test } from 'bun:test'
import type { AcpSocketEvents } from '../../../tools/AdeSubsessionTool/acpClient.js'
import { LlmTunnelUnavailable, LlmTunnelUpstreamError } from '../tunnelClient.js'
import { LlmTunnelPool, resolveDialBackoffMs, resolveMaxSessions } from '../tunnelPool.js'
import { clearThreadSessionId, runInThread, setThreadSessionId } from '../../../bootstrap/threadContext.js'
import { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } from '../tunnelLog.js'

const ENV = {
  endpoint: 'ws://test',
  bearer: 'tok',
  sessionId: 'sess-icode',
  workspaceId: 'ws1',
  adeResourceId: 'ade1',
  identity: { user_id: 'u1', ade_id: 'a1', workspace_id: 'ws1', ade_role: '', project_id: '' },
}

/** 多连接假 socket：每次 dial 产出独立 gen（sent/reply），session/new 回显 + initialize 自动应答，
 *  llm/complete 留给用例逐 gen 脚本化。 */
function multiFake(opts?: { completeError?: unknown; manualSessionNew?: boolean }) {
  const gens: Array<{ sent: any[]; serverSid: string; reply: (frame: unknown) => void; closeFromServer: () => void }> = []
  const factory = async (_url: string, ev: AcpSocketEvents) => {
    const sent: any[] = []
    // 服务端生成会话 id（客户端不再自造）：按连接序号取确定性值，供"两连接会话 id 不同"类断言使用
    const serverSid = `session_srv${gens.length + 1}`
    const gen = {
      sent,
      serverSid,
      reply: (frame: unknown) => ev.onMessage(JSON.stringify(frame)),
      closeFromServer: () => ev.onClose(1001),
    }
    gens.push(gen)
    return {
      send(data: string) {
        const frame = JSON.parse(data)
        sent.push(frame)
        if (frame.method === 'session/new') {
          if (opts?.manualSessionNew) return // 测试手动放行握手（确定性分段）
          queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: frame.params.user_session_id ?? serverSid } })))
          return
        }
        if (frame.method === 'initialize') {
          queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: {} } })))
          return
        }
        if (frame.method === '_aicoda.tech/llm/complete' && opts?.completeError) {
          queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: opts.completeError })))
        }
      },
      close() {
        ev.onClose(1000)
      },
    }
  }
  return { gens, factory }
}

function completeFrameOf(gen: { sent: any[] }, index = 0) {
  return gen.sent.filter((x) => x.method === '_aicoda.tech/llm/complete')[index]
}
function settle(gen: { sent: any[]; reply: (f: unknown) => void }, index = 0, stopReason = 'stop') {
  const req = completeFrameOf(gen, index)
  gen.reply({ jsonrpc: '2.0', id: req.id, result: { stopReason } })
}

function makePool(f: { factory: any }, maxSessions: number) {
  return new LlmTunnelPool({ env: ENV, maxSessions, factory: f.factory })
}

describe('LlmTunnelPool', () => {
  test('并发两请求走两条连接：各自 session/new，帧互不串', async () => {
    const f = multiFake()
    const pool = makePool(f, 4)
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    await Bun.sleep(0) // 首 client 握手完成（探测期不扩容，见下一用例）
    const p2 = pool.complete({ n: 2 }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    expect(f.gens.length).toBe(2)
    expect(completeFrameOf(f.gens[0]).params.body).toEqual({ n: 1 })
    expect(completeFrameOf(f.gens[1]).params.body).toEqual({ n: 2 })
    // 两条连接各自建会话（都不带 user_session_id），服务端各给一个不同的会话 id
    expect(f.gens[0].sent.find((x: any) => x.method === 'session/new').params.user_session_id).toBeUndefined()
    expect(f.gens[1].sent.find((x: any) => x.method === 'session/new').params.user_session_id).toBeUndefined()
    expect(completeFrameOf(f.gens[0]).params.sessionId).not.toBe(completeFrameOf(f.gens[1]).params.sessionId)
    settle(f.gens[1])
    expect(await p2).toEqual({ stopReason: 'stop' })
    settle(f.gens[0])
    expect(await p1).toEqual({ stopReason: 'stop' })
  })

  test('探测不扩容：首 client 握手未完成时并发请求入池级队列，不触发第二次 dial；就绪后自动扩容并发执行', async () => {
    const f = multiFake({ manualSessionNew: true })
    const pool = makePool(f, 4)
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    const p2 = pool.complete({ n: 2 }, { clientRequestId: 'r2' })
    await Bun.sleep(0) // 首 client 卡在 session/new（手动放行前）——探测期不扩容
    expect(f.gens.length).toBe(1)
    // 手动放行握手：session/new 回显 → initialize 自动应答 → onReady → drain → 扩容执行 p2（无需等 p1 收尾）
    const sn = f.gens[0].sent.find((x: any) => x.method === 'session/new')
    f.gens[0].reply({ jsonrpc: '2.0', id: sn.id, result: { sessionId: sn.params.user_session_id ?? f.gens[0].serverSid } })
    await Bun.sleep(0)
    expect(f.gens.length).toBe(2)
    // 第二连接的握手同样手动放行
    const sn2 = f.gens[1].sent.find((x: any) => x.method === 'session/new')
    f.gens[1].reply({ jsonrpc: '2.0', id: sn2.id, result: { sessionId: sn2.params.user_session_id ?? f.gens[1].serverSid } })
    await Bun.sleep(0)
    expect(completeFrameOf(f.gens[1]).params.body).toEqual({ n: 2 })
    settle(f.gens[0])
    settle(f.gens[1])
    expect(await p1).toEqual({ stopReason: 'stop' })
    expect(await p2).toEqual({ stopReason: 'stop' })
  })

  test('池满排队 + work-stealing：第三请求不绑定 client，先空闲者取走', async () => {
    const f = multiFake()
    const pool = makePool(f, 2)
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const p2 = pool.complete({ n: 2 }, { clientRequestId: 'r2' })
    await Bun.sleep(0)
    const p3 = pool.complete({ n: 3 }, { clientRequestId: 'r3' })
    await Bun.sleep(0)
    // 池满（N=2），p3 在池级队列，两连接都还没有第二个 complete 帧
    expect(f.gens.length).toBe(2)
    expect(completeFrameOf(f.gens[0], 1)).toBeUndefined()
    expect(completeFrameOf(f.gens[1], 1)).toBeUndefined()
    // client2 先收尾 → p3 落到 client2（非分发时绑定）
    settle(f.gens[1], 0)
    expect(await p2).toEqual({ stopReason: 'stop' })
    await Bun.sleep(0)
    expect(completeFrameOf(f.gens[1], 1).params.body).toEqual({ n: 3 })
    expect(completeFrameOf(f.gens[0], 1)).toBeUndefined()
    settle(f.gens[0], 0)
    settle(f.gens[1], 1)
    expect(await p1).toEqual({ stopReason: 'stop' })
    expect(await p3).toEqual({ stopReason: 'stop' })
  })

  test('sticky 全池生效：-32601 后在途队列全拒、后续请求不再拨号', async () => {
    const f = multiFake({ completeError: { code: -32601, message: 'Method not found', data: {} } })
    const pool = makePool(f, 2)
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    const pQueued = pool.complete({ n: 2 }, { clientRequestId: 'r2' }) // 探测期入队
    // 立即挂 no-op catch：队列 flush 的 reject 可能早于 .rejects 断言挂载（防误报未处理拒绝）
    p1.catch(() => {})
    pQueued.catch(() => {})
    await expect(p1).rejects.toBeInstanceOf(LlmTunnelUnavailable)
    await expect(pQueued).rejects.toBeInstanceOf(LlmTunnelUnavailable)
    const dials = f.gens.length
    await expect(pool.complete({ n: 3 }, { clientRequestId: 'r3' })).rejects.toBeInstanceOf(LlmTunnelUnavailable)
    expect(f.gens.length).toBe(dials) // 不再拨号
    expect(await pool.available()).toBe(false)
  })

  test('N=1 等价：串行、队首失败不卡队列、排队中 abort 出队不发帧', async () => {
    const f = multiFake()
    const pool = makePool(f, 1)
    const ac = new AbortController()
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const p2 = pool.complete({ n: 2 }, { clientRequestId: 'r2' })
    const pAborted = pool.complete({ n: 3 }, { clientRequestId: 'r3', signal: ac.signal })
    await Bun.sleep(0)
    expect(f.gens.length).toBe(1) // 不扩容
    expect(completeFrameOf(f.gens[0], 1)).toBeUndefined() // p2 排队中
    ac.abort()
    await expect(pAborted).rejects.toThrow(/aborted while queued/)
    // 队首以错误收尾，不卡后续
    const req1 = completeFrameOf(f.gens[0], 0)
    f.gens[0].reply({ jsonrpc: '2.0', id: req1.id, error: { code: -32050, message: 'upstream', data: { status: 500, error: {} } } })
    await expect(p1).rejects.toBeInstanceOf(LlmTunnelUpstreamError)
    await Bun.sleep(0)
    expect(completeFrameOf(f.gens[0], 1).params.body).toEqual({ n: 2 })
    settle(f.gens[0], 1)
    expect(await p2).toEqual({ stopReason: 'stop' })
    // 被 abort 的请求不补发
    expect(f.gens[0].sent.filter((x: any) => x.method === '_aicoda.tech/llm/complete').length).toBe(2)
    expect(f.gens[0].sent.some((x: any) => x.method === 'session/cancel')).toBe(false)
  })

  test('执行中 abort：session/cancel 只出现在所属连接', async () => {
    const f = multiFake()
    const pool = makePool(f, 2)
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    const ac = new AbortController()
    const p2 = pool.complete({ n: 2 }, { clientRequestId: 'r2', signal: ac.signal })
    await Bun.sleep(0)
    expect(f.gens.length).toBe(2)
    ac.abort()
    await expect(p2).rejects.toThrow(/abort/i)
    expect(f.gens[1].sent.some((x: any) => x.method === 'session/cancel')).toBe(true)
    expect(f.gens[0].sent.some((x: any) => x.method === 'session/cancel')).toBe(false)
    settle(f.gens[0])
    expect(await p1).toEqual({ stopReason: 'stop' })
  })

  /**
   * drain() 是从**上一个 job 的 .finally() 续体**（或 onReady 拨号完成回调）里调的，其 ALS 属于
   * 别人。排队请求若不回放提交者上下文，client 的 rebindSessionId 会绑到那个别人的会话 ⇒
   * 该连接后续的 connect / session_new / cancel / closed / heartbeat_dead 全部记进另一个 tab
   * 的日志（codex R5 P2）。本例用「池上限 1 ⇒ 第二个必排队」构造该时序。
   */
  test('排队请求在提交者的 thread 上下文里派发（连接级日志不记到别的 tab）', async () => {
    const logs: Array<{ message: unknown; route: string | undefined }> = []
    setThreadSessionId('T-A', 'sess-A')
    setThreadSessionId('T-B', 'sess-B')
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev, route) => logs.push({ message: ev.message, route }))
    try {
      const f = multiFake()
      const pool = makePool(f, 1) // 上限 1：第二个请求必进池级队列
      const p1 = runInThread({ threadId: 'T-A', turnGeneration: 1 }, () =>
        pool.complete({ n: 1 }, { clientRequestId: 'r1' }),
      )
      await Bun.sleep(0)
      const p2 = runInThread({ threadId: 'T-B', turnGeneration: 1 }, () =>
        pool.complete({ n: 2 }, { clientRequestId: 'r2' }),
      )
      await Bun.sleep(0)
      expect(f.gens.length).toBe(1) // 确实没扩容，走的是排队路径

      settle(f.gens[0], 0) // job1 收尾 → 在 job1 的续体里 drain 出 job2
      await p1
      await Bun.sleep(0)
      settle(f.gens[0], 1)
      await p2
      await Bun.sleep(0)

      f.gens[0].closeFromServer() // 连接级事件：记在谁头上？
      await Bun.sleep(0)
      const closed = logs.filter((l) => l.message === 'llm_tunnel_closed')
      expect(closed.length).toBeGreaterThan(0)
      // 最近一次使用该连接的是 B；不回放上下文时这里会是 A（job1 的续体上下文）
      expect(closed.at(-1)!.route).toBe('sess-B')
    } finally {
      setTunnelLogSinkForTest(null)
      clearThreadSessionId('T-A')
      clearThreadSessionId('T-B')
    }
  })

  /**
   * 只 pin ctx 不够：回放 ctx 后 rebindSessionId 仍要查 threadSessionIds Map，而排队期间用户
   * 关掉该 tab（thread/stop → teardownThread → clearThreadSessionId）就查不到 —— 于是
   * boundSessionId **保留上一个 tab 的值**，该连接后续的 closed / heartbeat_dead / cancel
   * 全串进别人的会话。透传解析后的字符串才不受映射生命周期影响（内部 sweep 同族第 3 条）。
   */
  test('排队期间 thread 拆除：透传的 hostSessionId 仍钉住归属（此时 ctx 回放已查不到映射）', async () => {
    const logs: Array<{ message: unknown; route: string | undefined }> = []
    setThreadSessionId('T-A2', 'sess-A2')
    setThreadSessionId('T-B2', 'sess-B2')
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev, route) => logs.push({ message: ev.message, route }))
    try {
      const f = multiFake()
      const pool = makePool(f, 1)
      const p1 = runInThread({ threadId: 'T-A2', turnGeneration: 1 }, () =>
        pool.complete({ n: 1 }, { clientRequestId: 'r1', hostSessionId: 'sess-A2' }),
      )
      await Bun.sleep(0)
      const p2 = runInThread({ threadId: 'T-B2', turnGeneration: 1 }, () =>
        pool.complete({ n: 2 }, { clientRequestId: 'r2', hostSessionId: 'sess-B2' }),
      )
      await Bun.sleep(0)
      clearThreadSessionId('T-B2') // 排队期间用户关掉 tab B

      settle(f.gens[0], 0)
      await p1
      await Bun.sleep(0)
      settle(f.gens[0], 1)
      await p2
      await Bun.sleep(0)

      f.gens[0].closeFromServer()
      await Bun.sleep(0)
      const closed = logs.filter((l) => l.message === 'llm_tunnel_closed')
      expect(closed.at(-1)!.route).toBe('sess-B2') // 不透传字符串时这里会退回 sess-A2
    } finally {
      setTunnelLogSinkForTest(null)
      clearThreadSessionId('T-A2')
      clearThreadSessionId('T-B2')
    }
  })
})

describe('cacheControlSupported（design §4）', () => {
  function fakeWithCaps(caps: unknown) {
    const factory = async (_url: string, ev: AcpSocketEvents) => ({
      send(data: string) {
        const frame = JSON.parse(data)
        if (frame.method === 'session/new') queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: frame.params.user_session_id ?? 'session_srv1' } })))
        else if (frame.method === 'initialize') queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: caps } })))
      },
      close() { ev.onClose(1000) },
    })
    return { factory }
  }

  test('广告 llmTunnelCacheControl:true → 池 cacheControlSupported() true', async () => {
    const pool = new LlmTunnelPool({ env: ENV, maxSessions: 2, factory: fakeWithCaps({ _meta: { 'aicoda.tech': { llmTunnel: true, llmTunnelCacheControl: true } } }).factory })
    expect(await pool.available()).toBe(true)
    expect(pool.cacheControlSupported()).toBe(true)
  })

  test('未广告（acp_ade 现状）→ false（安全侧不携带）', async () => {
    const pool = new LlmTunnelPool({ env: ENV, maxSessions: 2, factory: fakeWithCaps({}).factory })
    expect(await pool.available()).toBe(true)
    expect(pool.cacheControlSupported()).toBe(false)
  })
})

describe('multimodalSupported（spec 2026-08-04 §5）', () => {
  /** 能力放 agentCapabilities 根（adeworker format_initialize_response 的真实形状）。 */
  function fakeWithAgentCaps(agentCaps: unknown) {
    const factory = async (_url: string, ev: AcpSocketEvents) => ({
      send(data: string) {
        const frame = JSON.parse(data)
        if (frame.method === 'session/new') queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: frame.params.user_session_id ?? 'session_srv1' } })))
        else if (frame.method === 'initialize') queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, agentCapabilities: agentCaps } })))
      },
      close() { ev.onClose(1000) },
    })
    return { factory }
  }

  test('池委托探针 client：image+契约键 → supported', async () => {
    const pool = new LlmTunnelPool({
      env: ENV,
      maxSessions: 2,
      factory: fakeWithAgentCaps({ promptCapabilities: { image: true }, _meta: { 'aicoda.tech': { multimodalParse: true } } }).factory,
    })
    expect(await pool.available()).toBe(true)
    expect(pool.multimodalSupported()).toBe('supported')
  })

  test('池未拨号（无 client）→ unknown', () => {
    const pool = new LlmTunnelPool({ env: ENV, maxSessions: 2, factory: fakeWithAgentCaps({}).factory })
    expect(pool.multimodalSupported()).toBe('unknown')
  })
})

describe('resolveMaxSessions', () => {
  test('缺省/非法回默认 8，合法值生效，min 1', () => {
    expect(resolveMaxSessions(undefined)).toBe(8)
    expect(resolveMaxSessions('')).toBe(8)
    expect(resolveMaxSessions('0')).toBe(8)
    expect(resolveMaxSessions('-2')).toBe(8)
    expect(resolveMaxSessions('abc')).toBe(8)
    expect(resolveMaxSessions('1')).toBe(1)
    expect(resolveMaxSessions('16')).toBe(16)
  })
})

/**
 * 拨号退避（improvement#43 评论「缺陷二」），池级单一状态。
 *
 * ⚠️ 状态在池上而不是 client 上，是评审三轮后换的架构：per-client 版本要求「探针选谁」「派给谁」
 * 「退避记在谁头上」三者始终对齐，而池的探针恒钉 clients[0]、派发按 isBusy，两套独立选择逻辑
 * 永远对不齐——对齐探测面就露出派发面（请求派回刚拨不通的 client、付满死线后硬失败，比不做
 * 退避更糟），对齐派发面又会主动优先选半开 socket。
 *
 * 判据按**本次拨号实际耗时**收，不按失败发生在哪一段：握手期死线同样进退避，毫秒级的
 * ECONNREFUSED / DNS 失败不进（对它们退避省下的等待是 0，代价却是把瞬态抖动放大成整窗口锁定）。
 */
describe('拨号退避（池级）', () => {
  /** 慢失败：耗掉 elapsedMs 才抛，模拟「真付了死线」 */
  function slowDownFactory(elapsedMs: number) {
    let dials = 0
    return {
      get dials() {
        return dials
      },
      factory: async () => {
        dials++
        await new Promise((r) => setTimeout(r, elapsedMs))
        throw new Error('llm tunnel timeout after 15000ms')
      },
    }
  }

  /** 快失败：毫秒级返回，模拟 ECONNREFUSED / DNS NXDOMAIN */
  function fastDownFactory() {
    let dials = 0
    return {
      get dials() {
        return dials
      },
      factory: async () => {
        dials++
        throw new Error('ws connect failed: Failed to connect')
      },
    }
  }

  const BACKOFF = { dialBackoffMs: 60_000, backoffMinElapsedMs: 10 }

  test('付满死线的拨号失败 → 进退避，窗口内不重复拨号', async () => {
    const f = slowDownFactory(20)
    const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, ...BACKOFF })
    expect(await pool.available()).toBe(false)
    expect(await pool.available()).toBe(false)
    expect(await pool.available()).toBe(false)
    expect(f.dials).toBe(1)
  })

  test('毫秒级失败 → 不进退避，逐次重拨（省下的等待是 0，不该付锁定代价）', async () => {
    const f = fastDownFactory()
    const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, ...BACKOFF })
    expect(await pool.available()).toBe(false)
    expect(await pool.available()).toBe(false)
    expect(await pool.available()).toBe(false)
    expect(f.dials).toBe(3)
  })

  test('握手期死线（socket 建成但 session/new 不应答）→ 同样进退避', async () => {
    let dials = 0
    const factory = async () => {
      dials++
      return { send: () => {}, close: () => {} } // 收下帧但永不应答
    }
    const pool = new LlmTunnelPool({ env: ENV, factory, ...BACKOFF, connectTimeoutMs: 30 })
    expect(await pool.available()).toBe(false)
    expect(dials).toBe(1)
    expect(await pool.available()).toBe(false)
    expect(dials).toBe(1) // 第二次被退避挡住，没有再付一遍死线
  })

  test('窗口到期后重试（不引入需要重启才能解封的状态）', async () => {
    const f = slowDownFactory(20)
    const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, dialBackoffMs: 1, backoffMinElapsedMs: 10 })
    expect(await pool.available()).toBe(false)
    await Bun.sleep(5)
    expect(await pool.available()).toBe(false)
    expect(f.dials).toBe(2)
  })

  test('窗口为 0 = 关闭本机制，逐次拨号（逃生口）', async () => {
    const f = slowDownFactory(20)
    const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, dialBackoffMs: 0, backoffMinElapsedMs: 10 })
    expect(await pool.available()).toBe(false)
    expect(await pool.available()).toBe(false)
    expect(f.dials).toBe(2)
  })

  /**
   * 清零的唯一可达时机是「探针握着活连接」那条早退分支 —— 窗口内 available() 不拨号，走不到
   * 记账。所以这条用例必须在**窗口仍有效**时让 clients[0] 拿到活 socket（借 complete，它按设计
   * 不受退避约束），再验证退避已解除。已做反证：去掉早退分支里的清零，本例 FAIL。
   */
  test('探针握着活连接即解除退避（窗口仍有效时）', async () => {
    let down = true
    let dials = 0
    const f = multiFake()
    const factory = async (url: string, ev: AcpSocketEvents) => {
      dials++
      if (down) {
        await new Promise((r) => setTimeout(r, 20))
        throw new Error('llm tunnel timeout after 15000ms')
      }
      return f.factory(url, ev)
    }
    const pool = new LlmTunnelPool({ env: ENV, factory, dialBackoffMs: 60_000, backoffMinElapsedMs: 10 })

    expect(await pool.available()).toBe(false) // 失败 → 进退避（60s，远未到期）
    expect(dials).toBe(1)
    expect(await pool.available()).toBe(false) // 窗口内不拨号
    expect(dials).toBe(1)

    // complete 不受退避约束，在窗口内把连接拨起来
    down = false
    const p1 = pool.complete({ n: 1 }, { clientRequestId: 'r1' })
    await Bun.sleep(0)
    settle(f.gens[0])
    await p1
    expect(dials).toBe(2)

    // 探针握着活连接 → 判可达且解除退避；断线后应能立刻重拨（退避没解除的话会被 60s 窗口挡住）
    expect(await pool.available()).toBe(true)
    f.gens[0].closeFromServer()
    await Bun.sleep(0)
    down = true
    expect(await pool.available()).toBe(false)
    expect(dials).toBe(3) // 真去拨了 = 退避确实被解除过
  })

  /**
   * 关兜底档下 available()=false 的下游是 400 硬失败（x-should-retry:false）。整体关掉退避会让
   * 含图 turn 在能力探测与 tunnelFetch 两处各付一遍死线；长窗口又会把瞬态失败放大成确定性
   * 不可用。取 min(配置值, 5s)。
   */
  test('关掉 SSE 兜底时窗口收缩到上限，但不整体关掉', async () => {
    const prev = process.env.LOOM_LLM_TUNNEL_FALLBACK
    process.env.LOOM_LLM_TUNNEL_FALLBACK = '0'
    try {
      const f = slowDownFactory(20)
      // 配置窗口 60s、关兜底档上限 30ms：必须按上限收缩，不能沿用 60s、也不能整体关掉
      const pool = new LlmTunnelPool({
        env: ENV,
        factory: f.factory,
        dialBackoffMs: 60_000,
        backoffMinElapsedMs: 10,
        fallbackDisabledBackoffMs: 30,
      })
      expect(await pool.available()).toBe(false)
      // 上限内：挡住（整体关掉的话这里会重拨 → dials 2）
      expect(await pool.available()).toBe(false)
      expect(f.dials).toBe(1)
      // 跨过上限：放行（没收缩、沿用 60s 的话这里仍被挡 → dials 仍 1）
      await Bun.sleep(35)
      expect(await pool.available()).toBe(false)
      expect(f.dials).toBe(2)
    } finally {
      if (prev === undefined) delete process.env.LOOM_LLM_TUNNEL_FALLBACK
      else process.env.LOOM_LLM_TUNNEL_FALLBACK = prev
    }
  })

  test('兜底开着时不收缩（同样配置下 30ms 后仍被 60s 窗口挡住）', async () => {
    const f = slowDownFactory(20)
    const pool = new LlmTunnelPool({
      env: ENV,
      factory: f.factory,
      dialBackoffMs: 60_000,
      backoffMinElapsedMs: 10,
      fallbackDisabledBackoffMs: 30,
    })
    expect(await pool.available()).toBe(false)
    await Bun.sleep(35)
    expect(await pool.available()).toBe(false)
    expect(f.dials).toBe(1) // 收缩只在关兜底档生效
  })

  test('关兜底档只收缩窗口，显式关闭仍是关闭', async () => {
    const prev = process.env.LOOM_LLM_TUNNEL_FALLBACK
    process.env.LOOM_LLM_TUNNEL_FALLBACK = '0'
    try {
      const f = slowDownFactory(20)
      const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, dialBackoffMs: 0, backoffMinElapsedMs: 10 })
      expect(await pool.available()).toBe(false)
      expect(await pool.available()).toBe(false)
      expect(f.dials).toBe(2) // 0 = 关闭，关兜底档不得把它放大成 5s
    } finally {
      if (prev === undefined) delete process.env.LOOM_LLM_TUNNEL_FALLBACK
      else process.env.LOOM_LLM_TUNNEL_FALLBACK = prev
    }
  })

  test('env 覆盖窗口（构造入参缺省时才读它）', async () => {
    const prev = process.env.LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS
    process.env.LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS = '0'
    try {
      const f = slowDownFactory(20)
      const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, backoffMinElapsedMs: 10 })
      expect(await pool.available()).toBe(false)
      expect(await pool.available()).toBe(false)
      expect(f.dials).toBe(2)
    } finally {
      if (prev === undefined) delete process.env.LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS
      else process.env.LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS = prev
    }
  })

  test('非法 env 值回落默认窗口（退避仍生效）', () => {
    expect(resolveDialBackoffMs(undefined)).toBe(60_000)
    expect(resolveDialBackoffMs('')).toBe(60_000)
    expect(resolveDialBackoffMs('abc')).toBe(60_000)
    expect(resolveDialBackoffMs('-1')).toBe(60_000)
    expect(resolveDialBackoffMs('1e999')).toBe(60_000)
    expect(resolveDialBackoffMs('0')).toBe(0)
    expect(resolveDialBackoffMs(' 5000 ')).toBe(5000)
  })

  /** 退避命中时没有发生拨号，不能记 connect_failed（按事件名统计会把退避算成失败） */
  test('退避命中记 connect_cooldown 而不是 connect_failed', async () => {
    const events: Record<string, unknown>[] = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((e) => events.push(e))
    try {
      const f = slowDownFactory(20)
      const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, ...BACKOFF })
      expect(await pool.available()).toBe(false)
      events.length = 0
      expect(await pool.available()).toBe(false)
      expect(events.some((e) => e.message === 'llm_tunnel_connect_failed')).toBe(false)
      expect(events.some((e) => e.message === 'llm_tunnel_connect_cooldown')).toBe(true)
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })
})
