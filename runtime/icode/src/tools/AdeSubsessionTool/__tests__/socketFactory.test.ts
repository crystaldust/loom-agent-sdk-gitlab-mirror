import { describe, it, expect } from 'bun:test'
import { classifyWsConnectError, prodSocketFactory, scrubWsErrorMessage, tagConnectErrorForTest } from '../socketFactory.js'

/**
 * 建连失败诊断（improvement#43 第 4 条）。
 *
 * 原实现在 Bun 分支把 WebSocket 的 error 事件抹成写死的 'ws connect error'，而内核是 bun
 * 编译产物、生产恒走该分支 —— 客户现场三个候选原因一个都排除不掉，正是因为唯一能区分它们的
 * 字段被抹掉了。
 *
 * fixture 文案取自 2026-08-12 本机实测（bun 1.3.11 / node 的 ws），不是照着规范推的：
 * Bun 的 ErrorEvent.message / error 是 getter，Object.keys 为空但取值可用。
 */
describe('scrubWsErrorMessage', () => {
  it('Bun 文案只取 failed: 之后的成因，URL 不进日志', () => {
    const raw = "WebSocket connection to 'ws://10.0.0.5:8080/acp/connect?session_id=s1&user_id=u1' failed: Failed to connect"
    const out = scrubWsErrorMessage(raw)
    expect(out).toBe('Failed to connect')
    expect(out).not.toContain('session_id')
    expect(out).not.toContain('10.0.0.5')
  })

  it('无 failed: 分隔时把引号包起来的 URL 整段替换掉', () => {
    expect(scrubWsErrorMessage("boom on 'ws://10.0.0.5:8080/x?token=abc'")).toBe("boom on '<endpoint>'")
  })

  it('Node 文案本就不含 URL，原样返回', () => {
    expect(scrubWsErrorMessage('Unexpected server response: 401')).toBe('Unexpected server response: 401')
  })
})

describe('classifyWsConnectError', () => {
  it('Node 的 401 / 403 能分出鉴权', () => {
    expect(classifyWsConnectError('Unexpected server response: 401')).toBe('auth')
    expect(classifyWsConnectError('Unexpected server response: 403')).toBe('auth')
  })

  it('其余非 101 响应归 upgrade_rejected', () => {
    expect(classifyWsConnectError('Unexpected server response: 502')).toBe('upgrade_rejected')
    // ⚠️ Bun 拿不到 HTTP 状态码：401 在这里与 404、502 长得一模一样，只能归 upgrade_rejected。
    // 生产走的正是这一支，别在消费侧假设能拿到 auth。
    expect(classifyWsConnectError('Expected 101 status code')).toBe('upgrade_rejected')
  })

  /**
   * 这四条全部来自 2026-08-12 bun 1.3.11 实测，不是照规范推的。初版判据只收过 ECONNREFUSED
   * 一种，另外三种 Bun 文案当时全部落 unknown —— 而它们恰是 http 私有化部署最常遇到的形态
   * （内网 DNS 解析不到、反代掐连接、http 部署却留着 wss endpoint）。
   */
  it('Bun 实测的四种建连失败文案都归 network', () => {
    expect(classifyWsConnectError('Failed to connect')).toBe('network') // ECONNREFUSED
    expect(classifyWsConnectError('Connection ended')).toBe('network') // DNS 解析失败 / 握手中途断流
    expect(classifyWsConnectError('TLS handshake failed')).toBe('network') // wss 打到纯 http
    expect(classifyWsConnectError('connect ECONNREFUSED 10.0.0.5:8080')).toBe('network')
  })

  it('死线归 timeout；上下文外无法归类的才落 unknown', () => {
    expect(classifyWsConnectError('llm tunnel timeout after 15000ms')).toBe('timeout')
    expect(classifyWsConnectError('something else entirely')).toBe('unknown')
  })

  /**
   * 产生点打的标优先于文案匹配。
   *
   * ⚠️ 必须用「标与文案会给出不同答案」的输入，否则这条用例没有区分力 —— error 事件那一支上
   * 两者判据几乎相同、恒同答案，拿它做 fixture 等于在测文案兜底（初版正是这么写的，把打标
   * 整个删掉照样绿）。真正只有标能答对的是 close-before-open 那一支：reason 为空，文案里
   * 没有任何成因，类别只能由 close code 推出。
   */
  it('读产生点打的标，而不是重新猜文案', () => {
    // close-before-open 的真实文案形状：文案兜底给不出类别
    const closeMsg = 'ws connect closed before open: code=1002 reason=none'
    expect(classifyWsConnectError(closeMsg)).toBe('unknown') // 纯文案：认不出
    expect(classifyWsConnectError(tagConnectErrorForTest(closeMsg, 'upgrade_rejected'))).toBe('upgrade_rejected')

    const closeMsg1006 = 'ws connect closed before open: code=1006 reason=none'
    expect(classifyWsConnectError(closeMsg1006)).toBe('unknown')
    expect(classifyWsConnectError(tagConnectErrorForTest(closeMsg1006, 'network'))).toBe('network')

    // 标在时，文案再怎么像别的类也不改判
    expect(classifyWsConnectError(tagConnectErrorForTest('Unexpected server response: 401', 'network'))).toBe('network')
  })
})

describe('prodSocketFactory 建连失败带出成因', () => {
  const noopEvents = { onMessage: () => {}, onClose: () => {}, onError: () => {} }

  it('连不上：错误文案带成因且不含 endpoint 全串', async () => {
    // 端口 1 必然连不上，且不依赖任何外部服务
    const err = await prodSocketFactory('ws://127.0.0.1:1/acp/connect?session_id=s1', noopEvents).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    // 钉住实际走的是 error 事件那一支，不是 close 兜底那一支。原断言写成 /failed|closed before open/
    // 两支都放过，等于没钉住走的哪条路（Bun 下 error 恒先于 close 到）。
    expect((err as Error).message).toMatch(/^ws connect failed: /)
    expect((err as Error).message).not.toBe('ws connect error') // 回归：原实现抹成这一句
    expect((err as Error).message).not.toContain('session_id')
    expect(classifyWsConnectError(err)).toBe('network')
  })

  it('握手成功后运行期事件走 ev 回调，握手期 listener 不残留', async () => {
    const srv = Bun.serve({
      port: 0,
      fetch: (req, server) => (server.upgrade(req) ? undefined : new Response('no', { status: 400 })),
      websocket: {
        open: () => {},
        // 用 echo 而不是 open 时主动推：这里要验的是「握手期 listener 已摘、运行期 listener 已挂」
        // 这一次交接，echo 能覆盖同一条路径且不依赖服务端抢跑的时序。
        // 块体不是表达式体：ws.send 返回 number，箭头表达式体会让 handler 类型对不上（TS2322）。
        message: (ws, msg) => {
          ws.send(`echo:${String(msg)}`)
        },
        close: () => {},
      },
    })
    try {
      const got = Promise.withResolvers<string>()
      let closeCode: number | null | undefined
      const closed = Promise.withResolvers<void>()
      const sock = await prodSocketFactory(`ws://127.0.0.1:${srv.port}/acp/connect`, {
        onMessage: (d) => got.resolve(d),
        onClose: (c) => {
          closeCode = c
          closed.resolve()
        },
        onError: () => {},
      })
      // 握手成功即返回可用 socket，运行期的 message / close 走 ev 回调，
      // 而不是被握手期那两个 listener 抢走（它们已在 open 时摘掉）
      sock.send('ping')
      expect(await got.promise).toBe('echo:ping')
      sock.close()
      await closed.promise
      expect(typeof closeCode).toBe('number')
    } finally {
      srv.stop(true)
    }
  })

  it('服务端拒绝升级：错误文案可分类为 upgrade_rejected', async () => {
    const srv = Bun.serve({
      port: 0,
      fetch: () => new Response('unauthorized', { status: 401 }),
      websocket: { message: () => {}, open: () => {}, close: () => {} },
    })
    try {
      const err = await prodSocketFactory(`ws://127.0.0.1:${srv.port}/acp/connect`, noopEvents).catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect(classifyWsConnectError((err as Error).message)).toBe('upgrade_rejected')
    } finally {
      srv.stop(true)
    }
  })
})
