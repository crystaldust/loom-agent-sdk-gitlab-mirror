import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flushSessionLog } from '../../../sessionLogger.js'
import {
  resetTunnelLogThrottleForTest,
  setTunnelLogSinkForTest,
  throttleSizeForTest,
  setTunnelLogThrottleWindowForTest,
  tunnelLog,
} from '../tunnelLog.js'

const captured: Record<string, unknown>[] = []
/** 每条事件**实际用于落盘路由**的 sessionId（与 captured 同下标）。 */
const routes: (string | undefined)[] = []

function collect(): void {
  captured.length = 0
  routes.length = 0
  resetTunnelLogThrottleForTest()
  setTunnelLogSinkForTest((ev, route) => {
    captured.push(ev)
    routes.push(route)
  })
}

afterEach(() => {
  setTunnelLogSinkForTest(null)
  setTunnelLogThrottleWindowForTest(null)
})

describe('tunnelLog', () => {
  test('落 cli_event：message 为枚举值、level 与 meta 透传', () => {
    collect()
    tunnelLog('llm_tunnel_connect', { host: 'gw.example.com', connectMs: 42 })
    expect(captured.length).toBe(1)
    expect(captured[0].type).toBe('cli_event')
    expect(captured[0].message).toBe('llm_tunnel_connect')
    expect(captured[0].level).toBe('info')
    expect(captured[0].meta).toEqual({ host: 'gw.example.com', connectMs: 42 })
    expect(typeof captured[0].sessionId).toBe('string')
  })

  test('meta 的 string 值在出口过 sanitizeErrorText —— 凭证不得明文落盘', () => {
    collect()
    tunnelLog(
      'llm_tunnel_connect_failed',
      {
        error: 'connect refused, sent Authorization: Bearer sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF',
        port: 443,
      },
      { level: 'warn' },
    )
    const meta = captured[0].meta as Record<string, unknown>
    expect(String(meta.error)).not.toContain('sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF')
    expect(meta.port).toBe(443) // 非 string 原样透传
    expect(captured[0].level).toBe('warn')
  })

  test('meta 的 string 值被截断到 512 字符上限', () => {
    collect()
    tunnelLog('llm_tunnel_connect_failed', { error: 'x'.repeat(2000) })
    const meta = captured[0].meta as Record<string, unknown>
    expect(String(meta.error).length).toBeLessThanOrEqual(513) // 512 + 省略号
  })

  test('throttleKey：窗口内合并，窗口结束后的首条带 suppressed 计数', () => {
    collect()
    setTunnelLogThrottleWindowForTest(10_000)
    tunnelLog('llm_tunnel_fallback', { reason: 'a' }, { throttleKey: 'fb:a' })
    tunnelLog('llm_tunnel_fallback', { reason: 'a' }, { throttleKey: 'fb:a' })
    tunnelLog('llm_tunnel_fallback', { reason: 'a' }, { throttleKey: 'fb:a' })
    expect(captured.length).toBe(1) // 后两条被合并
    expect((captured[0].meta as Record<string, unknown>).suppressed).toBeUndefined()

    setTunnelLogThrottleWindowForTest(0) // 窗口立即过期
    tunnelLog('llm_tunnel_fallback', { reason: 'a' }, { throttleKey: 'fb:a' })
    expect(captured.length).toBe(2)
    expect((captured[1].meta as Record<string, unknown>).suppressed).toBe(2)
  })

  test('不同 throttleKey 互不影响', () => {
    collect()
    tunnelLog('llm_tunnel_fallback', { reason: 'a' }, { throttleKey: 'fb:a' })
    tunnelLog('llm_tunnel_fallback', { reason: 'b' }, { throttleKey: 'fb:b' })
    expect(captured.length).toBe(2)
  })

  test('throttle 表结构性封顶：条目数不随 key 品种无界增长', () => {
    collect()
    setTunnelLogThrottleWindowForTest(10_000) // 窗口内，靠条目数上限而非过期回收
    for (let i = 0; i < 600; i++) {
      tunnelLog('llm_tunnel_dialect_drift', { what: `k${i}` }, { throttleKey: `drift:k${i}` })
    }
    // 600 个不同 key 全部首次必发；表本身不得留 600 条
    expect(captured.length).toBe(600)
    expect(throttleSizeForTest()).toBeLessThanOrEqual(256)
  })

  test('opts.sessionId 显式绑定优先（脱离 ALS 的定时器回调用它，防落 _orphan 桶）', () => {
    collect()
    tunnelLog('llm_tunnel_heartbeat_dead', { intervalMs: 30000 }, { level: 'warn', sessionId: 'bound-sid' })
    expect(captured[0].sessionId).toBe('bound-sid')
    // 内容字段对还不够：落盘路径由 sessionLogger 从当前 ALS/env 重新解析，只设 ev.sessionId
    // 会「内容说 bound-sid、文件却写进 _orphan」。这里钉住实际用于路由的那个值。
    expect(routes[0]).toBe('bound-sid')
  })

  test('嵌套 meta 的 string 也过脱敏（落盘端对 meta.* 零自动擦除，此处是唯一保险）', () => {
    collect()
    const SECRET = 'Bearer sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF'
    tunnelLog('llm_tunnel_connect_failed', {
      upstream: { error: SECRET }, // 嵌套对象
      hosts: [SECRET], // 数组元素
      depth: { a: { b: { c: SECRET } } }, // 深层
    })
    const dumped = JSON.stringify(captured[0].meta)
    expect(dumped).not.toContain('sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF')
    expect(dumped).toContain('***')
  })

  test('嵌套超过深度上限塌成标记，不无限展开', () => {
    collect()
    tunnelLog('llm_tunnel_connect', { a: { b: { c: { d: { e: 'deep' } } } } })
    expect(JSON.stringify(captured[0].meta)).toContain('[depth]')
  })

  test('非 plain object（Error）降级为脱敏字符串，不被 Object.entries 清成 {}', () => {
    collect()
    tunnelLog('llm_tunnel_connect_failed', {
      cause: new Error('boom Bearer sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF'),
    })
    const cause = String((captured[0].meta as Record<string, unknown>).cause)
    expect(cause).toContain('boom') // Object.entries 会把 Error 清成 {}，这条钉住不许那样
    expect(cause).not.toContain('sk-ant-api03-DEADBEEFDEADBEEFDEADBEEF')
  })

  test('meta 不可序列化 / sink 抛错都不上抛（日志副作用绝不上控制流）', () => {
    collect()
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => tunnelLog('llm_tunnel_connect', circular)).not.toThrow()
    // 仅断言 not.toThrow 不够：tunnelLog 的兜底 catch 会吞掉朴素递归的 RangeError，
    // 日志被静默丢弃也「不抛」。必须钉住事件仍然产出。
    expect(captured.length).toBe(1)
    // meta 自身就是那个自引用对象：第一层展开出 self，第二层撞见同一对象 → 标记后停
    expect(captured[0].meta).toEqual({ self: { self: '[circular]' } })

    setTunnelLogSinkForTest(() => {
      throw new Error('sink boom')
    })
    expect(() => tunnelLog('llm_tunnel_connect', { a: 1 })).not.toThrow()
  })
})

describe('tunnelLog 落盘归属（真实出口，不注 sink）', () => {
  /**
   * 这条必须走真实 sessionLogger：sink 版只能看到事件字段，而本缺陷的形态恰恰是
   * 「事件体写着 bound-sid、文件却落进 _orphan」—— 只断言字段的测试是假绿灯（codex R1 P2）。
   */
  test('显式 sessionId 决定 jsonl 文件名，而非当前 ALS/env 上下文', async () => {
    const prevDir = process.env.LOOM_CONFIG_DIR
    const prevSid = process.env.LOOM_SESSION_ID
    const tmp = mkdtempSync(join(tmpdir(), 'tunnellog-route-'))
    process.env.LOOM_CONFIG_DIR = tmp
    process.env.LOOM_SESSION_ID = 'ambient-wrong-session' // 上下文里是另一个会话
    setTunnelLogSinkForTest(null)
    resetTunnelLogThrottleForTest()
    try {
      tunnelLog('llm_tunnel_closed', { outstanding: 0 }, { sessionId: 'bound-route-sid' })
      await flushSessionLog()
      const day = new Date().toISOString().slice(0, 10)
      const bound = join(tmp, 'logs', 'sessions', day, 'bound-route-sid.jsonl')
      const ambient = join(tmp, 'logs', 'sessions', day, 'ambient-wrong-session.jsonl')
      expect(existsSync(bound)).toBe(true)
      expect(existsSync(ambient)).toBe(false)
      expect(readFileSync(bound, 'utf8')).toContain('llm_tunnel_closed')
    } finally {
      if (prevDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevDir
      if (prevSid === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevSid
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('隧道日志红线', () => {
  const dir = join(import.meta.dir, '..')
  const sources = readdirSync(dir).filter((n) => n.endsWith('.ts'))

  test('services/llmTunnel/ 内禁止直接调 logInfo / logError（必须经 tunnelLog 出口脱敏）', () => {
    const offenders = sources.filter((n) => /\b(logInfo|logError)\s*\(/.test(readFileSync(join(dir, n), 'utf8')))
    expect(offenders).toEqual([])
  })

  test('services/llmTunnel/ 内不再有裸 logForDebugging（一律经 tunnelLog 双写）', () => {
    const offenders = sources
      .filter((n) => n !== 'tunnelLog.ts')
      .filter((n) => /\blogForDebugging\s*\(/.test(readFileSync(join(dir, n), 'utf8')))
    expect(offenders).toEqual([])
  })

  /**
   * kernel trace hook 是**无条件**装载的（installKernelTrace / setKernelTraceHook 都不判
   * LOOM_DISABLE_TRACE_ID），抑制只发生在 traceableHttp 的 emit 出口。直取 hook 会让紧急关闭
   * 开关对隧道路径失效 —— SSE 路静默而隧道路照写（codex R1 P1）。该开关是模块加载期常量，
   * 运行时无法在同进程内翻转（traceableHttp.test.ts:112 同款说明），故以源码扫描钉死。
   */
  test('services/llmTunnel/ 内禁止直取 kernel trace hook（须经 emitKernelTraceEvent 的 DISABLED 闸）', () => {
    const offenders = sources.filter((n) =>
      /\bgetInstalledKernelTraceHook\s*\(/.test(readFileSync(join(dir, n), 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})
