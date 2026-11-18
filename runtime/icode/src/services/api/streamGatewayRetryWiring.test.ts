import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 守护（2026-08-01 gateway error 重发流式）：claude.ts 必须把「隧道 -32051」并进
 * shouldRetryStreamAfterWatchdog 的判据，而不是让它落进 fallbackCause='other' 走非流式回落。
 *
 * 为什么用源码形状而不是驱动 queryModel：与 watchdogRetryNotice.test.ts 同一理由 ——
 * queryModel 的依赖面（AnthropicClient / GrowthBook / VCR）在单测里 mock 成本远超收益。
 * 判定本身（gatewayError.ts）与判据本身（streamGuards.ts）各有行为级测试，这里只钉接线。
 */

const API_DIR = import.meta.dir

describe('gateway error 走流式重发（claude.ts 接线）', () => {
  const src = readFileSync(join(API_DIR, 'claude.ts'), 'utf-8')

  it('用 isGatewayApiError 判定流式失败是否为隧道网关错误', () => {
    expect(src).toContain(
      "import { isGatewayApiError } from '../llmTunnel/gatewayError.js'",
    )
    expect(src).toContain('isGatewayApiError(streamingError)')
  })

  it('把 LLM Tunnel -32603 归入同一瞬态服务错误预算，禁止落回 other', () => {
    expect(src).toContain(
      "import { isLlmTunnelInternalApiError } from '../llmTunnel/internalError.js'",
    )
    expect(src).toContain('const streamInternalError = isLlmTunnelInternalApiError(streamingError)')
    expect(src).toMatch(/const streamGatewayError\s*=\s*isGatewayApiError\(streamingError\)\s*\|\|\s*streamInternalError/)
  })

  it('把 streamGatewayError 传进重发判据（与 watchdog / truncated 同权）', () => {
    const guardIdx = src.indexOf('shouldRetryStreamAfterWatchdog({')
    expect(guardIdx).toBeGreaterThan(-1)
    const argsEnd = src.indexOf('})', guardIdx)
    const args = src.slice(guardIdx, argsEnd)
    expect(args).toContain('streamGatewayError')
    // 三条触发源必须都在同一次调用里，缺一条即回落非流式（正是本次要治的形态）
    expect(args).toContain('streamIdleAborted')
    expect(args).toContain('streamTruncated')
  })

  it('按失败类挑预算，且递归只扣被用掉的那一个（2026-08-01 事故：共用预算互相饿死）', () => {
    expect(src).toContain('pickStreamRetryBudget({')
    const guardIdx = src.indexOf('shouldRetryStreamAfterWatchdog({')
    const recursionEnd = src.indexOf('return\n      }', guardIdx)
    expect(recursionEnd).toBeGreaterThan(guardIdx)
    const block = src.slice(guardIdx, recursionEnd)
    // 递归必须两个计数都传，且分支化递减——写死 watchdogRetriesLeft - 1 即复现事故
    expect(block).toContain('gatewayRetriesLeft')
    expect(block).toMatch(/watchdogRetriesLeft - 1/)
    expect(block).toMatch(/gatewayRetriesLeft - 1/)
  })

  it('fallbackCause 单列 gateway 分型（重发耗尽后才回落，需能量出）', () => {
    const causeIdx = src.indexOf('const fallbackCause =')
    expect(causeIdx).toBeGreaterThan(-1)
    const expr = src.slice(causeIdx, src.indexOf('\n\n', causeIdx))
    expect(expr).toContain("'gateway'")
    expect(expr).toContain("'watchdog'")
    expect(expr).toContain("'truncated'")
  })
})
