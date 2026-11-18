import { describe, expect, test } from 'bun:test'
import { OpenAiToAnthropicStream } from '../stream.js'
import { OpenAiChunkAccumulator } from '../chunkAccumulator.js'
import { EmptyStreamError } from '../emptyStream.js'
import { TruncatedStreamError } from '../truncation.js'

const textChunk = (content: string, extra: Record<string, unknown> = {}) => ({
  id: 'chatcmpl-1', object: 'chat.completion.chunk', model: 'm1',
  choices: [{ index: 0, delta: { content }, finish_reason: null }], ...extra,
})

const reasoningChunk = (reasoning_content: unknown) => ({
  id: 'chatcmpl-1', object: 'chat.completion.chunk', model: 'm1',
  choices: [{ index: 0, delta: { reasoning_content }, finish_reason: null }],
})

describe('OpenAiToAnthropicStream', () => {
  test('纯文本流：message_start → block start/delta/stop → message_delta → message_stop', () => {
    const s = new OpenAiToAnthropicStream()
    const ev1 = s.push(textChunk('Hel') as any)
    expect(ev1.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta'])
    expect((ev1[0] as any).message).toMatchObject({ id: 'chatcmpl-1', role: 'assistant', model: 'm1', content: [] })
    expect(ev1[2]).toEqual({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } })

    const ev2 = s.push(textChunk('lo') as any)
    expect(ev2).toEqual([{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }])

    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    s.push({ id: 'chatcmpl-1', choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } } as any)
    const fin = s.finish()
    expect(fin.map((e) => e.type)).toEqual(['content_block_stop', 'message_delta', 'message_stop'])
    expect(fin[1]).toEqual({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { input_tokens: 9, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    })
  })

  test('tool_calls 流：文本块收口后开 tool_use 块，arguments 走 input_json_delta', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('go') as any)
    const ev = s.push({
      id: 'chatcmpl-1',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }],
    } as any)
    expect(ev.map((e) => e.type)).toEqual(['content_block_stop', 'content_block_start'])
    expect(ev[1]).toEqual({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'Bash', input: {} } })

    const ev2 = s.push({
      id: 'chatcmpl-1',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"cmd"' } }] }, finish_reason: null }],
    } as any)
    expect(ev2).toEqual([{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"cmd"' } }])

    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] } as any)
    const fin = s.finish()
    expect(fin.map((e) => e.type)).toEqual(['content_block_stop', 'message_delta', 'message_stop'])
    expect((fin[1] as any).delta.stop_reason).toBe('tool_use')
  })

  // ── B8：reasoning_content → thinking 块合成（推理模型入向承载）──────────

  test('reasoning 先行再 content：thinking 块开/delta，content 到来时收口 thinking 开 text（R1 形状）', () => {
    const s = new OpenAiToAnthropicStream()
    const ev1 = s.push(reasoningChunk('let me ') as any)
    expect(ev1.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta'])
    expect((ev1[1] as any).content_block).toEqual({ type: 'thinking', thinking: '', signature: '' })
    expect(ev1[2]).toEqual({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'let me ' } })

    const ev2 = s.push(reasoningChunk('think') as any)
    expect(ev2).toEqual([{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'think' } }])

    const ev3 = s.push(textChunk('answer') as any)
    expect(ev3.map((e) => e.type)).toEqual(['content_block_stop', 'content_block_start', 'content_block_delta'])
    expect((ev3[0] as any).index).toBe(0)
    expect((ev3[1] as any).content_block).toEqual({ type: 'text', text: '' })
    expect((ev3[1] as any).index).toBe(1)
  })

  test('reasoning-only 响应：finish 收口 thinking 块', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(reasoningChunk('only thoughts') as any)
    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    const fin = s.finish()
    expect(fin.map((e) => e.type)).toEqual(['content_block_stop', 'message_delta', 'message_stop'])
    expect((fin[0] as any).index).toBe(0)
  })

  test('reasoning→tool_calls：tool 开块前 thinking 收口', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(reasoningChunk('plan') as any)
    const ev = s.push({
      id: 'chatcmpl-1',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }],
    } as any)
    expect(ev.map((e) => e.type)).toEqual(['content_block_stop', 'content_block_start'])
    expect((ev[0] as any).index).toBe(0)
    expect((ev[1] as any).content_block.type).toBe('tool_use')
  })

  test('同一 delta 同时带 reasoning_content 与 content：thinking 先、text 后，块序合法', () => {
    const s = new OpenAiToAnthropicStream()
    const ev = s.push({
      id: 'chatcmpl-1', model: 'm1',
      choices: [{ index: 0, delta: { reasoning_content: 'r', content: 'c' }, finish_reason: null }],
    } as any)
    expect(ev.map((e) => e.type)).toEqual([
      'message_start',
      'content_block_start', 'content_block_delta', // thinking@0
      'content_block_stop', 'content_block_start', 'content_block_delta', // text@1
    ])
    expect((ev[1] as any).content_block.type).toBe('thinking')
    expect((ev[4] as any).content_block.type).toBe('text')
    expect((ev[5] as any).delta).toEqual({ type: 'text_delta', text: 'c' })
  })

  test('content 之后再来 reasoning：另开新 thinking 块（不复用已收口块）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(reasoningChunk('r1') as any) // thinking@0
    s.push(textChunk('t') as any) // text@1
    const ev = s.push(reasoningChunk('r2') as any)
    expect(ev.map((e) => e.type)).toEqual(['content_block_stop', 'content_block_start', 'content_block_delta'])
    expect((ev[1] as any).index).toBe(2)
    expect((ev[1] as any).content_block).toEqual({ type: 'thinking', thinking: '', signature: '' })
  })

  test('非字符串 / 空串 reasoning_content：忽略不开块、不炸，主内容流不受影响（降级护栏）', () => {
    const s = new OpenAiToAnthropicStream()
    // 2026-07-31：空串 / 非法 reasoning 帧与服务端保活帧同属「零内容推进」，一并不再定型
    // message_start（spec §2.4 不变式 3）——此前它们会抢走首帧身份，把 id/model 钉成本帧的值
    expect(s.push(reasoningChunk('') as any)).toEqual([])
    expect(s.push(reasoningChunk(123) as any)).toEqual([])
    expect(s.push(reasoningChunk({ nested: true }) as any)).toEqual([])
    const ev = s.push(textChunk('ok') as any)
    expect(ev.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta'])
    expect((ev[1] as any).index).toBe(0) // 没有幽灵 thinking 块占用 index
  })

  test('无 choices 的 usage chunk 与含 error 的载荷不产事件、不炸', () => {
    const s = new OpenAiToAnthropicStream()
    expect(s.push({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } } as any)).toEqual([])
    expect(s.push({ error: { message: 'x' } } as any)).toEqual([])
  })

  test('未收到任何 chunk 直接 finish：零内容帧 fail-closed（对齐非流式 build() 闸门）', () => {
    const s = new OpenAiToAnthropicStream()
    expect(() => s.finish()).toThrow(/no content frames received before completion/)
  })

  test('两个顺序 tool_calls：块序合法（先 stop 再 start），互不串扰', () => {
    const s = new OpenAiToAnthropicStream()
    const ev1 = s.push({ id: 'c', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_a', type: 'function', function: { name: 'Bash', arguments: '{"a":1}' } }] }, finish_reason: null }] } as any)
    expect(ev1.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta'])
    const ev2 = s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'tu_b', type: 'function', function: { name: 'Read', arguments: '{"b":2}' } }] }, finish_reason: null }] } as any)
    expect(ev2).toEqual([
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_b', name: 'Read', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"b":2}' } },
    ])
    s.push({ id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] } as any)
    const fin = s.finish()
    expect(fin.map((e) => e.type)).toEqual(['content_block_stop', 'message_delta', 'message_stop'])
  })

  test('text→tool→text：第二段文本开新块 index，不复用旧 text 块', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('a') as any)
    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '{}' } }] }, finish_reason: null }] } as any)
    const ev = s.push(textChunk('b') as any)
    expect(ev.map((e) => e.type)).toEqual(['content_block_stop', 'content_block_start', 'content_block_delta'])
    expect((ev[1] as any).index).toBe(2)
    expect((ev[2] as any).delta).toEqual({ type: 'text_delta', text: 'b' })
  })

  test('tool_call 首 delta 无 id → 兜底 tu_<blockIndex>（钉死既有行为，与非流式 chunkAccumulator 对齐）', () => {
    const s = new OpenAiToAnthropicStream()
    const ev = s.push({
      id: 'c', model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }],
    } as any)
    expect(ev[1]).toEqual({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_0', name: 'Bash', input: {} } })
  })

  test('tool_call 首 delta id 为空串 → 兜底 tu_<blockIndex>（?? 不兜空串的分叉，需与 || 语义对齐；与 chunkAccumulator/inbound 两路一致）', () => {
    const s = new OpenAiToAnthropicStream()
    const ev = s.push({
      id: 'c', model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: '', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }],
    } as any)
    expect(ev[1]).toEqual({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_0', name: 'Bash', input: {} } })
  })

  test('tool_call 首 delta 无 function.name → 不就地抛错，先缓冲（name 晚到是真实方言，抛错会把该轮推进非流式回落）', () => {
    const s = new OpenAiToAnthropicStream()
    // 缓冲期只定型 message_start（任何非保活帧都会），**不产任何 content 事件**：
    // Anthropic 协议要求 content_block_start 当场带工具名，name 未知就开不了块
    expect(
      s
        .push({
          id: 'c', model: 'm',
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { arguments: '{"a"' } }] }, finish_reason: null }],
        } as any)
        .map((e: any) => e.type),
    ).toEqual(['message_start'])
    // name 到了才开块，且缓冲的 arguments 片段必须补发在前（否则拼出坏 JSON）
    const events = s.push({
      id: 'c',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'Bash', arguments: ':1}' } }] }, finish_reason: null }],
    } as any)
    expect(events.map((e: any) => e.type)).toEqual(['content_block_start', 'content_block_delta', 'content_block_delta'])
    expect((events[0] as any).content_block).toEqual({ type: 'tool_use', id: 'tu_1', name: 'Bash', input: {} })
    expect((events[1] as any).delta.partial_json).toBe('{"a"')
    expect((events[2] as any).delta.partial_json).toBe(':1}')
  })

  test('name 全程没到 → finish() fail-closed，且报的是「没等到 name」不是「一帧内容都没收到」', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({
      id: 'c', model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { arguments: '前端' } }] }, finish_reason: null }],
    } as any)
    // 缓冲块不得脏置 contentEmitted；但错误必须是这条专属的，落到零内容闸门会把真根因藏起来
    expect(() => s.finish()).toThrow(/never received function\.name/)
  })

  test('缓冲期后跟正常文本：文本照常出，收尾仍因无名 tool_call fail-closed（不静默丢工具调用）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'x' } }] }, finish_reason: null }] } as any)
    const textEvents = s.push({ id: 'c', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] } as any)
    expect(textEvents.map((e: any) => e.type)).toContain('content_block_delta')
    expect(() => s.finish()).toThrow(/never received function\.name/)
  })

  test('已收口 tool_call index 的迟到增量：fail-closed 抛可解释错误', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_a', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }] } as any)
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'tu_b', type: 'function', function: { name: 'Read', arguments: '' } }] }, finish_reason: null }] } as any)
    expect(() => s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"late":1}' } }] }, finish_reason: null }] } as any)).toThrow(/closed index 0/)
  })

  // ── Task 12：tool_call 缺 index / 非 0 choice fail-closed 守卫 ──────────

  test('tool_call delta 缺 index（undefined）→ fail-closed 抛可解释错误，不落坏 Map key', () => {
    const s = new OpenAiToAnthropicStream()
    expect(() => s.push({
      id: 'c', model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '' } }] as any }, finish_reason: null }],
    } as any)).toThrow(/missing index/)
  })

  test('choice.index !== 0（n>1 方言）→ 流式忽略该 chunk，返回空产出，不串拼进 choice 0', () => {
    const s = new OpenAiToAnthropicStream()
    const ev = s.push({
      id: 'c', model: 'm',
      choices: [{ index: 1, delta: { content: 'from choice 1' }, finish_reason: null }],
    } as any)
    expect(ev).toEqual([])
    // choice 0 尚未开过内容块：finish 应仍走零内容帧 fail-closed（证明 choice 1 未被当作 choice 0 消费）
    expect(() => s.finish()).toThrow(/no content frames received before completion/)
  })

  // ── 无终结帧 fail-closed（2026-07-30 事故形态）──────────────────────────

  test('有内容但从未收到 finish_reason → finish() 抛 TruncatedStreamError，不合成 end_turn', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('已完整提取需求文档内容，现在生成研发详细设计') as any)
    expect(() => s.finish()).toThrow(TruncatedStreamError)
    expect(() => s.finish()).toThrow(/ended without finish_reason/)
  })

  test('tool_use 块已下发但流无终结帧 → 同样抛（半截 tool_call 不得被当作模型收尾）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'tu_a', type: 'function', function: { name: 'Bash', arguments: '{"command":"' } }] }, finish_reason: null }] } as any)
    expect(() => s.finish()).toThrow(TruncatedStreamError)
  })

  test('finish_reason 为 stop 仍正常映射 end_turn（反向护栏：闸门只针对缺失，不得扩到 default 分支）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('done') as any)
    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    const fin = s.finish()
    expect((fin.find((e) => e.type === 'message_delta') as any).delta.stop_reason).toBe('end_turn')
  })

  test('零内容 + 无终结帧 → 仍抛零内容那条（两道闸门顺序钉死，零内容的报错更具体）', () => {
    const s = new OpenAiToAnthropicStream()
    expect(() => s.finish()).toThrow(/no content frames received before completion/)
  })

  test('逃生口开启：无终结帧降级为 end_turn 并置 degradedMissingFinishReason（供调用方落观测日志）', () => {
    const s = new OpenAiToAnthropicStream({ allowMissingFinishReason: true })
    s.push(textChunk('half') as any)
    const fin = s.finish()
    expect((fin.find((e) => e.type === 'message_delta') as any).delta.stop_reason).toBe('end_turn')
    expect(s.degradedMissingFinishReason).toBe(true)
  })

  test('逃生口开启但流正常收尾 → 不置降级标志（避免观测日志把正常流量也报成截断）', () => {
    const s = new OpenAiToAnthropicStream({ allowMissingFinishReason: true })
    s.push(textChunk('ok') as any)
    s.push({ id: 'chatcmpl-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    s.finish()
    expect(s.degradedMissingFinishReason).toBe(false)
  })

  // ---- 保活帧不定型 message_start（spec 2026-07-31 §2.4 不变式 3）----

  test('保活帧作首帧：零事件；message_start 推迟到首个内容帧，元数据首个非空生效', () => {
    const s = new OpenAiToAnthropicStream()
    // 服务端实际形状：保活帧带 id 但不带 model（model 只在上游 chunk 的转换产物里）
    expect(s.push({ id: 'hb-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)).toEqual([])
    expect(s.push({ choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)).toEqual([])

    const ev = s.push(textChunk('hi') as any)
    expect(ev.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta'])
    // id 取首个非空（保活帧的 hb-1），model 取首个非空（保活帧没有 → 内容帧的 m1）——
    // 与 chunkAccumulator.feed 逐条同语义，同一序列两路合成出同一个 message 身份（codex R1 P2）
    expect((ev[0] as any).message).toMatchObject({ id: 'hb-1', model: 'm1' })
  })

  test('元数据首个非空：被跳过帧的 id/model 不丢（流式与非流式两路身份一致）', () => {
    const s = new OpenAiToAnthropicStream()
    // 首帧 role-only 携带唯一 id/model，后续内容帧省略这两个可选字段
    s.push({ id: 'up-7', model: 'gpt-x', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] } as any)
    const ev = s.push({ choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] } as any)
    expect((ev[0] as any).message).toMatchObject({ id: 'up-7', model: 'gpt-x' })
  })

  test('全程无 id → message_start 兜底 msg_tunnel（与 chunkAccumulator 的 chatcmpl_tunnel 同形）', () => {
    const s = new OpenAiToAnthropicStream()
    const ev = s.push({ choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] } as any)
    expect((ev[0] as any).message).toMatchObject({ id: 'msg_tunnel', model: '' })
  })

  test('内容之后的保活帧同样零事件，不干扰已开块', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('a') as any)
    expect(s.push({ choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)).toEqual([])
    expect(s.push(textChunk('b') as any)).toEqual([
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'b' } },
    ])
  })

  test('保活帧不绕过零内容闸门：整轮只有保活帧 → finish() 仍 fail-closed', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'hb-1', choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)
    s.push({ id: 'hb-2', choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)
    expect(() => s.finish()).toThrow(/no content frames received before completion/)
  })

  // ── 2026-08-06 事故形态（会话 e840dca1）：保活帧 + 合成 final_chunk，两帧都不带 model ──

  test('线上形态：message_start 已发出（model 为空）但零内容 → EmptyStreamError + 完整诊断串', () => {
    const s = new OpenAiToAnthropicStream()
    // 保活帧被跳过（不定型 message_start），但 id 在 early return 之前就被吸收
    expect(s.push({ id: 'chatcmpl-c52665472f454dadb3fd1a6f', choices: [{ index: 0, delta: {}, finish_reason: null }] } as any)).toEqual([])
    // final_chunk 带 finish_reason 故不是保活帧 → 定型 message_start，但 delta 无内容
    const ev = s.push({ id: 'chatcmpl-c52665472f454dadb3fd1a6f', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    expect(ev.map((e) => e.type)).toEqual(['message_start'])
    // model 为空串正是线上 bodyPreview 里那个 "model":"" —— 判据：model 只出现在上游 chunk 的
    // 转换产物里，服务端合成的保活帧与收尾帧都不带它
    expect((ev[0] as any).message.model).toBe('')
    expect(() => s.finish()).toThrow(EmptyStreamError)
    expect(() => s.finish()).toThrow(
      /\[finish_reason=stop, chunks=2, skipped=1, upstream_model=none, id=chatcmpl-c52665472f454dadb3fd1a6f\]/,
    )
  })

  test('零内容 + 从未见过 finish_reason → finish_reason=none（与「见过 stop」区分，别报成 stop）', () => {
    const s = new OpenAiToAnthropicStream()
    // id=none 与 upstream_model=none 判空规则一致：本路径有这个概念、只是没见到值，
    // 不能像「本路径证明不了 id」那样让字段整个消失
    expect(() => s.finish()).toThrow(
      /\[finish_reason=none, chunks=0, skipped=0, upstream_model=none, id=none\]/,
    )
  })

  test('upstream_model 报出真实模型名 ⇒ 帧确实来自上游产物（区分「上游没吐」与「服务端没转发」）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', model: 'glm-5v-turbo', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] } as any)
    expect(() => s.finish()).toThrow(/finish_reason=length, chunks=1, skipped=0, upstream_model=glm-5v-turbo/)
  })

  test('n>1 方言帧与无 choices 帧都计进 skipped（诊断要能看出「收到过帧但全被跳过」）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [], usage: { prompt_tokens: 1, completion_tokens: 0 } } as any)
    s.push({ id: 'c', choices: [{ index: 1, delta: { content: 'from choice 1' }, finish_reason: null }] } as any)
    expect(() => s.finish()).toThrow(/chunks=2, skipped=2/)
  })

  test('带 finish_reason 的空 delta 帧不是保活帧：仍被吸收为终结标记', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('x') as any)
    s.push({ id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] } as any)
    const fin = s.finish()
    expect((fin.find((e) => e.type === 'message_delta') as any).delta.stop_reason).toBe('tool_use')
  })

  test('保活帧仍吸收 usage（usage-only 尾帧在保活判据内，但不能丢 usage）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push(textChunk('x') as any)
    s.push({ id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } as any)
    s.push({ id: 'c', choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } } as any)
    const fin = s.finish()
    expect((fin.find((e) => e.type === 'message_delta') as any).usage).toMatchObject({
      input_tokens: 7, output_tokens: 3,
    })
  })

  // tool_call id 取值序必须与非流式 chunkAccumulator 的「首见生效」一致：该 id 是黑名单裁决的
  // 配对键，两路分叉 = 拦截行为随传输路径漂移（golden 用例首帧 id 为空串，钉不住此面）
  test('缓冲期首见 id 优先于开块帧 id（与非流式 chunkAccumulator 同序）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { arguments: '{' } }] }, finish_reason: null }] } as any)
    const events = s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_b', function: { name: 'Bash', arguments: '}' } }] }, finish_reason: null }] } as any)
    const start = events.find((e) => e.type === 'content_block_start') as any
    expect(start.content_block.id).toBe('call_a')
  })

  // 旧客户端兼容锚点（spec 2026-08-04-blacklist-verdict-passthrough-design §2）：黑名单裁决帧
  // （顶层无 choices）对不认识它的重建路径必须恒为 no-op —— 未来给无 choices chunk 加语义前先撞这条
  test('verdict 形状 chunk（无 choices）零事件产出且不定型 message', () => {
    const s = new OpenAiToAnthropicStream()
    const events = s.push({
      id: 'chatcmpl-1',
      object: 'loom.blacklist_verdict',
      loom_blacklist: { version: 1, blocked: [{ tool_call_id: 'c', tool_name: 'Bash', matched_rule: 'rm' }] },
    } as any)
    expect(events).toHaveLength(0)
  })

  // 迟到 id 漂移哨兵：name 先到（空 id 开块，兜底 tu_N）、真 id 后到的方言形状——
  // content_block_start 已发射无法回填，本路配对键与非流式累积器（首个非空 id 生效）分叉，
  // 唯一暴露面是这个哨兵（tunnelFetch 流终止时汇总成 llm_tunnel_tool_call_id_drift warn）
  test('块已开后迟到的非空 id 置 toolCallIdDrift 哨兵（记首例）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: '', function: { name: 'Bash', arguments: '{' } }] }, finish_reason: null }] } as any)
    expect(s.toolCallIdDrift).toBeNull()
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { arguments: '}' } }] }, finish_reason: null }] } as any)
    expect(s.toolCallIdDrift).toEqual({ index: 0, emittedId: 'tu_0', lateId: 'call_a' })
  })

  // 假阳性反证：开块时已见过真实 id 时，非流式累积器（`if (tc.id && !entry.id)`）同样不采纳
  // 迟到 id，两路都定格 'call_a'，无分叉 —— 置位不仅是假警报，还会占掉「只记首例」的槽位，
  // 把同一条流里其后真正的兜底分叉掩蔽掉
  test('开块时已有真实 id 时，迟到异 id 不算漂移（两路都定格首见 id）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'Bash', arguments: '{' } }] }, finish_reason: null }] } as any)
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_b', function: { arguments: '}' } }] }, finish_reason: null }] } as any)
    expect(s.toolCallIdDrift).toBeNull()
  })

  // 兜底 id 的下标必须是 OpenAI tool_call index，不是 Anthropic 内容块序号：前置 text 块会让
  // 两者分家，同一响应在流式 / 非流式两路合成出不同 tool_use.id
  test('空 id 兜底取 OpenAI tool_call index（前置 text 块不影响）', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] } as any)
    const events = s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: '', function: { name: 'Bash', arguments: '{}' } }] }, finish_reason: null }] } as any)
    const start = events.find((e) => e.type === 'content_block_start' && (e as any).content_block?.type === 'tool_use') as any
    expect(start.content_block.id).toBe('tu_0')
  })

  test('块已开后重复同 id 不算漂移', () => {
    const s = new OpenAiToAnthropicStream()
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'Bash', arguments: '{' } }] }, finish_reason: null }] } as any)
    s.push({ id: 'c', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { arguments: '}' } }] }, finish_reason: null }] } as any)
    expect(s.toolCallIdDrift).toBeNull()
  })
})

describe('入向 arguments 类型守卫：流式与非流式必须同判（spec 2026-08-05 §10.0）', () => {
  /** 同一帧序列喂两路，比对最终 input —— 两路分叉是这批 LOOM PATCH 一直在治的问题类 */
  function bothPaths(argumentsValue: unknown): { streaming: unknown; nonStreaming: unknown } {
    const chunks = [
      {
        id: 'c1',
        model: 'm',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 't1', function: { name: 'Bash', arguments: argumentsValue } }],
            },
          },
        ],
      },
      { id: 'c1', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ]

    const machine = new OpenAiToAnthropicStream()
    let partial = ''
    for (const chunk of chunks) {
      for (const ev of machine.push(chunk as any)) {
        if (ev.type === 'content_block_delta' && (ev as any).delta?.type === 'input_json_delta') {
          const fragment = (ev as any).delta.partial_json
          expect(typeof fragment).toBe('string') // partial_json 的类型契约
          partial += fragment
        }
      }
    }
    machine.finish()

    const acc = new OpenAiChunkAccumulator()
    for (const chunk of chunks) acc.feed(chunk as any)
    const rebuilt = acc.build() as any
    const rebuiltArgs = rebuilt.choices[0].message.tool_calls[0].function.arguments

    return { streaming: JSON.parse(partial), nonStreaming: JSON.parse(rebuiltArgs) }
  }

  test('对象形态 arguments：两路产出深等，且 partial_json 是 string', () => {
    const { streaming, nonStreaming } = bothPaths({ cmd: 'ls', n: 2 })
    expect(streaming).toEqual({ cmd: 'ls', n: 2 })
    expect(nonStreaming).toEqual({ cmd: 'ls', n: 2 })
  })

  test('字符串形态 arguments：两路产出深等（默认路径零回归）', () => {
    const { streaming, nonStreaming } = bothPaths('{"cmd":"ls"}')
    expect(streaming).toEqual({ cmd: 'ls' })
    expect(nonStreaming).toEqual({ cmd: 'ls' })
  })

  test('数字形态 arguments：两路都 fail-closed 抛', () => {
    expect(() => bothPaths(42)).toThrow(/unsupported type/)
  })

  test('name 晚到的缓冲路径同样归一（对象片段不拼成 [object Object]）', () => {
    const machine = new OpenAiToAnthropicStream()
    machine.push({
      id: 'c1',
      model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: '', function: { name: '', arguments: { a: 1 } } }] } }],
    } as any)
    const events = machine.push({
      id: 'c1',
      model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'Bash' } }] } }],
    } as any)
    const fragments = events
      .filter((e) => e.type === 'content_block_delta' && (e as any).delta?.type === 'input_json_delta')
      .map((e) => (e as any).delta.partial_json)
    expect(fragments.join('')).toBe('{"a":1}')
  })
})
