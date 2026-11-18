import { describe, expect, test } from 'bun:test'
import { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import { OpenAiToAnthropicStream } from '../stream.js'
import { OpenAiChunkAccumulator, completionFromResult } from '../chunkAccumulator.js'
import { openAiCompletionToAnthropicMessage } from '../inbound.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { EmptyStreamError } from '../emptyStream.js'
import Anthropic, { APIError } from '@anthropic-ai/sdk'
import { ContentFilterError, CONTENT_FILTER_ERROR_TYPE, isContentFilterApiError, contentFilterUsage } from '../contentFilter.js'

describe.each(['content_filter', 'sensitive'])('%s is a refusal terminal, including zero content', reason => {
  const filtered = {
    id: 'filter-test',
    choices: [{ index: 0, delta: {}, finish_reason: reason }],
    usage: { prompt_tokens: 7, completion_tokens: 0 },
  }

  test('a refusal must not commit pending tool blocks', () => {
    const machine = new OpenAiToAnthropicStream()
    const acc = new OpenAiChunkAccumulator()
    const tool = { choices: [{ index: 0, delta: { tool_calls: [
      { index: 0, id: 'blocked', function: { name: 'Write', arguments: '{}' } },
    ] }, finish_reason: null }] }
    machine.push(tool)
    acc.feed(tool)
    expect(() => machine.finish({ stopReason: reason })).toThrow(/content_filter/)
    expect(() => acc.build({ stopReason: reason })).toThrow(/content_filter/)
  })

  test.each([{ content: 123 }, { content: false }, { content: {} }, { content: [] }])('invalid primary content $content is not a valid empty refusal', ({ content }) => {
    const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: reason }] } as any
    expect(() => { const s = new OpenAiToAnthropicStream(); s.push(chunk); s.finish() }).toThrow()
    expect(() => { const a = new OpenAiChunkAccumulator(); a.feed(chunk); a.build() }).toThrow()
  })

  test.each([{ delta: 123 }, { delta: false }, { delta: [] }])('invalid delta container $delta is not an empty refusal', ({ delta }) => {
    const chunk = { choices: [{ index: 0, delta, finish_reason: reason }] } as any
    expect(() => { const s = new OpenAiToAnthropicStream(); s.push(chunk); s.finish() }).toThrow()
    expect(() => { const a = new OpenAiChunkAccumulator(); a.feed(chunk); a.build() }).toThrow()
  })

  test.each([{ delta: null }, { delta: undefined }, { delta: {} }, { delta: { future_field: true } }])('compatible empty delta $delta preserves refusal', ({ delta }) => {
    const chunk = { choices: [{ index: 0, delta, finish_reason: reason }] } as any
    const s = new OpenAiToAnthropicStream()
    s.push(chunk)
    expect(s.finish().at(-2)).toMatchObject({ delta: { stop_reason: 'refusal' } })
    const a = new OpenAiChunkAccumulator()
    a.feed(chunk)
    expect(openAiCompletionToAnthropicMessage(a.build())).toMatchObject({ stop_reason: 'refusal' })
  })

  test.each(['stream', 'nonstream-chunks', 'nonstream-body'])('filtered tools remain non-retryable across SDK: %s', async mode => {
    let requests = 0
    const tool = { id: 'blocked', type: 'function', function: { name: 'Write', arguments: '{}' } }
    const usage = { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } }
    const fetch = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected fallback') }, () => ({
      available: async () => true, cacheControlSupported: () => false, multimodalSupported: () => 'unknown',
      complete: async (_body: unknown, opts: { onChunk: (chunk: unknown) => void }) => {
        requests++
        if (mode === 'nonstream-body') return { body: { usage, choices: [{ index: 0,
          message: { role: 'assistant', content: null, tool_calls: [tool] }, finish_reason: reason }] } }
        opts.onChunk({ usage, choices: [{ index: 0, delta: { tool_calls: [{ ...tool, index: 0 }] }, finish_reason: null }] })
        return { stopReason: reason }
      },
    }) as any)
    const client = new Anthropic({ apiKey: 'test', baseURL: 'https://api.example', fetch: fetch as any, maxRetries: 2 })
    let error: unknown
    try {
      if (mode === 'stream') {
        const stream = await client.beta.messages.create({ model: 'test', max_tokens: 16, messages: [], stream: true })
        for await (const event of stream) expect(event.type).not.toBe('content_block_stop')
      } else {
        await client.beta.messages.create({ model: 'test', max_tokens: 16, messages: [], stream: false })
      }
    } catch (e) { error = e }
    expect(error).toBeInstanceOf(APIError)
    expect(isContentFilterApiError(error)).toBe(true)
    expect(JSON.stringify((error as APIError).error)).toContain('"prompt_tokens":1000')
    expect(JSON.stringify((error as APIError).error)).toContain('"cached_tokens":100')
    expect(requests).toBe(1)
  })

  test('filter errors are recognized structurally, never from prose fragments', () => {
    expect(isContentFilterApiError(new ContentFilterError())).toBe(true)
    expect(isContentFilterApiError({ cause: new ContentFilterError() })).toBe(true)
    const detail = { type: CONTENT_FILTER_ERROR_TYPE, message: 'filtered' }
    expect(isContentFilterApiError(new Error(JSON.stringify({ type: 'error', error: detail })))).toBe(true)
    expect(isContentFilterApiError(new Error(`log fragment: ${JSON.stringify(detail)}`))).toBe(false)
    expect(isContentFilterApiError(new Error('content_filter'))).toBe(false)
  })

  test('error usage carries only validated token counts across serialization', () => {
    const error = new ContentFilterError({ prompt_tokens: -1, completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: Number.POSITIVE_INFINITY }, unexpected: 'must not cross SDK' })
    expect(error.toDetail()).toEqual({ type: CONTENT_FILTER_ERROR_TYPE, message: error.message,
      usage: { completion_tokens: 20 } })
    expect(contentFilterUsage(new Error(JSON.stringify({ error: error.toDetail() })))).toEqual({ completion_tokens: 20 })
    expect(contentFilterUsage({ error: { type: CONTENT_FILTER_ERROR_TYPE, usage: { prompt_tokens: '1000' } } })).toBeUndefined()
  })

  test.each([true, false])('a terminal-only chunk must not replace a full completion: wrapped=%s', wrapped => {
    const body = { id: 'body-id', model: 'body-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '具体拒绝说明' }, finish_reason: reason }],
      usage: { prompt_tokens: 42, completion_tokens: 4 } }
    const fetch = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected fallback') }, () => ({
      available: async () => true, cacheControlSupported: () => false, multimodalSupported: () => 'unknown',
      complete: async (_body: unknown, opts: { onChunk: (chunk: unknown) => void }) => {
        opts.onChunk(filtered)
        return wrapped ? { body } : body
      },
    }) as any)
    return fetch('https://api.example/v1/messages', { method: 'POST', body: JSON.stringify({ model: 'm', stream: false }) })
      .then(response => response.json()).then(result => {
        expect(result).toMatchObject({ id: 'body-id', model: 'body-model', stop_reason: 'refusal',
          content: [{ type: 'text', text: '具体拒绝说明' }], usage: { input_tokens: 42, output_tokens: 4 } })
      })
  })

  test('stream and accumulator preserve refusal, identity and usage without inventing content', () => {
    const machine = new OpenAiToAnthropicStream()
    const events = [...machine.push(filtered), ...machine.finish()]
    expect(events.map(e => e.type)).toEqual(['message_start', 'message_delta', 'message_stop'])
    expect(events[1]).toMatchObject({ delta: { stop_reason: 'refusal' }, usage: { input_tokens: 7 } })
    const acc = new OpenAiChunkAccumulator()
    acc.feed(filtered)
    expect(openAiCompletionToAnthropicMessage(acc.build())).toMatchObject({
      id: 'filter-test', content: [], stop_reason: 'refusal', usage: { input_tokens: 7 },
    })
  })

  test('bare result and empty completion body preserve refusal', () => {
    for (const result of [
      { stopReason: reason },
      { body: { choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: reason }] } },
      { choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: reason }] },
    ]) {
      expect(openAiCompletionToAnthropicMessage(completionFromResult(result))).toMatchObject({
        content: [], stop_reason: 'refusal',
      })
    }
  })

  test.each([true, false])('real SDK consumption: stream=%s, only terminal chunk', async streaming => {
    let requests = 0
    const fetch = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected fallback') }, () => ({
      available: async () => true,
      cacheControlSupported: () => false,
      multimodalSupported: () => 'unknown',
      complete: async (_body: unknown, opts: { onChunk: (chunk: unknown) => void }) => {
        requests++
        opts.onChunk(filtered)
        return { stopReason: reason }
      },
    }) as any)
    const response = await fetch('https://api.example/v1/messages', {
      method: 'POST', body: JSON.stringify({ model: 'test', stream: streaming }),
    })
    expect(response.status).toBe(200)
    if (streaming) {
      const events = []
      for await (const event of Stream.fromSSEResponse<any>(response, new AbortController())) events.push(event)
      expect(events.map(e => e.type)).toEqual(['message_start', 'message_delta', 'message_stop'])
      expect(events[1].delta.stop_reason).toBe('refusal')
    } else {
      expect(await response.json()).toMatchObject({ content: [], stop_reason: 'refusal', usage: { input_tokens: 7 } })
    }
    expect(requests).toBe(1)
  })

  test.each([true, false])('bare RPC filter without chunks: stream=%s', async streaming => {
    const fetch = wrapFetchWithLlmTunnel(async () => { throw new Error('unexpected fallback') }, () => ({
      available: async () => true,
      cacheControlSupported: () => false,
      multimodalSupported: () => 'unknown',
      complete: async () => ({ stopReason: reason }),
    }) as any)
    const response = await fetch('https://api.example/v1/messages', {
      method: 'POST', body: JSON.stringify({ model: 'test', stream: streaming }),
    })
    expect(response.status).toBe(200)
    if (streaming) {
      const events = []
      for await (const event of Stream.fromSSEResponse<any>(response, new AbortController())) events.push(event)
      expect(events.map(e => e.type)).toEqual(['message_start', 'message_delta', 'message_stop'])
      expect(events[1].delta.stop_reason).toBe('refusal')
    } else {
      expect(await response.json()).toMatchObject({ content: [], stop_reason: 'refusal' })
    }
  })

  test.each(['stop', 'length', 'unknown', 'sensitive_detail', 'content_filtered', 'SENSITIVE', null])('true empty stream with %s remains an error', reason => {
    const machine = new OpenAiToAnthropicStream()
    const acc = new OpenAiChunkAccumulator()
    const chunk = { choices: [{ index: 0, delta: {}, finish_reason: reason }] }
    machine.push(chunk)
    acc.feed(chunk)
    expect(() => machine.finish()).toThrow(EmptyStreamError)
    expect(() => acc.build()).toThrow(EmptyStreamError)
    expect(() => completionFromResult({ stopReason: reason })).toThrow(EmptyStreamError)
  })

  test('known chunk terminal wins over the RPC result and nonzero choices are not accepted', () => {
    const machine = new OpenAiToAnthropicStream()
    machine.push({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    expect(() => machine.finish({ stopReason: reason })).toThrow(EmptyStreamError)
    const otherChoice = new OpenAiToAnthropicStream()
    otherChoice.push({ choices: [{ index: 1, delta: {}, finish_reason: reason }] })
    expect(() => otherChoice.finish()).toThrow(EmptyStreamError)
  })

  test.each([true, false])('RPC-only terminal preserves partial content or usage-only metadata: content=%s', withContent => {
    const machine = new OpenAiToAnthropicStream()
    const acc = new OpenAiChunkAccumulator()
    const chunks = [
      { id: 'first', model: 'model-a', choices: [{ index: 0, delta: withContent ? { content: '说明' } : {}, finish_reason: null }] },
      { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2 } },
    ]
    const events = chunks.flatMap(c => { acc.feed(c); return machine.push(c) })
    events.push(...machine.finish({ stopReason: reason }))
    const rebuilt = openAiCompletionToAnthropicMessage(acc.build({ stopReason: reason }))
    expect(events.at(-2)).toMatchObject({ delta: { stop_reason: 'refusal' }, usage: { input_tokens: 8, output_tokens: 2 } })
    expect(rebuilt).toMatchObject({ id: 'first', model: 'model-a', stop_reason: 'refusal',
      content: withContent ? [{ type: 'text', text: '说明' }] : [], usage: { input_tokens: 8, output_tokens: 2 } })
  })

  test('partial text, keepalive metadata and trailing usage survive refusal', () => {
    const machine = new OpenAiToAnthropicStream()
    const frames = [
      { id: 'first', model: 'model-a', choices: [{ index: 0, delta: {}, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: '说明' }, finish_reason: null }] },
      filtered,
      { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } },
    ]
    const events = [...frames.flatMap(f => machine.push(f)), ...machine.finish({ stopReason: 'stop' })]
    expect(events[0]).toMatchObject({ message: { id: 'first', model: 'model-a' } })
    expect(events).toContainEqual({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '说明' } })
    expect(events.at(-2)).toMatchObject({ delta: { stop_reason: 'refusal' }, usage: { input_tokens: 9, output_tokens: 2 } })
  })

  test('refusal does not accept malformed completion bodies or nameless tools', () => {
    for (const message of [undefined, null, [], { content: 123 }, { tool_calls: 'bad' }]) {
      expect(() => completionFromResult({ body: { choices: [{ message, finish_reason: reason }] } })).toThrow(EmptyStreamError)
    }
    expect(() => completionFromResult({ body: {}, stopReason: reason })).toThrow(EmptyStreamError)
    const machine = new OpenAiToAnthropicStream()
    const acc = new OpenAiChunkAccumulator()
    const badTool = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] }, finish_reason: reason }] }
    machine.push(badTool)
    acc.feed(badTool)
    expect(() => machine.finish()).toThrow(/function.name/)
    expect(() => acc.build()).toThrow(/function.name/)
  })
})
