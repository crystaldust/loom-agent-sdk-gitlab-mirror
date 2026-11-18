import { describe, it, expect } from 'bun:test'
import {
  isEventStreamResponse,
  isNonStreamingRequestBody,
  recoverIfNonStreamingEventStream,
  recoverMessageFromEventStream,
  SSE_MEDIA_TYPE,
} from './nonStreamingSseFallback.js'

/** 真实载荷：会话 e5db988f 的非流式 fallback 响应（glm-5.2，1588 bytes，完整 SSE）。 */
const REAL_TOOL_USE_SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"msg_1c80b2d48c1044f4bc79cb7e","type":"message","role":"assistant","content":[],"model":"glm-5.2","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}',
  '',
  'event: content_block_start',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1c7d7cb4494e48dfb95dc3f3","name":"TodoWrite","input":{}}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"todos\\":[{\\"activeForm\\":\\"a\\",\\"content\\":\\"a\\",\\"status\\":\\"completed\\"}]}"}}',
  '',
  'event: content_block_stop',
  'data: {"type":"content_block_stop","index":0}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"input_tokens":48304,"output_tokens":172}}',
  '',
  'event: message_stop',
  'data: {"type":"message_stop"}',
  '',
].join('\n')

const TEXT_SSE = [
  'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"m","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":0}}}',
  '',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  '',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello "}}',
  '',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"world"}}',
  '',
  'data: {"type":"content_block_stop","index":0}',
  '',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}',
  '',
  'data: {"type":"message_stop"}',
  '',
].join('\n')

function sseResponse(body: string, init?: { status?: number }): Response {
  return new Response(body, {
    status: init?.status ?? 200,
    headers: {
      'content-type': `${SSE_MEDIA_TYPE}; charset=utf-8`,
      'content-length': String(body.length),
      'request-id': 'req_abc',
      'x-trace-id': 'trace_abc',
    },
  })
}

const NON_STREAMING_INIT: RequestInit = {
  body: JSON.stringify({ model: 'glm-5.2', max_tokens: 64000 }),
}
const STREAMING_INIT: RequestInit = {
  body: JSON.stringify({ model: 'glm-5.2', stream: true }),
}

describe('isNonStreamingRequestBody', () => {
  it('stream 字段缺失 → 非流式', () => {
    expect(isNonStreamingRequestBody(NON_STREAMING_INIT)).toBe(true)
  })

  it('stream:false → 非流式', () => {
    expect(isNonStreamingRequestBody({ body: '{"stream":false}' })).toBe(true)
  })

  it('stream:true → 流式（绝不介入）', () => {
    expect(isNonStreamingRequestBody(STREAMING_INIT)).toBe(false)
  })

  it('body 非字符串 / 缺失 / 坏 JSON / 非对象 → 保守不介入', () => {
    expect(isNonStreamingRequestBody(undefined)).toBe(false)
    expect(isNonStreamingRequestBody({})).toBe(false)
    expect(isNonStreamingRequestBody({ body: '{not json' })).toBe(false)
    expect(isNonStreamingRequestBody({ body: '"a string"' })).toBe(false)
    expect(isNonStreamingRequestBody({ body: 'null' })).toBe(false)
    expect(
      isNonStreamingRequestBody({ body: new ReadableStream() as never }),
    ).toBe(false)
  })
})

describe('isEventStreamResponse', () => {
  it('带 charset 参数仍识别为 SSE', () => {
    expect(isEventStreamResponse(sseResponse('data: {}'))).toBe(true)
  })

  it('JSON 响应不是 SSE', () => {
    const r = new Response('{}', {
      headers: { 'content-type': 'application/json' },
    })
    expect(isEventStreamResponse(r)).toBe(false)
  })

  it('无 content-type 不是 SSE', () => {
    expect(isEventStreamResponse(new Response('x', { headers: {} }))).toBe(false)
  })
})

describe('recoverMessageFromEventStream', () => {
  it('还原真实 tool_use 帧流（复现 e5db988f 的丢失响应）', async () => {
    const recovered = await recoverMessageFromEventStream(
      sseResponse(REAL_TOOL_USE_SSE),
    )
    expect(recovered.headers.get('content-type')).toBe('application/json')

    const msg = await recovered.json()
    expect(msg.id).toBe('msg_1c80b2d48c1044f4bc79cb7e')
    expect(msg.role).toBe('assistant')
    expect(msg.stop_reason).toBe('tool_use')
    expect(msg.content).toHaveLength(1)
    expect(msg.content[0].type).toBe('tool_use')
    expect(msg.content[0].name).toBe('TodoWrite')
    // input_json_delta 累积后必须是对象（normalizeContentFromAPI 依赖此不变式）
    expect(msg.content[0].input).toEqual({
      todos: [{ activeForm: 'a', content: 'a', status: 'completed' }],
    })
    expect(msg.usage.output_tokens).toBe(172)
  })

  it('还原 text_delta 帧流', async () => {
    const recovered = await recoverMessageFromEventStream(sseResponse(TEXT_SSE))
    const msg = await recovered.json()
    expect(msg.content[0].type).toBe('text')
    expect(msg.content[0].text).toBe('hello world')
    expect(msg.stop_reason).toBe('end_turn')
  })

  it('改写 content-type、丢弃失效的 content-length，保留 request-id 关联头', async () => {
    const recovered = await recoverMessageFromEventStream(
      sseResponse(REAL_TOOL_USE_SSE),
    )
    expect(recovered.headers.get('content-length')).toBeNull()
    expect(recovered.headers.get('transfer-encoding')).toBeNull()
    expect(recovered.headers.get('request-id')).toBe('req_abc')
    expect(recovered.headers.get('x-trace-id')).toBe('trace_abc')
    expect(recovered.status).toBe(200)
  })

  it('fail-closed：无 data 帧时抛错，不返回空回复', async () => {
    await expect(
      recoverMessageFromEventStream(sseResponse(': ping\n\n')),
    ).rejects.toThrow(/no SSE data frames/)
  })

  it('fail-closed：服务端 error 帧原样上报', async () => {
    const body =
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"upstream busy"}}\n\n'
    await expect(
      recoverMessageFromEventStream(sseResponse(body)),
    ).rejects.toThrow(/upstream busy/)
  })

  it('fail-closed：帧流残缺（无 message_stop）时抛错', async () => {
    const truncated = TEXT_SSE.split('data: {"type":"message_delta"')[0]!
    await expect(
      recoverMessageFromEventStream(sseResponse(truncated)),
    ).rejects.toThrow(/could not be accumulated into a Message/)
  })

  it('报错不泄漏正文（只带 content-type / 字节数 / 帧数）', async () => {
    const secret = 'sk-ant-SUPER-SECRET-TOKEN'
    const body = `data: {"type":"message_start","secret":"${secret}"}\n\n`
    const err = await recoverMessageFromEventStream(sseResponse(body)).catch(
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain(secret)
    expect((err as Error).message).toContain(SSE_MEDIA_TYPE)
  })
})

describe('recoverIfNonStreamingEventStream（介入判据）', () => {
  it('非流式 + 2xx + SSE → 介入并回调', async () => {
    let recovered = false
    const out = await recoverIfNonStreamingEventStream(
      sseResponse(TEXT_SSE),
      NON_STREAMING_INIT,
      () => {
        recovered = true
      },
    )
    expect(recovered).toBe(true)
    expect(out.headers.get('content-type')).toBe('application/json')
  })

  it('流式请求收到 SSE → 原样放行（零影响）', async () => {
    const original = sseResponse(TEXT_SSE)
    const out = await recoverIfNonStreamingEventStream(original, STREAMING_INIT)
    expect(out).toBe(original)
  })

  it('非流式请求收到 JSON → 原样放行', async () => {
    const original = new Response('{"content":[]}', {
      headers: { 'content-type': 'application/json' },
    })
    const out = await recoverIfNonStreamingEventStream(
      original,
      NON_STREAMING_INIT,
    )
    expect(out).toBe(original)
  })

  it('非 2xx 的 SSE → 原样放行，交给 SDK 的 APIError 构造', async () => {
    const original = sseResponse('data: {}', { status: 529 })
    const out = await recoverIfNonStreamingEventStream(
      original,
      NON_STREAMING_INIT,
    )
    expect(out).toBe(original)
  })
})
