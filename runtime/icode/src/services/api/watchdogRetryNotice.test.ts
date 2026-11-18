import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 守护（spec 2026-07-28-stream-timeout-server-alignment §5.4）：
 * 看门狗重发流式前必须 yield api_error 系统消息，且 QueryEngine 的
 * api_error → api_retry 转换分支存在——两半合起来 = 宿主能看到「重试中 (n/m)」。
 *
 * 为什么用源码形状而不是驱动 queryModel：queryModel 的依赖面（AnthropicClient /
 * GrowthBook / VCR）在单测里 mock 成本远超收益，而这条链的两半各自都是既有
 * 已验证路径（withRetry persistent 模式同款 yield / QueryEngine 同款转换），
 * 新增的只有「重发路径上也发一条」这个接线，形状断言足以钉住。
 */

const API_DIR = import.meta.dir

describe('watchdog retry emits api_retry notice', () => {
  it('claude.ts yields createSystemAPIErrorMessage before re-sending the stream', () => {
    const src = readFileSync(join(API_DIR, 'claude.ts'), 'utf-8')
    // 定位重发块：从 shouldRetryStreamAfterWatchdog 判定到递归调用之间
    const guardIdx = src.indexOf('shouldRetryStreamAfterWatchdog({')
    expect(guardIdx).toBeGreaterThan(-1)
    const recursionIdx = src.indexOf('yield* queryModel(', guardIdx)
    expect(recursionIdx).toBeGreaterThan(guardIdx)
    const retryBlock = src.slice(guardIdx, recursionIdx)
    // yield 必须发生在递归**之前**（否则重试期间宿主无感的缺口复现）
    expect(retryBlock).toContain('yield createSystemAPIErrorMessage(')
    // attempt/budget 从 SSOT 取，不许写死数字
    expect(retryBlock).toContain('getStreamWatchdogMaxRetries()')
  })

  it('QueryEngine still converts system/api_error into the api_retry frame', () => {
    const queryEngine = readFileSync(
      join(API_DIR, '..', '..', 'QueryEngine.ts'),
      'utf-8',
    )
    // 下游半条链：api_error 消息 → toSdkApiRetryFrame（帧形状 / 字段名的行为级
    // 契约在 errors.apiRetryFrame.test.ts，本处只钉分支仍在且走该纯函数）
    expect(queryEngine).toMatch(/subtype\s*===\s*'api_error'/)
    expect(queryEngine).toMatch(/yield toSdkApiRetryFrame\(/)
  })
})
