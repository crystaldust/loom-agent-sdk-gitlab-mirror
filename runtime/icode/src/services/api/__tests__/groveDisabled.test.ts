import { describe, expect, mock, test } from 'bun:test'
import { ensureBootstrapMacro } from '../../../bootstrapMacro.js'

ensureBootstrapMacro()

// LOOM PATCH 守护（隐私/品牌护栏）：织灵是 Loom 的企业级 fork，整体关闭上游
// "Grove" 数据共享/同意流 —— 它把用户 chats & coding sessions 用于训练 Anthropic AI
// models，并把数据留存从 30 天延到 5 年。services/api/grove.ts 的 6 个出口/入口全部
// fail-closed 短路：getGroveSettings / getGroveNoticeConfig 不 GET 同意配置，
// updateGroveSettings 不 PATCH 同意状态，markGroveNoticeViewed 不 POST viewed，
// isQualifiedForGrove 恒 false（两个 GroveDialog/非交互入口都 gate 在它），
// checkGroveForNonInteractive 不打印条款也不 gracefulShutdown(1)。
// 本测试钉死：任何 Grove 函数都不发起 axios 请求。若未来移除 grove.ts 顶部的 LOOM
// PATCH 早退，axios 计数 > 0 或返回值变化，本测试立即变红。

let getCalls = 0
let postCalls = 0
let patchCalls = 0
// 万一短路被移除，这些假响应会让函数误以为请求成功——放大测试失败信号。
const get = async () => {
  getCalls++
  return { status: 200, data: { grove_enabled: true, grove_notice_viewed_at: null } }
}
const post = async () => {
  postCalls++
  return { status: 200, data: {} }
}
const patch = async () => {
  patchCalls++
  return { status: 200, data: {} }
}
mock.module('axios', () => ({
  default: { get, post, patch, isAxiosError: () => false },
  get,
  post,
  patch,
  isAxiosError: () => false,
}))

const {
  getGroveSettings,
  getGroveNoticeConfig,
  updateGroveSettings,
  markGroveNoticeViewed,
  isQualifiedForGrove,
  checkGroveForNonInteractive,
} = await import('../grove.js')

describe('Grove (LOOM PATCH: disabled — no data-sharing consent egress to Anthropic)', () => {
  test('getGroveSettings / getGroveNoticeConfig never GET and return { success: false }', async () => {
    expect(await getGroveSettings()).toEqual({ success: false })
    expect(await getGroveNoticeConfig()).toEqual({ success: false })
    expect(getCalls).toBe(0)
  })

  test('updateGroveSettings never PATCHes the consent state', async () => {
    await updateGroveSettings(true)
    await updateGroveSettings(false)
    expect(patchCalls).toBe(0)
  })

  test('markGroveNoticeViewed never POSTs', async () => {
    await markGroveNoticeViewed()
    expect(postCalls).toBe(0)
  })

  test('isQualifiedForGrove is always false (gates both dialog + non-interactive entry)', async () => {
    expect(await isQualifiedForGrove()).toBe(false)
  })

  test('checkGroveForNonInteractive is inert (no fetch, no forced shutdown)', async () => {
    await expect(checkGroveForNonInteractive()).resolves.toBeUndefined()
    expect(getCalls + postCalls + patchCalls).toBe(0)
  })
})
