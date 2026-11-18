import { describe, it, expect } from 'bun:test'
import { ABORT_REASON_STOP, isCleanUserAbort } from './abortReason.js'

/**
 * spec docs/specs/2026-08-14-background-task-intent-and-stop-entry-design.md §2.2.1。
 *
 * 这里守的是**比特 A** 的宽度：哪些 abort 算「干净的用户终止」（⇒ 不注入打断消息、不抛
 * ShellError）。宽了会把超时杀 / 策略停止也当成干净终止，把真正的执行错误吞掉；
 * 窄了会让用户点一次停止就收到一条假的「CLI 执行错误」。
 *
 * ⚠️ 比特 B（bash 子进程杀还是后台化）**不在这里**，它只认 'interrupt'，判据就地留在
 * ShellCommand / PowerShellTool。别看到两个都读 reason 就把它们合并成一个函数。
 */
describe('isCleanUserAbort', () => {
  it("'interrupt'（转向：用户提交了新消息）算干净终止", () => {
    expect(isCleanUserAbort('interrupt')).toBe(true)
  })

  it("'stop'（用户主动停止 / 宿主拆除 thread）算干净终止", () => {
    expect(isCleanUserAbort(ABORT_REASON_STOP)).toBe(true)
  })

  it('无 reason 的 abort()（DOMException）不算 —— 那条是异常路径，仍要注入打断消息', () => {
    expect(isCleanUserAbort(new DOMException('aborted', 'AbortError'))).toBe(false)
  })

  it('undefined 不算', () => {
    expect(isCleanUserAbort(undefined)).toBe(false)
  })

  it('其它字符串不算：不能宽到把超时杀 / 策略停止也当成干净终止', () => {
    expect(isCleanUserAbort('timeout')).toBe(false)
    expect(isCleanUserAbort('policy_stop')).toBe(false)
  })

  it('不做大小写 / 空白归一化：reason 是内核进程内的字面约定，不是用户输入', () => {
    expect(isCleanUserAbort('Interrupt')).toBe(false)
    expect(isCleanUserAbort(' stop ')).toBe(false)
  })
})
