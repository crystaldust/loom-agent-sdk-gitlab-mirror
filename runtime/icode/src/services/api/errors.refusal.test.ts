import { afterEach, describe, expect, it } from 'bun:test'
import type { BetaStopReason } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import { OpenAiToAnthropicStream } from '../llmTunnel/stream.js'
import { getErrorMessageIfRefusal, startsWithApiErrorPrefix } from './errors.js'

describe('content-filter refusal messages', () => {
  const originalInteractive = getIsInteractive()
  afterEach(() => setIsInteractive(originalInteractive))

  for (const interactive of [false, true]) {
    it.each(['glm-5v-turbo', 'claude-sonnet-4-20250514', ''])(
      `preserves rejection without attributing a provider (interactive=${interactive}, model=%s)`,
      model => {
        setIsInteractive(interactive)
        const stream = new OpenAiToAnthropicStream()
        const upstreamText = '上下文中存在不合规词汇，清除会话上下文后重试！'
        const contentEvents = stream.push({
          model,
          choices: [{ index: 0, delta: { content: upstreamText }, finish_reason: null }],
        })
        stream.push({ choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })
        const terminal = stream.finish().find(event => event.type === 'message_delta')
        const delta = terminal?.delta as { stop_reason: BetaStopReason } | undefined
        expect(delta?.stop_reason).toBe('refusal')
        expect(contentEvents).toContainEqual({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: upstreamText },
        })

        const message = getErrorMessageIfRefusal(delta!.stop_reason)
        expect(message?.isApiErrorMessage).toBe(true)
        expect(message?.error).toBe('invalid_request')
        expect(message?.message.stop_reason).toBe('refusal')
        const block = message!.message.content[0]!
        expect(block.type).toBe('text')
        if (block.type !== 'text') throw new Error('Expected a text error')
        expect(startsWithApiErrorPrefix(block.text)).toBe(true)
        expect(block.text).toContain('内容安全策略')
        expect(block.text).toContain('新建会话')
        expect(block.text).not.toMatch(/anthropic|claude|\/model|https?:\/\//i)
      },
    )
  }

  it.each([null, 'end_turn', 'tool_use', 'max_tokens'] as const)(
    'does not report content filtering for %s', stopReason => {
      expect(getErrorMessageIfRefusal(stopReason)).toBeUndefined()
    },
  )
})
