import { describe, expect, it } from 'bun:test'
import {
  detectStreamRepetition,
  isStreamRepetitionApiError,
  isStreamRepetitionError,
  isStreamRepetitionGuardEnabled,
  STREAM_REPETITION_ERROR_TYPE,
  StreamRepetitionError,
  StreamRepetitionTracker,
} from './repetitionGuard.js'

describe('default-on repetition policy', () => {
  const enabled = { LOOM_ENABLE_STREAM_REPETITION_GUARD: '1' }
  it('only applies to main conversations and agents, never auxiliary queries', () => {
    for (const source of ['sdk', 'repl_main_thread', 'repl_main_thread:resume', 'agent:custom']) {
      expect(isStreamRepetitionGuardEnabled(enabled, source)).toBe(true)
    }
    for (const source of ['', 'compact', 'session_memory', 'generate_agent', 'tool_use_summary',
      'agent_summary', 'away_summary', 'extract_memories', 'prompt_suggestion', 'hook_agent', 'unknown']) {
      expect(isStreamRepetitionGuardEnabled(enabled, source)).toBe(false)
    }
  })
})

describe('text/thinking repetition detection', () => {
  it.each([
    ['CJK word', '检查'.repeat(6000)],
    ['English sentence', 'I will check, then try again.\n'.repeat(400)],
    ['Chinese sentence', '让我检查一下当前的工作目录。\n\n'.repeat(800)],
  ])('detects sustained %s repetition with different delta sizes', (_name, text) => {
    for (const chunkSize of [1, 8, 256, 4096]) {
      const tracker = new StreamRepetitionTracker()
      let hitAt = -1
      for (let n = chunkSize; n <= text.length; n += chunkSize) {
        if (tracker.check(0, text.slice(0, n), { blockType: 'text' })) {
          hitAt = n
          break
        }
      }
      expect(hitAt).toBeGreaterThanOrEqual(4096)
      expect(hitAt).toBeLessThanOrEqual(4096 + chunkSize + 128)
    }
  })

  it('leaves shorter repetition, code, separators and ordinary tables alone', () => {
    const cases = [
      '检查'.repeat(1000),
      'vTaskDelay(0);\n'.repeat(80),
      ' '.repeat(10000),
      '─'.repeat(10000),
      '| 状态 | 数量 |\n|---|---|\n' + '| 待处理 | 0 |\n'.repeat(600),
      'value,status\n' + '0,pending\n'.repeat(600),
      'id,status\n' + '0,需要审核\n'.repeat(3000),
      'id,status\n' + '0,Waiting for approval\n'.repeat(3000),
      'name,status\n' + 'John Smith,Needs review\n'.repeat(1000),
      '名称,状态\n' + '测试任务,需要审核\n'.repeat(1000),
      'abcde'.repeat(10000),
      '```c\n' + 'vTaskDelay(0);\n'.repeat(2000) + '\n```',
      Array.from({ length: 300 }, (_, i) => 'const entry' + i + ' = ' + i + ';').join('\n'),
    ]
    for (const text of cases) expect(detectStreamRepetition(text, { blockType: 'text' })).toBeNull()
  })

  it('checks prose after a closed fence and detects unambiguous thinking word loops', () => {
    expect(detectStreamRepetition('```c\n' + 'vTaskDelay(0);\n'.repeat(800) + '\n```\n' + '检查'.repeat(3000), { blockType: 'text' })).not.toBeNull()
    expect(detectStreamRepetition('Done'.repeat(3000), { blockType: 'thinking' })).not.toBeNull()
  })

  it('keeps block cursors independent and never interprets opaque block types', () => {
    const tracker = new StreamRepetitionTracker()
    expect(tracker.check(0, 'short', { blockType: 'thinking' })).toBeNull()
    expect(tracker.check(1, '检查'.repeat(3000), { blockType: 'thinking' })).not.toBeNull()
    expect(tracker.check(0, 'still short', { blockType: 'thinking' })).toBeNull()
    for (const blockType of ['tool_use', 'server_tool_use', 'connector_text', 'redacted_thinking', 'unknown']) {
      expect(detectStreamRepetition('检查'.repeat(3000), { blockType })).toBeNull()
    }
  })
})

describe('StreamRepetitionError', () => {
  it('preserves classification through API wrapping', () => {
    const error = new StreamRepetitionError('text', {
      kind: 'tandem', period: 2, repeats: 2048, totalLen: 4096, sample: '检查',
    })
    expect(isStreamRepetitionError(error)).toBe(true)
    expect(isStreamRepetitionApiError(error)).toBe(true)
    expect(error.message).toContain(STREAM_REPETITION_ERROR_TYPE)
    expect(isStreamRepetitionApiError(new Error('wrapped: ' + error.message))).toBe(true)
    expect(isStreamRepetitionApiError(new Error('other failure'))).toBe(false)
  })
})
