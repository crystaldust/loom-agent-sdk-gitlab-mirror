import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 守护（2026-08-06 零内容帧，会话 e840dca1）：claude.ts 必须把「隧道干净收口但零内容」并进
 * shouldRetryStreamAfterWatchdog 的判据，而不是让它落进 fallbackCause='other' 走非流式回落，
 * 且预算耗尽后**直接失败不回落**（服务端本来就没产出，非流式只会多赔完整生成窗口）。
 *
 * 为什么用源码形状而不是驱动 queryModel：与 streamGatewayRetryWiring / watchdogRetryNotice
 * 同一理由 —— queryModel 的依赖面（AnthropicClient / GrowthBook / VCR）在单测里 mock 成本远
 * 超收益。判定本身（emptyStream.ts）与判据本身（streamGuards.ts）各有行为级测试，这里只钉接线。
 */

const API_DIR = import.meta.dir

describe('empty stream 走流式重发（claude.ts 接线）', () => {
  const src = readFileSync(join(API_DIR, 'claude.ts'), 'utf-8')

  it('用 isEmptyStreamApiError 判定流式失败是否为零内容', () => {
    expect(src).toContain(
      "import { isEmptyStreamApiError } from '../llmTunnel/emptyStream.js'",
    )
    expect(src).toContain('isEmptyStreamApiError(streamingError)')
  })

  it('把 streamEmptyStream 传进重发判据（与 watchdog / truncated / gateway 同权进重发）', () => {
    const guardIdx = src.indexOf('shouldRetryStreamAfterWatchdog({')
    expect(guardIdx).toBeGreaterThan(-1)
    const args = src.slice(guardIdx, src.indexOf('})', guardIdx))
    expect(args).toContain('streamEmptyStream')
    // 四条触发源必须都在同一次调用里，缺一条即回落非流式
    expect(args).toContain('streamIdleAborted')
    expect(args).toContain('streamTruncated')
    expect(args).toContain('streamGatewayError')
  })

  it('fallbackCause 单列 empty 分型（重发耗尽后要能量出「有多少次是零内容」）', () => {
    const causeIdx = src.indexOf('const fallbackCause =')
    expect(causeIdx).toBeGreaterThan(-1)
    const expr = src.slice(causeIdx, src.indexOf("'other'", causeIdx))
    expect(expr).toContain("'empty'")
    expect(expr).toContain("'gateway'")
    expect(expr).toContain("'truncated'")
    expect(expr).toContain("'watchdog'")
  })

  it('预算耗尽后不回落非流式：streamEmptyStream 进 disableFallback，但以自身预算 > 0 为前提', () => {
    const idx = src.indexOf('const disableFallback =')
    expect(idx).toBeGreaterThan(-1)
    const expr = src.slice(idx, src.indexOf('\n\n', idx))
    expect(expr).toContain('streamEmptyStream')
    // ⚠️ 合取项不可省：LOOM_STREAM_EMPTY_MAX_RETRIES=0（或继承 WATCHDOG=0）时逃生口的
    // 文档语义是「关掉重发、回落非流式」，裸 `streamEmptyStream ||` 会把它改成当场硬失败
    expect(expr).toContain('getStreamEmptyMaxRetries() > 0')
    // 既有的两条触发源必须保留 —— 复用这条出口的前提就是不改它原有语义
    expect(expr).toContain('LOOM_DISABLE_NONSTREAMING_FALLBACK')
    expect(expr).toContain('tengu_disable_streaming_to_non_streaming_fallback')
  })

  it('走自己那本预算：streamEmptyStream 与 emptyRetriesLeft 一起进 pickStreamRetryBudget', () => {
    // ⚠️ 两条都要在：只传 flag 不传预算，pickStreamRetryBudget 会 fail-closed 按 0 算而永不重发；
    // 只传预算不传 flag 则退回借 watchdog 那本 —— 那正是 acdbaa21 的「廉价失败烧掉昂贵失败
    // 保险丝」形态。语义见 streamGuards.pickStreamRetryBudget 与 DEFAULT_STREAM_EMPTY_MAX_RETRIES。
    const idx = src.indexOf('pickStreamRetryBudget({')
    expect(idx).toBeGreaterThan(-1)
    const args = src.slice(idx, src.indexOf('})', idx))
    expect(args).toContain('streamEmptyStream')
    expect(args).toContain('emptyRetriesLeft')
    expect(args).toContain('streamGatewayError')
  })

  it('三本预算各自独立递减：递归传参只扣本次花掉的那本', () => {
    const idx = src.indexOf('yield* queryModel(', src.indexOf('shouldRetryStreamAfterWatchdog({'))
    expect(idx).toBeGreaterThan(-1)
    const args = src.slice(idx, src.indexOf('\n        )', idx))
    expect(args).toContain("retryBudget.kind === 'watchdog'\n            ? watchdogRetriesLeft - 1")
    expect(args).toContain("retryBudget.kind === 'gateway'\n            ? gatewayRetriesLeft - 1")
    expect(args).toContain("retryBudget.kind === 'empty'\n            ? emptyRetriesLeft - 1")
  })
})
