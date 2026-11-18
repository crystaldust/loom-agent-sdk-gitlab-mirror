import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../bootstrap/state.js'
import type { ErrorNoticeFrame } from '../services/api/errorNotice.js'
import { drainSdkEvents } from './sdkEventQueue.js'
import {
  emitUserNotice,
  resetUserNoticeForTest,
  setTuiNoticeListener,
} from './userNotice.js'

const notice = (message: string): ErrorNoticeFrame => ({
  type: 'system',
  subtype: 'error_notice',
  error_code: 'llm_tunnel_unavailable',
  severity: 'warning',
  message,
})

// 真实 state 驱动而非 mock.module：bun test 单进程共享模块注册表，mock 掉 bootstrap/state
// 会漏到同批其他测试文件
let savedInteractive = false

beforeEach(() => {
  savedInteractive = getIsInteractive()
  resetUserNoticeForTest()
  drainSdkEvents() // 清掉别处遗留的队列条目，免得断言串味
})

afterEach(() => {
  setIsInteractive(savedInteractive)
  resetUserNoticeForTest()
  drainSdkEvents()
})

describe('emitUserNotice 宿主分派', () => {
  test('非交互（daemon / --print）走 SDK 事件队列', () => {
    setIsInteractive(false)
    emitUserNotice(notice('隧道回落'))
    const drained = drainSdkEvents()
    expect(drained).toHaveLength(1)
    expect(drained[0]!.subtype).toBe('error_notice')
    expect((drained[0] as unknown as ErrorNoticeFrame).message).toBe('隧道回落')
  })

  // 回归钉：TUI 下**不得**再进 SDK 队列——那条路没有消费者，等于通知消失
  test('交互（TUI）投监听器，且不进 SDK 队列', () => {
    setIsInteractive(true)
    const seen: string[] = []
    setTuiNoticeListener(f => seen.push(f.message))
    emitUserNotice(notice('本轮已停止'))
    expect(seen).toEqual(['本轮已停止'])
    expect(drainSdkEvents()).toHaveLength(0)
  })

  test('监听器抛错不上控制流', () => {
    setIsInteractive(true)
    setTuiNoticeListener(() => {
      throw new Error('render boom')
    })
    expect(() => emitUserNotice(notice('x'))).not.toThrow()
  })
})

describe('REPL mount 前的缓冲', () => {
  test('注册监听器时把积压一次性冲出（启动期隧道回落不能丢）', () => {
    setIsInteractive(true)
    emitUserNotice(notice('第一条'))
    emitUserNotice(notice('第二条'))
    const seen: string[] = []
    setTuiNoticeListener(f => seen.push(f.message))
    expect(seen).toEqual(['第一条', '第二条'])
  })

  test('冲出后缓冲清空，不重复投递', () => {
    setIsInteractive(true)
    emitUserNotice(notice('只此一条'))
    const first: string[] = []
    setTuiNoticeListener(f => first.push(f.message))
    expect(first).toEqual(['只此一条'])
    const second: string[] = []
    setTuiNoticeListener(f => second.push(f.message))
    expect(second).toEqual([])
  })

  test('缓冲超上限丢最旧', () => {
    setIsInteractive(true)
    for (let i = 0; i < 40; i++) emitUserNotice(notice(`n${i}`))
    const seen: string[] = []
    setTuiNoticeListener(f => seen.push(f.message))
    expect(seen).toHaveLength(32)
    expect(seen[0]).toBe('n8') // 前 8 条被挤掉
    expect(seen.at(-1)).toBe('n39')
  })

  test('注销监听器（unmount）后回到缓冲，不丢通知', () => {
    setIsInteractive(true)
    setTuiNoticeListener(() => {})
    setTuiNoticeListener(null)
    emitUserNotice(notice('unmount 之后'))
    const seen: string[] = []
    setTuiNoticeListener(f => seen.push(f.message))
    expect(seen).toEqual(['unmount 之后'])
  })
})
