import { describe, expect, test } from 'bun:test'
import { BetaMessageStream } from '@anthropic-ai/sdk/lib/BetaMessageStream'
import { OpenAiToAnthropicStream } from '../stream.js'
import type { AnthropicStreamEvent } from '../types.js'

/** 生产侧真实 wire 格式（与 tunnelFetch.ts 的 sseFrame 一致）：event: TYPE\ndata: JSON\n\n */
function sseFrame(ev: AnthropicStreamEvent): string {
  return `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`
}

/**
 * SDK 的 `BetaMessageStream.fromReadableStream` 吃的是 NDJSON（每行一个 JSON 事件），不是原始
 * SSE 文本：其内部 `Stream.fromReadableStream`（core/streaming.ts）对每一行直接 `JSON.parse`，
 * `event: xxx` 这行会直接抛 SyntaxError——与 `nonStreamingSseFallback.ts` 里同一发现一致（该文件
 * `toJsonLinesStream` 上方注释：「SDK 的 Stream.fromReadableStream 吃的是 JSON lines，不是 SSE」）。
 * 这里按同样方式剥掉 `event:` 包装只留 `data:` 帧——两侧走同一条剥离逻辑，比较点仍钉在转换器
 * （OpenAiToAnthropicStream）产出的事件内容上，不受序列化格式影响。
 */
function sseTextToNdjsonStream(sseText: string): ReadableStream<Uint8Array> {
  const frames = sseText
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter((payload) => payload.length > 0)
  const encoded = new TextEncoder().encode(`${frames.join('\n')}\n`)
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoded)
      controller.close()
    },
  })
}

async function finalFromSse(sseText: string) {
  const stream = BetaMessageStream.fromReadableStream(sseTextToNdjsonStream(sseText))
  return await stream.finalMessage()
}

/** 上游语义 golden：一段文本 + 一次 tool 调用 + usage */
const NATIVE_SSE = [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm1', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'run ls' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'Bash', input: {} } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"cmd":"ls"}' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { input_tokens: 12, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 3 } },
  { type: 'message_stop' },
] as AnthropicStreamEvent[]

const OPENAI_CHUNKS = [
  { id: 'msg_1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'run ls' }, finish_reason: null }] },
  { id: 'msg_1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }] },
  { id: 'msg_1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"cmd":"ls"}' } }] }, finish_reason: null }] },
  { id: 'msg_1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  { id: 'msg_1', choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } } },
]

describe('SSE vs 隧道 golden 对拍（spec §10：agent 观察面等价）', () => {
  test('finalMessage 的 content / stop_reason / usage 两路一致', async () => {
    const nativeText = NATIVE_SSE.map(sseFrame).join('')
    const machine = new OpenAiToAnthropicStream()
    const tunnelEvents = [...OPENAI_CHUNKS.flatMap((c) => machine.push(c as any)), ...machine.finish()]
    const tunnelText = tunnelEvents.map(sseFrame).join('')

    const native = await finalFromSse(nativeText)
    const tunnel = await finalFromSse(tunnelText)

    expect(tunnel.content).toEqual(native.content)
    expect(tunnel.stop_reason).toBe(native.stop_reason)
    expect(tunnel.usage.input_tokens).toBe(native.usage.input_tokens)
    expect(tunnel.usage.output_tokens).toBe(native.usage.output_tokens)
    expect((tunnel.usage as any).cache_read_input_tokens).toBe((native.usage as any).cache_read_input_tokens)
  })

  test('转换器字节稳定：同输入两次运行事件序列全等（缓存友好，spec §5 工程约束）', () => {
    const run = () => {
      const m = new OpenAiToAnthropicStream()
      return JSON.stringify([...OPENAI_CHUNKS.flatMap((c) => m.push(c as any)), ...m.finish()])
    }
    expect(run()).toBe(run())
  })
})

/**
 * acp_ade 服务端实测帧序（alignment §1 / D1）：text 帧原样透传；tool_calls 服务端攒完整后
 * 在流末尾以合成 chunk 下发（新造 id、每 tool_call 一帧、arguments 一次给全）；结尾 final
 * 合成帧（空 delta + finish_reason + usage）。与上游语义 golden（NATIVE_SSE）对拍等价。
 */
const ACP_ADE_STREAM_FRAMES = [
  { id: 'chatcmpl-up1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'run ls' }, finish_reason: null }] },
  { id: 'chatcmpl-srv1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"ls"}' } }] }, finish_reason: null }] },
  { id: 'chatcmpl-srv2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } } },
]

describe('acp_ade 服务端帧序 golden（alignment D1）', () => {
  test('尾部整块 tool_call + final 合成帧：与上游语义 golden 等价（content/stop_reason/usage）', async () => {
    const native = await finalFromSse(NATIVE_SSE.map(sseFrame).join(''))
    const m = new OpenAiToAnthropicStream()
    const tunnelText = [...ACP_ADE_STREAM_FRAMES.flatMap((c) => m.push(c as any)), ...m.finish()].map(sseFrame).join('')
    const tunnel = await finalFromSse(tunnelText)
    expect(tunnel.content).toEqual(native.content)
    expect(tunnel.stop_reason).toBe(native.stop_reason)
    expect(tunnel.usage.input_tokens).toBe(native.usage.input_tokens)
    expect(tunnel.usage.output_tokens).toBe(native.usage.output_tokens)
    expect((tunnel.usage as any).cache_read_input_tokens).toBe((native.usage as any).cache_read_input_tokens)
  })

  test('text/tool 交替被服务端重排为 text 前 tool 后：接受为契约（alignment #7），连续 text 合并一块', async () => {
    // 上游语义为 text A → tool → text B；acp_ade 下客户端实际收到 A、B 两个 text 帧 + 尾部 tool 整块
    const frames = [
      { id: 'c1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'A' }, finish_reason: null }] },
      { id: 'c1', choices: [{ index: 0, delta: { content: 'B' }, finish_reason: null }] },
      { id: 'srv1', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 't1', type: 'function', function: { name: 'X', arguments: '{}' } }] }, finish_reason: null }] },
      { id: 'srv2', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ]
    const m = new OpenAiToAnthropicStream()
    const msg = await finalFromSse([...frames.flatMap((c) => m.push(c as any)), ...m.finish()].map(sseFrame).join(''))
    // 投影比较：SDK 累积器会给块挂 citations/parsed 等内部字段，只比语义面
    const projected = (msg.content as any[]).map((b) => (b.type === 'text' ? { type: b.type, text: b.text } : { type: b.type, id: b.id, name: b.name, input: b.input }))
    expect(projected).toEqual([
      { type: 'text', text: 'AB' },
      { type: 'tool_use', id: 't1', name: 'X', input: {} },
    ])
  })

  test('B8：含 reasoning 的帧序两路等价（thinking 块同形，含 signature 占位）', async () => {
    const frames = [
      { id: 'msg_1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { reasoning_content: 'let me think' }, finish_reason: null }] },
      { id: 'msg_1', choices: [{ index: 0, delta: { content: 'run ls' }, finish_reason: null }] },
      { id: 'msg_1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { id: 'msg_1', choices: [], usage: { prompt_tokens: 2, completion_tokens: 1 } },
    ]
    const { OpenAiChunkAccumulator } = await import('../chunkAccumulator.js')
    const { openAiCompletionToAnthropicMessage } = await import('../inbound.js')
    const m = new OpenAiToAnthropicStream()
    const streamed = await finalFromSse([...frames.flatMap((c) => m.push(c as any)), ...m.finish()].map(sseFrame).join(''))
    const acc = new OpenAiChunkAccumulator()
    for (const c of frames) acc.feed(c as any)
    const rebuilt = openAiCompletionToAnthropicMessage(acc.build()) as any
    const streamedContent = (streamed.content as any[]).map(({ citations: _c, ...rest }) => rest)
    expect(rebuilt.content).toEqual(streamedContent)
    expect(rebuilt.content[0]).toEqual({ type: 'thinking', thinking: 'let me think', signature: '' })
  })

  test('B8 已知坍缩（codex R1 P2 处置=文档化接受）：交错 reasoning 非流式重建折叠为前置单 thinking 块', async () => {
    // 交错形状 r1→text→r2：流式保留分段（wire 有顺序），非流式 OpenAI completion 表示只有单一
    // reasoning_content + content 字符串——上游自己的非流式响应同样如此坍缩，这是方言表示的
    // 固有上限而非重建缺陷。真实推理上游（R1 系）reasoning 恒先行，交错仅为防御面。
    const frames = [
      { id: 'msg_1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { reasoning_content: 'r1' }, finish_reason: null }] },
      { id: 'msg_1', choices: [{ index: 0, delta: { content: 't' }, finish_reason: null }] },
      { id: 'msg_1', choices: [{ index: 0, delta: { reasoning_content: 'r2' }, finish_reason: null }] },
      { id: 'msg_1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]
    const { OpenAiChunkAccumulator } = await import('../chunkAccumulator.js')
    const { openAiCompletionToAnthropicMessage } = await import('../inbound.js')
    const acc = new OpenAiChunkAccumulator()
    for (const c of frames) acc.feed(c as any)
    const rebuilt = openAiCompletionToAnthropicMessage(acc.build()) as any
    expect(rebuilt.content).toEqual([
      { type: 'thinking', thinking: 'r1r2', signature: '' },
      { type: 'text', text: 't' },
    ])
  })

  /**
   * 「name 晚到」方言：首个 tool_call 帧只有 `{index:0, id:'', function:{name:'',
   * arguments:'…'}}`，function.name 在后续帧才下发。
   *
   * 两路此前判得不一样：非流式（chunkAccumulator「name 首见生效」）照单全收并重建成功，
   * 流式却 fail-closed 抛错 → SSE error 帧 → 回落非流式，用户在整个非流式窗口里看不到
   * 任何东西。两路对同一帧序列必须等价，这个形状此前从 golden 的缝里漏了过去。
   *
   * ⚠️ 这是对任意 OpenAI 方言上游的防御，**不是**某次线上事故的复现：当前 adeworker
   * 的透传分流要求首帧 name 非空（否则整个调用转缓冲、流尾整块下发），产不出这个形状。
   */
  const LATE_NAME_FRAMES = [
    { id: 'c1', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: '', type: 'function', function: { name: '', arguments: '{"path":"' } }] }, finish_reason: null }] },
    { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'Write', arguments: 'a.ts"' } }] }, finish_reason: null }] },
    { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] }, finish_reason: null }] },
    { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 4 } },
  ]

  test('name 晚到的 tool_call：两路等价（流式不得 fail-closed 把它推进非流式回落）', async () => {
    const { OpenAiChunkAccumulator } = await import('../chunkAccumulator.js')
    const { openAiCompletionToAnthropicMessage } = await import('../inbound.js')
    const m = new OpenAiToAnthropicStream()
    const streamed = await finalFromSse(
      [...LATE_NAME_FRAMES.flatMap((c) => m.push(c as any)), ...m.finish()].map(sseFrame).join(''),
    )
    const acc = new OpenAiChunkAccumulator()
    for (const c of LATE_NAME_FRAMES) acc.feed(c as any)
    const rebuilt = openAiCompletionToAnthropicMessage(acc.build()) as any
    // 缓冲住的 arguments 片段不得丢：拼出来必须是完整 JSON，且工具名取晚到的那个
    expect(streamed.content).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'Write', input: { path: 'a.ts' } },
    ])
    expect(rebuilt.content).toEqual(streamed.content)
    expect(rebuilt.stop_reason).toBe(streamed.stop_reason)
  })

  test('name 从头到尾都没来：两路都 fail-closed（宽松不等于放行无名工具调用）', async () => {
    const { OpenAiChunkAccumulator } = await import('../chunkAccumulator.js')
    const nameless = [
      { id: 'c1', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: '', type: 'function', function: { name: '', arguments: '前端' } }] }, finish_reason: null }] },
      { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ]
    const m = new OpenAiToAnthropicStream()
    for (const c of nameless) m.push(c as any)
    expect(() => m.finish()).toThrow(/never received function\.name/)
    // 非流式侧同样不得洗出空名工具调用
    const acc = new OpenAiChunkAccumulator()
    for (const c of nameless) acc.feed(c as any)
    expect(() => acc.build()).toThrow(/function\.name/)
  })

  test('非流式：同帧序经 chunkAccumulator 重建，与流式 finalMessage 等价', async () => {
    const { OpenAiChunkAccumulator } = await import('../chunkAccumulator.js')
    const { openAiCompletionToAnthropicMessage } = await import('../inbound.js')
    const m = new OpenAiToAnthropicStream()
    const streamed = await finalFromSse([...ACP_ADE_STREAM_FRAMES.flatMap((c) => m.push(c as any)), ...m.finish()].map(sseFrame).join(''))
    const acc = new OpenAiChunkAccumulator()
    for (const c of ACP_ADE_STREAM_FRAMES) acc.feed(c as any)
    const rebuilt = openAiCompletionToAnthropicMessage(acc.build()) as any
    // content 语义等价（流式侧 text 块带 citations:null 是 SDK 累积器补的展示字段，剥掉后比较）
    const streamedContent = (streamed.content as any[]).map(({ citations: _c, ...rest }) => rest)
    expect(rebuilt.content).toEqual(streamedContent)
    expect(rebuilt.stop_reason).toBe(streamed.stop_reason)
    expect(rebuilt.usage.input_tokens).toBe(streamed.usage.input_tokens)
    expect(rebuilt.usage.output_tokens).toBe(streamed.usage.output_tokens)
  })
})
