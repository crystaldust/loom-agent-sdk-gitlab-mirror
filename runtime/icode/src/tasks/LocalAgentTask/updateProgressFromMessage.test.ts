import { describe, expect, it } from 'bun:test'

import type { Message } from '../../types/message.js'
import {
  createProgressTracker,
  getTokenCountFromTracker,
  updateProgressFromMessage,
} from './LocalAgentTask.js'

// 守护 2026-07-03 VS 用户报错「undefined is not an object (evaluating
// 'usage.input_tokens')」：合成 assistant 消息（createAssistantAPIErrorMessage /
// 中断占位）运行时 message.usage === undefined，updateProgressFromMessage 裸读
// usage.input_tokens 抛 TypeError → query.ts catch 把它包装成整轮错误，掩盖真实
// API 失败。缺 usage 时必须跳过 token 记账、保留 tool_use 活动跟踪。

function assistantMessage(overrides: {
  usage?: Record<string, number>
  content?: Array<Record<string, unknown>>
}): Message {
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
      usage: overrides.usage,
      content: overrides.content ?? [{ type: 'text', text: 'hi' }],
      context_management: null,
    },
  } as unknown as Message
}

describe('updateProgressFromMessage', () => {
  it('does not throw on a synthetic assistant message without usage', () => {
    const tracker = createProgressTracker()
    const message = assistantMessage({
      usage: undefined,
      content: [
        { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file: 'a' } },
      ],
    })

    expect(() => updateProgressFromMessage(tracker, message)).not.toThrow()
    // tool_use 活动跟踪不受缺 usage 影响
    expect(tracker.toolUseCount).toBe(1)
    expect(getTokenCountFromTracker(tracker)).toBe(0)
  })

  it('still accumulates tokens when usage is present', () => {
    const tracker = createProgressTracker()
    updateProgressFromMessage(
      tracker,
      assistantMessage({
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 7,
        },
      }),
    )
    expect(getTokenCountFromTracker(tracker)).toBe(132)

    // 后续无 usage 消息不清零已累计的 latestInputTokens
    updateProgressFromMessage(tracker, assistantMessage({ usage: undefined }))
    expect(getTokenCountFromTracker(tracker)).toBe(132)
  })
})
