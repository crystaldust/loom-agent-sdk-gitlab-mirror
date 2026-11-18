import { describe, it, expect } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'

/**
 * Phase 0 spike（北极星 app-server 终态架构的可行性门）：验证 AsyncLocalStorage 能否为 icode 内核
 * 做 per-thread STATE 隔离——即「一个长驻 daemon 同时跑多 thread，每 thread 看到自己的 sessionId/cwd/
 * model，不串」。这是整个 Phase 6 塌缩的命门：STATE 是 1758 行模块级单例（state.ts:429）+ 209 个
 * accessor，getSessionId 有 291 个 callsite。若 ALS 隔离不可行，北极星降级为「宿主保留状态、只塌 translator」。
 *
 * 本测试**不碰真实 STATE**（那是 Phase 2 的主线改造），只用一个最小 ALS 模型复刻内核的访问模式，
 * 经验性回答 go/no-go + 钉住 Phase 2 必须遵守的不变式（turn 执行包 als.run / 跨 turn 共享资源显式带 threadId）。
 *
 * 结论锚点见 docs/specs 的 Phase 6 plan「Phase 0 决策」节。
 */

type ThreadCtx = { sessionId: string; cwd: string }
const als = new AsyncLocalStorage<ThreadCtx>()

// 复刻内核 getSessionId() 的「双轨」语义：als 有 context 用之，否则回落全局
// （保留 legacy --print 单会话路径不破——thread zero 即全局）。
const GLOBAL: ThreadCtx = { sessionId: 'global-legacy', cwd: '/legacy' }
const getSessionId = (): string => als.getStore()?.sessionId ?? GLOBAL.sessionId
const getCwd = (): string => als.getStore()?.cwd ?? GLOBAL.cwd

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const nextTick = () => new Promise<void>((r) => setImmediate(r))

describe('Phase 0 spike: ALS per-thread STATE 隔离可行性', () => {
  it('两个并发 thread 跨 await/setTimeout/setImmediate/Promise.all/嵌套 async 边界不串', async () => {
    const seen: Record<string, { sid: string[]; cwd: string[] }> = {
      A: { sid: [], cwd: [] },
      B: { sid: [], cwd: [] },
    }
    async function runThread(name: 'A' | 'B', ctx: ThreadCtx, stagger: number) {
      await als.run(ctx, async () => {
        seen[name].sid.push(getSessionId()); seen[name].cwd.push(getCwd())
        await delay(stagger)                                  // setTimeout 边界（交错时序）
        seen[name].sid.push(getSessionId()); seen[name].cwd.push(getCwd())
        await nextTick()                                      // setImmediate 边界
        seen[name].sid.push(getSessionId())
        await Promise.all([delay(2), nextTick(), delay(stagger + 1)])  // 并发汇合边界
        seen[name].sid.push(getSessionId())
        const nested = await (async () => { await delay(1); await nextTick(); return getSessionId() })()
        seen[name].sid.push(nested)                           // 嵌套 async 返回值
      })
    }
    // 交错时序并发跑，最大化暴露 cross-thread 污染（若 ALS 失效）
    await Promise.all([
      runThread('A', { sessionId: 'sess-A', cwd: '/repo/a' }, 3),
      runThread('B', { sessionId: 'sess-B', cwd: '/repo/b' }, 5),
    ])
    expect(seen.A.sid).toEqual(['sess-A', 'sess-A', 'sess-A', 'sess-A', 'sess-A'])
    expect(seen.B.sid).toEqual(['sess-B', 'sess-B', 'sess-B', 'sess-B', 'sess-B'])
    expect(seen.A.cwd).toEqual(['/repo/a', '/repo/a'])
    expect(seen.B.cwd).toEqual(['/repo/b', '/repo/b'])
  })

  it('10 个 thread 高并发交错仍各自隔离（压一下）', async () => {
    const out = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        als.run({ sessionId: `s${i}`, cwd: `/c${i}` }, async () => {
          await delay((i % 4) + 1)
          await nextTick()
          const a = getSessionId()
          await Promise.all([delay(1), nextTick()])
          const b = getSessionId()
          return a === `s${i}` && b === `s${i}` && getCwd() === `/c${i}`
        }),
      ),
    )
    expect(out.every(Boolean)).toBe(true)
  })

  it('legacy 路径（als 外）回落全局——单会话 --print 不破', () => {
    expect(getSessionId()).toBe('global-legacy')
    expect(getCwd()).toBe('/legacy')
  })

  it('同步 emit 的 listener 在 thread context 内能看到本 thread（synchronous 传播 OK）', async () => {
    const bus = new EventEmitter()
    let saw: string | undefined
    bus.on('evt', () => { saw = getSessionId() })
    await als.run({ sessionId: 'sess-sync', cwd: '/s' }, async () => {
      bus.emit('evt') // 同步 emit → listener 同步跑在 als.run 栈内 → 继承 context
    })
    expect(saw).toBe('sess-sync')
  })

  it('已知丢失模式：启动期（als 外）注册的 deferred 回调回落全局，不误挂并发 thread', async () => {
    // 模拟内核启动期注册的全局 timer/监听（不在任何 turn 的 als.run 内）。
    let deferredSaw: string | undefined
    const deferred = new Promise<void>((resolve) => {
      setTimeout(() => { deferredSaw = getSessionId(); resolve() }, 6)
    })
    await Promise.all([
      deferred,
      als.run({ sessionId: 'sess-A', cwd: '/a' }, () => delay(10)), // 并发制造 thread 上下文
    ])
    // 关键不变式（Phase 2 据此设计）：未包裹在 turn als.run 内的代码看到全局回落，
    // 既不崩也不会误挂到某并发 thread。所以 Phase 2 必须：①把 turn 执行整体包进 als.run；
    // ②跨 turn 共享的 EventEmitter / 全局 timer / stdout writer 必须显式携带 threadId，
    //   不能依赖 ALS 隐式传播（它们的 async context 在注册时固定）。
    expect(deferredSaw).toBe('global-legacy')
  })
})
