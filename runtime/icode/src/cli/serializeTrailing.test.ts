import { describe, it, expect } from 'bun:test'
import { serializeTrailing } from './serializeTrailing.js'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('serializeTrailing', () => {
  it('空闲时调用立刻跑一次', async () => {
    let runs = 0
    const invoke = serializeTrailing(async () => {
      runs++
    })
    await invoke()
    expect(runs).toBe(1)
  })

  it('不并发：in-flight 期间不会起第二次执行', async () => {
    const gate = deferred()
    let started = 0
    const invoke = serializeTrailing(async () => {
      started++
      await gate.promise
    })
    void invoke()
    void invoke()
    void invoke()
    expect(started).toBe(1)
    gate.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('尾部合并：in-flight 期间的 N 发只补跑一次，且一定跑在最后一发之后', async () => {
    const gates = [deferred(), deferred()]
    let started = 0
    const invoke = serializeTrailing(async () => {
      const gate = gates[started]
      started++
      await gate?.promise
    })

    const first = invoke()
    const joined = [invoke(), invoke(), invoke()]
    expect(started).toBe(1)

    gates[0]!.resolve()
    await first
    await new Promise((r) => setTimeout(r, 0))
    // 三发合并成一次尾部执行（而不是 3 次），也不是「搭上第一次」（那样 started 会停在 1）
    expect(started).toBe(2)

    gates[1]!.resolve()
    await Promise.all(joined)
    expect(started).toBe(2)
  })

  it('尾部执行结束后回到空闲：新调用重新起一次', async () => {
    let runs = 0
    const invoke = serializeTrailing(async () => {
      runs++
    })
    await invoke()
    await invoke()
    expect(runs).toBe(2)
  })

  it('run 抛错不卡死：仍会清位并触发尾部执行', async () => {
    const gate = deferred()
    let started = 0
    const invoke = serializeTrailing(async () => {
      started++
      if (started === 1) {
        await gate.promise
        throw new Error('boom')
      }
    })

    const first = invoke()
    const trailing = invoke()
    gate.reject(new Error('boom'))
    await expect(first).rejects.toThrow()
    await trailing
    expect(started).toBe(2)

    // 失败后仍可正常再跑
    await invoke()
    expect(started).toBe(3)
  })
})
