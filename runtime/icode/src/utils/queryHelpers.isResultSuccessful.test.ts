import { describe, expect, test } from 'bun:test'
import { isResultSuccessful } from './queryHelpers.js'
import {
  INTERRUPT_MESSAGE,
  INTERRUPT_MESSAGE_FOR_TOOL_USE,
  createUserInterruptionMessage,
  createUserMessage,
} from './messages.js'
import type { Message } from '../query.js'

/**
 * `isResultSuccessful` 的第一份用例（此前全仓没有）。
 *
 * 它决定 QueryEngine 产 `result(success)` 还是 `result(error_during_execution)` ——
 * 后者会让宿主弹「CLI 执行错误」红条。判据写宽会把真错误吞成成功，写窄会把用户一次正常的
 * 停止报成执行错误。两个方向都只在真机上才看得见，所以就地钉住。
 *
 * spec docs/specs/2026-08-14-background-task-intent-and-stop-entry-design.md §5.5。
 */
describe('isResultSuccessful —— 打断标记 carve-out', () => {
  test('打断标记（无工具）算合法终态', () => {
    expect(isResultSuccessful(createUserInterruptionMessage({}) as Message)).toBe(true)
  })

  test('打断标记（工具执行中）算合法终态', () => {
    expect(isResultSuccessful(createUserInterruptionMessage({ toolUse: true }) as Message)).toBe(true)
  })

  test('哨兵是逐字比对：夹带别的正文就不算', () => {
    // 宽到「包含哨兵」的话，模型或用户拼出这句话的任何一条消息都会被判成合法终态，
    // 把真正的 error_during_execution 吞掉。
    const m = createUserMessage({
      content: [{ type: 'text', text: `${INTERRUPT_MESSAGE} 顺便再帮我看看别的` }],
    })
    expect(isResultSuccessful(m as Message)).toBe(false)
  })

  test('多 block（标记 + 别的 text）不算', () => {
    const m = createUserMessage({
      content: [
        { type: 'text', text: INTERRUPT_MESSAGE },
        { type: 'text', text: '还有一句' },
      ],
    })
    expect(isResultSuccessful(m as Message)).toBe(false)
  })

  test('两个哨兵常量都认（对偶面，防只加一个）', () => {
    for (const text of [INTERRUPT_MESSAGE, INTERRUPT_MESSAGE_FOR_TOOL_USE]) {
      const m = createUserMessage({ content: [{ type: 'text', text }] })
      expect(isResultSuccessful(m as Message)).toBe(true)
    }
  })

  test('回归守护：普通 text user 消息仍然不算合法终态', () => {
    // 这是 carve-out 之前的既有行为，也是它存在的边界 —— 放宽到「任何 text user 消息」
    // 就等于让内核对一切异常收尾都报成功。
    const m = createUserMessage({ content: [{ type: 'text', text: '继续' }] })
    expect(isResultSuccessful(m as Message)).toBe(false)
  })

  test('回归守护：全 tool_result 的 user 消息仍然算成功', () => {
    const m = createUserMessage({
      content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }],
    })
    expect(isResultSuccessful(m as Message)).toBe(true)
  })

  test('回归守护：undefined 不算', () => {
    expect(isResultSuccessful(undefined)).toBe(false)
  })
})
