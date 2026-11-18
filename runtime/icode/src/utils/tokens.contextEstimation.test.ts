import { describe, expect, it } from 'bun:test'

import { roughTokenCountEstimationForMessages } from '../services/tokenEstimation.js'
import type { Message } from '../types/message.js'
import { createCompactBoundaryMessage } from './messages.js'
import { inputTokenCountFromLastAPIResponse, tokenCountWithEstimation } from './tokens.js'

// openai-compatible 代理（如 qwen-glm，走 ADE openai_compatible 代理）把 prompt token
// 放在 message_delta 而非 message_start，内核 stamp 到 assistant 消息的 usage 输入侧为 0，
// 但 output_tokens 是真实非 0 值。兜底判据若用「总 token（含 output）」会被 output 掩盖，
// ContextMeter「已用上下文」恒显示 ≈0。判据必须只看输入侧（input + cache）。

function assistant(
  usage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  },
  text: string,
): Message {
  return {
    type: 'assistant',
    message: {
      id: 'msg_glm',
      model: 'glm5_1_int4_awq',
      content: [{ type: 'text', text }],
      usage,
    },
  } as unknown as Message
}

function user(text: string): Message {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text }] },
  } as unknown as Message
}

// 足够长的正文，让 roughTokenCountEstimationForMessages 明显大于 output_tokens，
// 从而能区分「走了估算兜底」与「只拿到 output 的错值」。
const LONG_TEXT = 'a'.repeat(2000)

describe('tokenCountWithEstimation — openai-compatible 代理输入侧全 0 兜底', () => {
  it('GLM 签名 {input:0, cache:0, output>0} 走估算兜底，不被 output 掩盖', () => {
    const messages = [
      user(LONG_TEXT),
      assistant(
        {
          input_tokens: 0,
          output_tokens: 50,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        LONG_TEXT,
      ),
    ]

    const result = tokenCountWithEstimation(messages)

    // 走完整 messages 估算兜底，而不是「50 + slice(尾) 估算 = 50」的错值
    expect(result).toBe(roughTokenCountEstimationForMessages(messages))
    expect(result).toBeGreaterThan(50)
  })

  it('输入侧非 0（正常模型）不走兜底，返回 usage 总数（含 output）+ 新消息估算', () => {
    const messages = [
      assistant(
        {
          input_tokens: 1000,
          output_tokens: 50,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        'ok',
      ),
    ]

    const result = tokenCountWithEstimation(messages)

    // 末尾就是 assistant，slice(i+1) 为空 → 精确等于 usage 总数（含 output）
    expect(result).toBe(1050)
    expect(result).not.toBe(roughTokenCountEstimationForMessages(messages))
  })

  it('代理彻底省略 input_tokens 字段（undefined 而非 0）仍走估算兜底，不产 NaN', () => {
    // 有的坏代理不是把 input_tokens 填 0，而是整个字段省略。判据里 usage.input_tokens
    // 若不 ?? 0 会算出 NaN，NaN===0 为 false → 兜底不触发 → current 变 NaN。
    const messages = [
      {
        type: 'assistant',
        message: {
          id: 'msg_glm',
          model: 'glm5_1_int4_awq',
          content: [{ type: 'text', text: LONG_TEXT }],
          usage: {
            // input_tokens 缺失
            output_tokens: 40,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
      },
    ] as unknown as Message[]

    const result = tokenCountWithEstimation(messages)

    expect(Number.isNaN(result)).toBe(false)
    expect(result).toBe(roughTokenCountEstimationForMessages(messages))
    expect(result).toBeGreaterThan(40)
  })

  it('输入侧仅 cache_read 非 0（真 Anthropic 全缓存命中）不误触发兜底', () => {
    // 真 Anthropic 即使整个 prompt 缓存命中，cache_read_input_tokens 也非 0，
    // 输入侧判据（input + cache_creation + cache_read）能正确识别为「非兜底」。
    const messages = [
      assistant(
        {
          input_tokens: 0,
          output_tokens: 50,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 5000,
        },
        'ok',
      ),
    ]

    const result = tokenCountWithEstimation(messages)

    expect(result).toBe(5050)
    expect(result).not.toBe(roughTokenCountEstimationForMessages(messages))
  })

  it('compact_boundary 阻断向前扫描压缩前的旧 assistant usage（防止手动 /compact 后 ContextMeter 反升）', () => {
    const preAsst = assistant(
      {
        input_tokens: 80_000,
        output_tokens: 5_000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      'pre-compact answer',
    )
    const boundary = createCompactBoundaryMessage('manual', 85_000)
    const postSummary = user('Short summary after compact')
    const messages: Message[] = [preAsst, boundary, postSummary]

    expect(inputTokenCountFromLastAPIResponse(messages)).toBe(0)
    expect(tokenCountWithEstimation(messages)).toBe(
      roughTokenCountEstimationForMessages([postSummary]),
    )
    expect(tokenCountWithEstimation(messages)).toBeLessThan(1_000)
  })
})
