import { describe, expect, test } from 'bun:test'
import { completionFromResult, OpenAiChunkAccumulator } from '../chunkAccumulator.js'
import { EmptyStreamError } from '../emptyStream.js'
import { TruncatedStreamError } from '../truncation.js'

describe('OpenAiChunkAccumulator', () => {
  test('text 多帧拼接 + final chunk 的 finish_reason/usage 取尾', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'He' }, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { content: 'y' }, finish_reason: null }] })
    acc.feed({ id: 'c2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } })
    expect(acc.build()).toEqual({
      id: 'c1',
      object: 'chat.completion',
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hey' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    })
  })

  test('reasoning_content 多帧累积进重建 completion（B8 非流式路径）', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { reasoning_content: 'let me ' }, finish_reason: null }] } as any)
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { reasoning_content: 'think' }, finish_reason: null }] } as any)
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    const built = acc.build() as any
    expect(built.choices[0].message.reasoning_content).toBe('let me think')
    expect(built.choices[0].message.content).toBe('answer')
  })

  test('无 reasoning 时 message 不带 reasoning_content 字段（字节稳定）；非字符串忽略', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'x', reasoning_content: 123 }, finish_reason: 'stop' }] } as any)
    const built = acc.build() as any
    expect('reasoning_content' in built.choices[0].message).toBe(false)
  })

  test('多 tool_call 按 index 聚合（acp_ade 整块帧与标准增量流都吃）', () => {
    const acc = new OpenAiChunkAccumulator()
    // acp_ade 形态：每个 tool_call 一帧、arguments 一次给全
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 1, id: 'tb', type: 'function', function: { name: 'Y', arguments: '{"b":2}' } }] }, finish_reason: null }] })
    // 标准增量形态：同 index 分帧拼 arguments
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'ta', type: 'function', function: { name: 'X', arguments: '{"a"' } }] }, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    const built = acc.build() as any
    expect(built.choices[0].finish_reason).toBe('tool_calls')
    expect(built.choices[0].message.content).toBe(null)
    expect(built.choices[0].message.tool_calls).toEqual([
      { id: 'ta', type: 'function', function: { name: 'X', arguments: '{"a":1}' } },
      { id: 'tb', type: 'function', function: { name: 'Y', arguments: '{"b":2}' } },
    ])
  })

  test('tool_call 无 id → build() 兜底 tu_<index>（与流式 stream.ts 兜底格式对齐，防出向以空 id 配对 400）', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, type: 'function', function: { name: 'X', arguments: '{}' } }] }, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    const built = acc.build() as any
    expect(built.choices[0].message.tool_calls).toEqual([
      { id: 'tu_0', type: 'function', function: { name: 'X', arguments: '{}' } },
    ])
  })

  test('reasoning_content 帧忽略（不进重建内容）但计入帧数', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'thinking...' } as any, finish_reason: null }] })
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })
    const built = acc.build() as any
    expect(built.choices[0].message.content).toBe('ok')
    expect(acc.contentFrames).toBe(2)
  })

  test('零帧 build → 抛可解释错误', () => {
    const acc = new OpenAiChunkAccumulator()
    expect(() => acc.build()).toThrow(/no stream frames/)
  })

  test('usage-only 尾帧（include_usage：choices 空）不计内容帧——纯 usage 流仍走零帧 fail-closed', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 3, completion_tokens: 0 } } as any)
    expect(acc.contentFrames).toBe(0)
    expect(() => acc.build()).toThrow(/no stream frames/)
  })

  test('仅 finish 帧（无 content/reasoning/tool_calls delta）不计内容帧——空补全不得洗成合法空消息', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 0 } })
    expect(acc.contentFrames).toBe(0)
    expect(() => acc.build()).toThrow(/no stream frames/)
  })

  // ── 2026-08-06 零内容：类型 + 诊断串（claude.ts 靠类型路由恢复分支，靠诊断串定位根因）──

  test('零内容抛的是 EmptyStreamError（不是普通 Error）——claude.ts 据此不回落非流式', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    expect(() => acc.build()).toThrow(EmptyStreamError)
  })

  test('诊断串带出现场，且与流式路同格式同口径（skipped 用与 stream.push 一致的可跳过判据）', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'chatcmpl-abc', choices: [{ index: 0, delta: {}, finish_reason: null }] })
    acc.feed({ id: 'chatcmpl-abc', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    // skipped=1 而非 2：带 finish_reason 的 final_chunk 不是可跳过帧 —— 与 stream.test.ts
    // 对同一条 2 帧序列的断言逐字一致，两路 grep 出来的数必须能直接对比
    expect(() => acc.build()).toThrow(
      /\[finish_reason=stop, chunks=2, skipped=1, upstream_model=none, id=chatcmpl-abc\]/,
    )
  })

  test('upstream_model 报出真实模型名时说明帧确实来自上游产物（与 none 区分「服务端没转发」）', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'glm-5v-turbo', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
    expect(() => acc.build()).toThrow(/upstream_model=glm-5v-turbo/)
  })

  // ── Task 12：tool_call 缺 index / 非 0 choice fail-closed 守卫 ──────────

  test('tool_call delta 缺 index（undefined）→ fail-closed 抛可解释错误，不落坏 Map key', () => {
    const acc = new OpenAiChunkAccumulator()
    expect(() => acc.feed({
      id: 'c1', model: 'm',
      choices: [{ index: 0, delta: { tool_calls: [{ id: 'ta', type: 'function', function: { name: 'X', arguments: '{}' } }] as any }, finish_reason: null }],
    })).toThrow(/missing index/)
  })

  // ── 无终结帧 fail-closed（与流式 stream.ts 同构面：acp_ade 对 stream=false 同样以流帧下发）──

  test('有内容帧但从未收到 finish_reason → build() 抛 TruncatedStreamError，不再 ?? stop 兜底', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '半截' }, finish_reason: null }] })
    expect(() => acc.build()).toThrow(TruncatedStreamError)
    expect(() => acc.build()).toThrow(/ended without finish_reason/)
  })

  test('零内容帧 + 无终结帧 → 仍抛零帧那条（两道闸门顺序与流式一致）', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', choices: [], usage: { prompt_tokens: 1, completion_tokens: 0 } } as any)
    expect(() => acc.build()).toThrow(/no stream frames/)
  })

  test('逃生口开启：无终结帧归一成 stop 并置降级标志', () => {
    const acc = new OpenAiChunkAccumulator({ allowMissingFinishReason: true })
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: '半截' }, finish_reason: null }] })
    const built = acc.build() as any
    expect(built.choices[0].finish_reason).toBe('stop')
    expect(acc.degradedMissingFinishReason).toBe(true)
  })

  test('choice.index !== 0（n>1 方言）→ feed 忽略该 chunk，不计入内容帧、不进重建内容', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'c1', model: 'm', choices: [{ index: 1, delta: { content: 'from choice 1' }, finish_reason: null }] })
    expect(acc.contentFrames).toBe(0)
    expect(() => acc.build()).toThrow(/no stream frames/)
  })
})

describe('completionFromResult', () => {
  test('result.body 是完整 completion → 提取；裸 completion 也认', () => {
    const comp = { id: 'c1', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] }
    expect(completionFromResult({ body: comp })).toBe(comp)
    expect(completionFromResult(comp as any)).toBe(comp)
  })

  test('{stopReason} / 空 choices / null → fail-closed 抛错', () => {
    expect(() => completionFromResult({ stopReason: 'stop' })).toThrow(/no stream frames and result carries no chat\.completion/)
    expect(() => completionFromResult({ body: { choices: [] } })).toThrow(/chat\.completion/)
    expect(() => completionFromResult(null)).toThrow(/chat\.completion/)
  })

  test('第三处零内容出口同样打 EmptyStreamError 标，且把 stopReason 记进诊断串', () => {
    // 不传 seen 时才是「真的一帧都没见过」：chunks=0，且不冒出 upstream_model / id
    // （证明不了「见过帧但没带 model」这个结论）。
    expect(() => completionFromResult({ stopReason: 'length' })).toThrow(EmptyStreamError)
    expect(() => completionFromResult({ stopReason: 'length' })).toThrow(
      /\[finish_reason=length, chunks=0\]/,
    )
    // 缺 stopReason 时报 none 而不是编一个
    expect(() => completionFromResult(null)).toThrow(/\[finish_reason=none, chunks=0\]/)
  })

  test('收到过帧但零内容时报真实现场，不是 chunks=0（调用点只判 contentFrames，不判 framesSeen）', () => {
    // 2026-08-06 事故同一形态跑在 stream=false 上：保活帧 + 合成 final_chunk，
    // acc.framesSeen=2 / contentFrames=0 → tunnelFetch 走 completionFromResult 分支。
    // 报 chunks=0 会指向「服务端一帧都没转发」这个**另一个**根因，且丢掉已吸收的 model / id。
    const acc = new OpenAiChunkAccumulator()
    acc.feed({ id: 'chatcmpl-abc', choices: [{ index: 0, delta: {}, finish_reason: null }] })
    acc.feed({ id: 'chatcmpl-abc', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    expect(acc.contentFrames).toBe(0)
    expect(() => completionFromResult({ stopReason: 'stop' }, acc.emptyStreamDiagnostics())).toThrow(
      /\[finish_reason=stop, chunks=2, skipped=1, upstream_model=none, id=chatcmpl-abc\]/,
    )
  })

  test('第四处出口：body 有 choices 但 message 无内容 → 同样 fail-closed，不放行去合成 content:[]', () => {
    // 放行的话 openAiCompletionToAnthropicMessage 会产出 content:[] 的空 Message —— 无错误、
    // 无诊断串、claude.ts 的 fallbackCause 也不会是 'empty'，正是本失败类要禁的静默空回复。
    const empty = {
      body: {
        id: 'chatcmpl-abc',
        model: 'glm-5v-turbo',
        choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: 'stop' }],
      },
    }
    expect(() => completionFromResult(empty)).toThrow(EmptyStreamError)
    expect(() => completionFromResult(empty)).toThrow(
      /\[finish_reason=stop, chunks=0, upstream_model=glm-5v-turbo, id=chatcmpl-abc\]/,
    )
    // 三种内容各自都足以放行（判据与 inbound.openAiCompletionToAnthropicMessage 逐条对位）
    const withReasoning = { body: { choices: [{ index: 0, message: { role: 'assistant', reasoning_content: 'think' }, finish_reason: 'stop' }] } }
    const withToolCalls = { body: { choices: [{ index: 0, message: { role: 'assistant', tool_calls: [{ id: 't', function: { name: 'f', arguments: '{}' } }] }, finish_reason: 'stop' }] } }
    expect(completionFromResult(withReasoning)).toBe(withReasoning.body as any)
    expect(completionFromResult(withToolCalls)).toBe(withToolCalls.body as any)
  })

  // 旧客户端兼容锚点（spec 2026-08-04-blacklist-verdict-passthrough-design §2）：黑名单裁决帧
  // （顶层无 choices）对不认识它的重建路径必须恒为 no-op —— 未来给无 choices chunk 加语义前先撞这条
  test('verdict 形状 chunk（无 choices）不计 contentFrames 不入聚合', () => {
    const acc = new OpenAiChunkAccumulator()
    acc.feed({
      id: 'chatcmpl-1',
      object: 'loom.blacklist_verdict',
      loom_blacklist: { version: 1, blocked: [{ tool_call_id: 'c', tool_name: 'Bash', matched_rule: 'rm' }] },
    } as any)
    expect(acc.contentFrames).toBe(0)
  })
})
