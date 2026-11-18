import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

import type { Message } from '../../types/message.js'
import {
  AUTOCOMPACT_DISABLED_THRESHOLD,
  ESTIMATION_FALLBACK_BUFFER_TOKENS,
  getAutoCompactThreshold,
  getAutoCompactThresholdForMessages,
  getEffectiveContextWindowSize,
} from './autoCompact.js'

// 守护 2026-06-12 线上事故：ADE 注入小上下文窗口（LOOM_MAX_CONTEXT_TOKENS=85000）
// + openai-compatible 代理 usage 全 0 时，fallback 阈值 effectiveWindow − 80k 算成负数，
// shouldAutoCompact 恒为 true → 每轮 query 前都跑一次完整 compact 调用且永不收敛。
// 阈值必须有比例下限，任何正窗口下都不得 ≤ 0。

const ENV_KEYS = [
  'LOOM_MAX_CONTEXT_TOKENS',
  'LOOM_MAX_OUTPUT_TOKENS',
  'LOOM_AUTO_COMPACT_WINDOW',
  'LOOM_AUTOCOMPACT_PCT_OVERRIDE',
] as const

const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
})

const MODEL = 'glm5_1_int4_awq'

// 空 messages → tokenCountFromLastAPIResponse 为 0 → isTokenCountEstimationFallback
// 为 true，与 usage 全 0 的代理行为等价。
const FALLBACK_MESSAGES: Message[] = []

// 带真实 usage 的 assistant 消息 → 非 fallback 模式。
const NON_FALLBACK_MESSAGES = [
  {
    type: 'assistant',
    message: {
      id: 'msg_test',
      model: MODEL,
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: 1000,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  },
] as unknown as Message[]

// openai-compatible 代理（GLM 等）的签名：prompt token 放错在 message_delta，
// stamp 到 assistant 的 usage 输入侧全 0，但 output_tokens 是真实非 0 值。
// 判据若用「总 token（含 output）」会被 output 掩盖 → 误判为非 fallback，阈值不加宽。
const GLM_SIGNATURE_MESSAGES = [
  {
    type: 'assistant',
    message: {
      id: 'msg_glm',
      model: MODEL,
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: 0,
        output_tokens: 50,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  },
] as unknown as Message[]

describe('getAutoCompactThresholdForMessages — usage 全 0 估算 fallback', () => {
  it('85k 小窗口（线上事故现场）阈值为正且等于 effectiveWindow/3 下限', () => {
    process.env.LOOM_MAX_CONTEXT_TOKENS = '85000'
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'

    const effectiveWindow = getEffectiveContextWindowSize(MODEL) // 85000 − 20000
    expect(effectiveWindow).toBe(65_000)
    // 旧逻辑：65000 − 80000 = −15000 → 恒触发 compact
    expect(effectiveWindow - ESTIMATION_FALLBACK_BUFFER_TOKENS).toBeLessThan(0)

    const threshold = getAutoCompactThresholdForMessages(
      FALLBACK_MESSAGES,
      MODEL,
    )
    expect(threshold).toBe(Math.floor(65_000 / 3))
    // 事故现场的估算值 ~7,879 不得再触发 compact
    expect(7_879).toBeLessThan(threshold)
  })

  it('200k 默认窗口行为不变：阈值仍为 effectiveWindow − 80k', () => {
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    // 不注入 MAX_CONTEXT_TOKENS → MODEL_CONTEXT_WINDOW_DEFAULT 200k → effective 180k
    const threshold = getAutoCompactThresholdForMessages(
      FALLBACK_MESSAGES,
      MODEL,
    )
    expect(threshold).toBe(180_000 - ESTIMATION_FALLBACK_BUFFER_TOKENS)
  })

  it('任何正窗口下 fallback 阈值都不得 ≤ 0', () => {
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    for (const window of [30_000, 50_000, 85_000, 100_000, 128_000]) {
      process.env.LOOM_MAX_CONTEXT_TOKENS = String(window)
      const threshold = getAutoCompactThresholdForMessages(
        FALLBACK_MESSAGES,
        MODEL,
      )
      expect(threshold).toBeGreaterThan(0)
    }
  })

  it('非 fallback（usage 正常）不受 fallback 下限影响，走 base 阈值', () => {
    process.env.LOOM_MAX_CONTEXT_TOKENS = '200000'
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    const threshold = getAutoCompactThresholdForMessages(
      NON_FALLBACK_MESSAGES,
      MODEL,
    )
    expect(threshold).toBe(180_000 - 13_000)
  })

  it('GLM 签名 {input:0, cache:0, output>0} 判为 fallback，阈值加宽（output 不掩盖）', () => {
    process.env.LOOM_MAX_CONTEXT_TOKENS = '200000'
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    const threshold = getAutoCompactThresholdForMessages(
      GLM_SIGNATURE_MESSAGES,
      MODEL,
    )
    // fallback 加宽阈值（180k − 80k），而不是 base 的 180k − 13k
    expect(threshold).toBe(180_000 - ESTIMATION_FALLBACK_BUFFER_TOKENS)
    expect(threshold).not.toBe(180_000 - 13_000)
  })
})

describe('getAutoCompactThreshold — base 阈值小窗口下限（同根因散点）', () => {
  it('33k 窗口下 base 阈值为正（旧逻辑 13000 − 13000 = 0 恒触发）', () => {
    process.env.LOOM_MAX_CONTEXT_TOKENS = '33000'
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    const effectiveWindow = getEffectiveContextWindowSize(MODEL)
    expect(effectiveWindow).toBe(13_000)
    expect(getAutoCompactThreshold(MODEL)).toBe(Math.floor(13_000 / 2))
  })

  it('200k 默认窗口行为不变：阈值仍为 effectiveWindow − 13k', () => {
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    expect(getAutoCompactThreshold(MODEL)).toBe(180_000 - 13_000)
  })
})

describe('effectiveWindow ≤ 0 — 窗口配置不自洽时禁用 autocompact（fail-visible）', () => {
  it('15k 窗口（< 20k 摘要预留）阈值为禁用哨兵，恒不触发', () => {
    process.env.LOOM_MAX_CONTEXT_TOKENS = '15000'
    process.env.LOOM_MAX_OUTPUT_TOKENS = '32000'
    expect(getEffectiveContextWindowSize(MODEL)).toBeLessThanOrEqual(0)
    expect(getAutoCompactThreshold(MODEL)).toBe(AUTOCOMPACT_DISABLED_THRESHOLD)
    expect(
      getAutoCompactThresholdForMessages(FALLBACK_MESSAGES, MODEL),
    ).toBe(AUTOCOMPACT_DISABLED_THRESHOLD)
  })
})
