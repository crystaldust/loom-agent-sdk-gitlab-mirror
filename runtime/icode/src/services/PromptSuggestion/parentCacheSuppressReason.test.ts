import { describe, expect, it } from 'bun:test'

import { getParentCacheSuppressReason } from './promptSuggestion.js'

// 同一缺陷面守护（2026-07-03）：last assistant 为合成消息（无 usage）时，
// getParentCacheSuppressReason 裸读 usage.input_tokens 抛 TypeError。
// 缺 usage = 缓存状态未知，按 fail-safe 抑制建议而不是抛错。

type LastAssistant = Parameters<typeof getParentCacheSuppressReason>[0]

function lastAssistant(usage: Record<string, number> | undefined): LastAssistant {
  return {
    type: 'assistant',
    uuid: 'test-uuid',
    timestamp: new Date().toISOString(),
    requestId: undefined,
    message: {
      id: 'msg_test',
      container: null,
      model: 'test-model',
      role: 'assistant',
      stop_reason: 'end_turn',
      stop_sequence: null,
      type: 'message',
      usage,
      content: [{ type: 'text', text: 'hi' }],
      context_management: null,
    },
  } as unknown as LastAssistant
}

describe('getParentCacheSuppressReason', () => {
  it('does not throw when the last assistant message has no usage', () => {
    expect(() => getParentCacheSuppressReason(lastAssistant(undefined))).not.toThrow()
    expect(getParentCacheSuppressReason(lastAssistant(undefined))).toBe(
      'usage_unavailable',
    )
  })

  it('keeps existing semantics when usage is present', () => {
    expect(
      getParentCacheSuppressReason(
        lastAssistant({ input_tokens: 100, output_tokens: 10 }),
      ),
    ).toBeNull()
    expect(
      getParentCacheSuppressReason(
        lastAssistant({ input_tokens: 20_000, output_tokens: 10 }),
      ),
    ).toBe('cache_cold')
  })
})
