import { describe, expect, test } from 'bun:test'
import { coerceToolArgumentsFragment, mapFinishReason, mapUsage, openAiCompletionToAnthropicMessage, openAiErrorBodyToAnthropic } from '../inbound.js'

describe('mapFinishReason', () => {
  test('全枚举', () => {
    expect(mapFinishReason('stop')).toBe('end_turn')
    expect(mapFinishReason('tool_calls')).toBe('tool_use')
    expect(mapFinishReason('length')).toBe('max_tokens')
    expect(mapFinishReason('content_filter')).toBe('refusal')
    expect(mapFinishReason(null)).toBe('end_turn')
    expect(mapFinishReason('weird')).toBe('end_turn')
  })
})

describe('mapUsage', () => {
  test('字段映射与缺省 0', () => {
    expect(mapUsage({ prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 7 } })).toEqual({
      input_tokens: 10, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 7,
    })
    expect(mapUsage(undefined)).toEqual({
      input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
    })
  })
})

describe('openAiCompletionToAnthropicMessage', () => {
  test('文本 + tool_calls → Message', () => {
    const msg = openAiCompletionToAnthropicMessage({
      id: 'chatcmpl-1', model: 'm1',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: {
        role: 'assistant', content: 'do it',
        tool_calls: [{ id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"ls"}' } }],
      }}],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    })
    expect(msg).toEqual({
      id: 'chatcmpl-1', type: 'message', role: 'assistant', model: 'm1',
      content: [
        { type: 'text', text: 'do it' },
        { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { cmd: 'ls' } },
      ],
      stop_reason: 'tool_use', stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    })
  })

  test('message.reasoning_content → thinking 块先行于 text（B8 非流式）', () => {
    const msg: any = openAiCompletionToAnthropicMessage({
      id: 'c1', model: 'm1',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi', reasoning_content: 'ponder' } }],
    })
    expect(msg.content).toEqual([
      { type: 'thinking', thinking: 'ponder', signature: '' },
      { type: 'text', text: 'hi' },
    ])
  })

  test('reasoning-only（content 空）→ 仅 thinking 块；非字符串 reasoning 忽略', () => {
    const only: any = openAiCompletionToAnthropicMessage({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: null, reasoning_content: 'r' } }],
    })
    expect(only.content).toEqual([{ type: 'thinking', thinking: 'r', signature: '' }])

    const bad: any = openAiCompletionToAnthropicMessage({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'x', reasoning_content: 42 } }],
    })
    expect(bad.content).toEqual([{ type: 'text', text: 'x' }])
  })

  test('tool_calls arguments 非法 JSON 抛可解释错误（运行时边界 fail-closed）', () => {
    expect(() => openAiCompletionToAnthropicMessage({
      id: 'c', model: 'm',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
        tool_calls: [{ id: 't', type: 'function', function: { name: 'X', arguments: '{bad' } }] } }],
    })).toThrow(/tool_calls arguments/)
  })

  test('缺 choices 抛可解释错误', () => {
    expect(() => openAiCompletionToAnthropicMessage({ id: 'c' })).toThrow(/choices/)
  })

  test('choice.message 缺失抛可解释错误（不静默洗成空 Message）', () => {
    expect(() => openAiCompletionToAnthropicMessage({
      id: 'c', model: 'm',
      choices: [{ index: 0, finish_reason: 'stop' }],
    })).toThrow(/missing message/)
  })

  test('tool_call 无 id → 兜底 tu_<index>（防出向以空 id 配对 400，与流式/chunkAccumulator 兜底格式对齐）', () => {
    const msg: any = openAiCompletionToAnthropicMessage({
      id: 'c', model: 'm',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
        tool_calls: [{ type: 'function', function: { name: 'X', arguments: '{}' } }] } }],
    })
    expect(msg.content).toEqual([{ type: 'tool_use', id: 'tu_0', name: 'X', input: {} }])
  })

  test('tool_call 缺 function.name 抛可解释错误', () => {
    expect(() => openAiCompletionToAnthropicMessage({
      id: 'c', model: 'm',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
        tool_calls: [{ id: 't', type: 'function' }] } }],
    })).toThrow(/function\.name/)
  })

  test('choice.index !== 0（n>1 方言）→ 非流式单发响应不该出现，fail-closed 抛可解释错误', () => {
    expect(() => openAiCompletionToAnthropicMessage({
      id: 'c', model: 'm',
      choices: [{ index: 1, finish_reason: 'stop', message: { role: 'assistant', content: 'from choice 1' } }],
    })).toThrow(/choice\.index/)
  })
})

describe('openAiErrorBodyToAnthropic', () => {
  test('status 驱动 type，message 取上游', () => {
    expect(openAiErrorBodyToAnthropic(429, { error: { message: 'slow down', type: 'rate_limit' } })).toEqual({
      type: 'error', error: { type: 'rate_limit_error', message: 'slow down' },
    })
    expect(openAiErrorBodyToAnthropic(529, {}).error.type).toBe('overloaded_error')
    expect(openAiErrorBodyToAnthropic(401, null).error.type).toBe('authentication_error')
    expect(openAiErrorBodyToAnthropic(400, 'raw').error.type).toBe('invalid_request_error')
    expect(openAiErrorBodyToAnthropic(500, {}).error.type).toBe('api_error')
  })
})

describe('coerceToolArgumentsFragment 入向 arguments 类型守卫（spec 2026-08-05 §10.0）', () => {
  test('string 原样返回（默认路径零回归）', () => {
    expect(coerceToolArgumentsFragment('{"a":1}', 'X')).toBe('{"a":1}')
  })

  test('对象形态就地序列化，不抛（能承载就承载）', () => {
    expect(coerceToolArgumentsFragment({ a: 1 }, 'X')).toBe('{"a":1}')
    expect(coerceToolArgumentsFragment([1, 2], 'X')).toBe('[1,2]')
  })

  test.each([42, true])('%p 既非 string 也非 object → fail-closed 抛，错误带 label', (raw) => {
    expect(() => coerceToolArgumentsFragment(raw, 'MyTool')).toThrow(/MyTool/)
    expect(() => coerceToolArgumentsFragment(raw, 'MyTool')).toThrow(/unsupported type/)
  })

  test('非流式：对象形态 arguments 能正常还原成 input', () => {
    const msg = openAiCompletionToAnthropicMessage({
      id: 'c1',
      model: 'm',
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 't1', type: 'function', function: { name: 'Bash', arguments: { cmd: 'ls' } } }],
          },
        },
      ],
    })
    expect((msg.content as any[])[0]).toEqual({ type: 'tool_use', id: 't1', name: 'Bash', input: { cmd: 'ls' } })
  })

  test.each([undefined, null, ''])('arguments 为 %p 维持现状 → input 为空对象（零回归）', (raw) => {
    const msg = openAiCompletionToAnthropicMessage({
      id: 'c1',
      model: 'm',
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 't1', type: 'function', function: { name: 'Bash', arguments: raw } }],
          },
        },
      ],
    })
    expect((msg.content as any[])[0].input).toEqual({})
  })
})
