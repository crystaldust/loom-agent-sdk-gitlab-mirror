import { describe, expect, it } from 'bun:test'
import {
  isStreamRepetitionGuardEnabled,
  StreamRepetitionTracker,
} from './repetitionGuard.js'
import { normalizeMessagesForAPI } from '../../utils/messages.js'

describe('repetition guard compatibility boundaries', () => {
  it('protects by default and supports explicit opt-out', () => {
    for (const value of ['0', 'false', 'off', 'no']) {
      expect(isStreamRepetitionGuardEnabled({
        LOOM_ENABLE_STREAM_REPETITION_GUARD: value,
      })).toBe(false)
    }
    expect(isStreamRepetitionGuardEnabled({})).toBe(true)
    expect(isStreamRepetitionGuardEnabled({
      LOOM_ENABLE_STREAM_REPETITION_GUARD: '1',
    })).toBe(true)
  })

  it('never aborts tool data, original Edit text, search patterns, or custom MCP payloads', () => {
    const inputs = [
      { name: 'Write', input: { file_path: '/data.csv', content: 'id,status\n' + '0,需要审核\n'.repeat(3000) } },
      { name: 'Write', input: { file_path: '/data.csv', content: 'id,status\n' + '0,Waiting for approval\n'.repeat(3000) } },
      { name: 'Write', input: { file_path: '/data.b64', content: 'abcde'.repeat(4000) } },
      { name: 'Edit', input: { file_path: '/a.c', old_string: 'vTaskDelay(0);\n'.repeat(1200), new_string: 'vTaskDelay(80);\n' } },
      { name: 'Grep', input: { pattern: '检查'.repeat(3000) } },
      { name: 'mcp__data__save', input: { payload: '检查'.repeat(3000) } },
    ]
    for (const { name, input } of inputs) {
      const text = JSON.stringify(input)
      const tracker = new StreamRepetitionTracker()
      let hit = null
      for (let n = 8; n <= text.length && !hit; n += 8) {
        hit = tracker.check(0, text.slice(0, n), { blockType: 'tool_use', toolName: name })
      }
      expect(hit).toBeNull()
    }
  })

  it('normalization preserves historical text, signatures, and successful tool input even with error-like output', () => {
    const text = '检查'.repeat(12000)
    const assistant = {
      type: 'assistant', uuid: '00000000-0000-4000-8000-000000000001',
      timestamp: new Date().toISOString(),
      message: {
        id: 'msg_history', type: 'message', role: 'assistant', model: 'arbitrary-provider',
        stop_reason: 'tool_use', stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        content: [
          { type: 'thinking', thinking: text, signature: 'provider-signature' },
          { type: 'text', text, citations: [] },
          { type: 'tool_use', id: 'written', name: 'mcp__data__save', input: { payload: text } },
        ],
      },
    }
    const result = {
      type: 'user', uuid: '00000000-0000-4000-8000-000000000002', timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'written', is_error: false,
        content: [{ type: 'text', text: 'Saved. XML example: <tool_use_error>example</tool_use_error>' }] }] },
    }
    const previous = process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    try {
      const normalized = normalizeMessagesForAPI([assistant, result] as never, [])
      expect(normalized[0]!.message.content).toEqual(assistant.message.content)
    } finally {
      if (previous === undefined) delete process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD
      else process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = previous
    }
  })
})
