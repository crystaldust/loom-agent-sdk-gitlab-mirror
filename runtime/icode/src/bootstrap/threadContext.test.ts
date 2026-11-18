import { describe, it, expect } from 'bun:test'
import { runInThread, currentThreadContext, currentThreadId } from './threadContext.js'

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const nextTick = () => new Promise<void>((r) => setImmediate(r))

/**
 * Phase 2a 守护：threadContext per-thread 隔离（北极星 daemon 地基）。
 * 这是 Phase 0 spike 的生产版——对真实模块断言同款不变式：并发隔离 + legacy 回落 + 跨 turn 共享回调显式带 threadId。
 */
describe('threadContext (Phase 2a)', () => {
  it('legacy 路径（未包裹）currentThread* 返回 undefined', () => {
    expect(currentThreadContext()).toBeUndefined()
    expect(currentThreadId()).toBeUndefined()
  })

  it('runInThread 内能取到本 thread context', () => {
    const out = runInThread({ threadId: 't1' }, () => currentThreadId())
    expect(out).toBe('t1')
    // 退出后回落
    expect(currentThreadId()).toBeUndefined()
  })

  it('并发交错的 thread 跨 await/setTimeout/setImmediate/Promise.all 不串', async () => {
    async function run(threadId: string, stagger: number): Promise<string[]> {
      return runInThread({ threadId }, async () => {
        const seen: string[] = [currentThreadId()!]
        await delay(stagger)
        seen.push(currentThreadId()!)
        await nextTick()
        seen.push(currentThreadId()!)
        await Promise.all([delay(2), nextTick(), delay(stagger + 1)])
        seen.push(currentThreadId()!)
        const nested = await (async () => { await delay(1); await nextTick(); return currentThreadId()! })()
        seen.push(nested)
        return seen
      })
    }
    const [a, b] = await Promise.all([run('A', 3), run('B', 5)])
    expect(a).toEqual(['A', 'A', 'A', 'A', 'A'])
    expect(b).toEqual(['B', 'B', 'B', 'B', 'B'])
  })

  it('10 路高并发各自隔离', async () => {
    const out = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        runInThread({ threadId: `s${i}` }, async () => {
          await delay((i % 4) + 1)
          await nextTick()
          const a = currentThreadId()
          await Promise.all([delay(1), nextTick()])
          return a === `s${i}` && currentThreadId() === `s${i}`
        }),
      ),
    )
    expect(out.every(Boolean)).toBe(true)
  })

  it('已知丢失模式：als 外注册的 deferred 回调回落 undefined，不误挂并发 thread', async () => {
    let deferredSaw: string | undefined | null = null
    const deferred = new Promise<void>((resolve) => {
      setTimeout(() => { deferredSaw = currentThreadId(); resolve() }, 6)
    })
    await Promise.all([
      deferred,
      runInThread({ threadId: 'A' }, () => delay(10)),
    ])
    // 启动期/未包裹回调看到 undefined（全局回落），不会误挂到并发的 thread A。
    // → Phase 2c：跨 turn 共享的全局 timer/EventEmitter 必须显式带 threadId。
    expect(deferredSaw).toBeUndefined()
  })
})
