import type { DaemonIO, DaemonOutbound, DaemonRequest, TurnRunner } from './appServerDaemon.js'
import { runAppServerDispatch } from './appServerDaemon.js'

/**
 * appServerDaemon 控制面测试的共享 harness
 * （appServerDaemon.test.ts / appServerDaemon.robustness.test.ts 共用，勿在测试文件内再拷贝）。
 */

// 可控异步请求 channel（test 按需 push 请求 / 读 writes / close）。
export function makeChannel<T>() {
  const q: T[] = []
  let wake: (() => void) | null = null
  let closed = false
  return {
    push(x: T) { q.push(x); wake?.(); wake = null },
    close() { closed = true; wake?.(); wake = null },
    async *stream(): AsyncIterable<T> {
      for (;;) {
        if (q.length) { yield q.shift() as T; continue }
        if (closed) return
        await new Promise<void>((r) => { wake = r })
      }
    },
  }
}

export const until = async (pred: () => boolean | Promise<boolean>, tries = 400): Promise<void> => {
  for (let i = 0; i < tries; i++) {
    if (await pred()) return
    // setTimeout（非 setImmediate）轮询：让 runner 里的 setTimeout 定时器有机会在 timers 阶段触发，
    // 否则 setImmediate-heavy 轮询会在 Bun 事件循环里饿死它（turn 卡在 await setTimeout）。
    await new Promise<void>((r) => setTimeout(r, 1))
  }
  throw new Error('until() timed out')
}

export function harness(runner: TurnRunner, opts?: Parameters<typeof runAppServerDispatch>[2]) {
  const writes: DaemonOutbound[] = []
  const ch = makeChannel<DaemonRequest>()
  const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
  const done = runAppServerDispatch(io, runner, opts ?? {})
  const resultFor = (id: string | number) =>
    // biome-ignore lint/suspicious/noExplicitAny: 测试断言用宽类型
    writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: string | number; result: any } | undefined
  const errorFor = (id: string | number) =>
    // biome-ignore lint/suspicious/noExplicitAny: 测试断言用宽类型
    writes.find((w) => 'id' in w && w.id === id && 'error' in w) as { id: string | number; error: any } | undefined
  const events = () => writes.filter((w): w is Extract<DaemonOutbound, { method: 'event' }> => 'method' in w)
  return { writes, ch, done, resultFor, errorFor, events }
}

export const noopRunner: TurnRunner = async function* () { /* yields nothing */ }
