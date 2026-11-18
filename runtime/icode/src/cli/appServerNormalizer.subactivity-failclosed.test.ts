import { describe, it, expect, spyOn, beforeEach, afterEach } from 'bun:test'
import * as eventValidation from './appServerEventValidation.js'
import { AppServerNormalizer } from './appServerNormalizer.js'

/**
 * Codex #2：subactivity 走 emitSubactivity 旁路（不经 process() 返回数组），此前出口校验对它**恒** canThrow=false
 * → throw 模式下也只降级 warn，CI/测试无法 fail-closed 捕获 subactivity 形状漂移。
 *
 * 修复后两条路径都能 fail-closed：
 *   - exitSource 的 subactivity emit 是**同步**的（在 process() 调用栈内），throw 模式直接 inline throw；
 *   - 异步 tick emit 不能 inline throw（setTimeout 上下文会成 unhandled rejection），改记 pendingValidationError，
 *     下一次 process() 同步边界抛。
 *
 * 内置 tracker 永远产出合法 subactivity（source/elapsedMs/lastActivityAt 恒齐），自然路径造不出漂移样本，
 * 故 spyOn validateServerEvent 把 subactivity 判为不合约（模拟未来构造代码漂移），验校验**确实阻断**。spyOn 走
 * ESM live binding 拦到 normalizer 内的解构调用，且 mockRestore 干净还原，不像 mock.module 跨文件泄漏污染
 * appServerEventValidation.test.ts 的真实校验断言。
 */

const realValidate = eventValidation.validateServerEvent
/** 仅 subactivity 判不合约，其余照常 —— 隔离出 subactivity 出口校验这一条路径。 */
function driftOnSubactivity(ev: unknown): string | null {
  return (ev as { type?: string })?.type === 'subactivity' ? 'subactivity 漂移（模拟构造漂移）' : realValidate(ev as never)
}

let spy: ReturnType<typeof spyOn>
beforeEach(() => {
  spy = spyOn(eventValidation, 'validateServerEvent').mockImplementation(driftOnSubactivity as never)
})
afterEach(() => {
  spy.mockRestore()
})

/** 喂一帧 tool_use 让 tracker enterSource，再喂对应 tool_result 触发同步 exitSource subactivity emit。 */
function enterBashSource(n: InstanceType<typeof AppServerNormalizer>): void {
  n.process({
    type: 'assistant',
    message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] },
  })
}
function exitBashSource(n: InstanceType<typeof AppServerNormalizer>): unknown {
  return n.process({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } })
}

describe('subactivity 出口校验 fail-closed（Codex #2）', () => {
  it('throw 模式：同步 exitSource subactivity 不合约 → process() inline throw（不再恒降级 warn）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, validateEvents: 'throw' })
    enterBashSource(n)
    expect(() => exitBashSource(n)).toThrow(/subactivity/)
    n.dispose()
  })

  it('throw 模式：异步 tick 不合约 → 抑制 emit + 下一次 process() 同步边界 throw（不先吐给宿主，Codex MR#328 #1）', async () => {
    const emitted: unknown[] = []
    const n = new AppServerNormalizer({
      tickMs: 10,
      emitSubactivity: (ev) => emitted.push(ev),
      validateEvents: 'throw',
    })
    enterBashSource(n) // tickMs>0：enterSource 起 10ms timer，到期异步 emit 不合约 subactivity
    await new Promise((r) => setTimeout(r, 30)) // 等 tick fire 把不合约错误记入 pendingValidationError
    // fail-closed：不合约异步 tick 必须被抑制，绝不先落到宿主再等下一帧才抛（Codex MR#328 #1 的核心断言）。
    expect(emitted).toHaveLength(0)
    // 仍在下一次 process() 同步边界 deferred throw（不留盲区）。
    expect(() =>
      n.process({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'x' }] } }),
    ).toThrow(/subactivity/)
    n.dispose()
  })

  it('warn 模式：subactivity 不合约只写 stderr，不 throw 且仍 emit（prod 遥测不打断会话）', () => {
    const emitted: unknown[] = []
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: (ev) => emitted.push(ev), validateEvents: 'warn' })
    enterBashSource(n)
    expect(() => exitBashSource(n)).not.toThrow()
    // 与 throw 模式抑制 emit 形成对照：warn 放行，不合约也仍 emit。
    expect(emitted.length).toBeGreaterThan(0)
    n.dispose()
  })

  it('off 模式：subactivity 校验零开销、绝不 throw（prod 默认不变式）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, validateEvents: 'off' })
    enterBashSource(n)
    expect(() => exitBashSource(n)).not.toThrow()
    n.dispose()
  })
})
