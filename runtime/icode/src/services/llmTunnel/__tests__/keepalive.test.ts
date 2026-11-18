import { describe, expect, test } from 'bun:test'

import { isServerKeepaliveFrame, isSkippableKeepaliveChunk } from '../keepalive.js'

// 两个谓词回答不同问题，故分开断言（codex 第 1 轮两条 P2 的共同根因：合并会让两边各错一处）。
// 「这帧推进生成了吗」不在这里 —— 它已改为观测 machine.push() 的实际输出（codex R6 P2），
// 见 keepalive.ts 头部注释与 tunnelFetch 的 onChunk。

describe('isSkippableKeepaliveChunk（能否安全跳过状态机）', () => {
  test('服务端保活帧形状（空 delta + finish_reason null）可跳过', () => {
    // adeworker llm_call_engine._stream_call 实际下发的字面形状
    expect(
      isSkippableKeepaliveChunk({
        id: 'chatcmpl-abc',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: null }],
      } as any),
    ).toBe(true)
  })

  test('llm_proxy_engine 的裸形状（无 id/object/model）同样可跳过', () => {
    expect(
      isSkippableKeepaliveChunk({
        choices: [{ index: 0, delta: {}, finish_reason: null }],
      } as any),
    ).toBe(true)
  })

  test('仅 role / 空 content / 空 tool_calls 数组可跳过（状态机对它们零动作）', () => {
    for (const delta of [{ role: 'assistant' }, { content: '' }, { tool_calls: [] }]) {
      expect(
        isSkippableKeepaliveChunk({ choices: [{ index: 0, delta, finish_reason: null }] } as any),
      ).toBe(true)
    }
  })

  test('choices 为空 / index !== 0 可跳过（状态机本就整帧忽略）', () => {
    expect(isSkippableKeepaliveChunk({ usage: { prompt_tokens: 3 } } as any)).toBe(true)
    expect(isSkippableKeepaliveChunk({ choices: [] } as any)).toBe(true)
    expect(
      isSkippableKeepaliveChunk({
        choices: [{ index: 1, delta: { content: 'hi' }, finish_reason: null }],
      } as any),
    ).toBe(true)
  })

  test('带 finish_reason 的帧不可跳过（它推进状态机）', () => {
    for (const fr of ['stop', 'tool_calls']) {
      expect(
        isSkippableKeepaliveChunk({
          choices: [{ index: 0, delta: {}, finish_reason: fr }],
        } as any),
      ).toBe(false)
    }
  })

  test('内容帧不可跳过', () => {
    for (const delta of [
      { content: 'hi' },
      { reasoning_content: '思考' },
      { tool_calls: [{ index: 0, function: { name: 'Bash' } }] },
    ]) {
      expect(
        isSkippableKeepaliveChunk({ choices: [{ index: 0, delta, finish_reason: null }] } as any),
      ).toBe(false)
    }
  })

  // ---- codex R1 P2：跳过 = 绕过 push() 的 fail-closed 校验，故对 tool_calls 一律保守 ----

  test('非数组 tool_calls 不可跳过 —— 必须交给状态机 fail-closed，不得静默丢工具调用', () => {
    expect(
      isSkippableKeepaliveChunk({
        choices: [{ index: 0, delta: { tool_calls: { index: 0 } }, finish_reason: null }],
      } as any),
    ).toBe(false)
  })

  test('零输出的 tool delta 不可跳过 —— index 缺失 / out-of-order 校验都在 push() 里', () => {
    // 这两种帧产零事件，但跳过它们会连带跳过 fail-closed 校验
    expect(
      isSkippableKeepaliveChunk({
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0 }] }, finish_reason: null }],
      } as any),
    ).toBe(false)
    expect(
      isSkippableKeepaliveChunk({
        choices: [
          { index: 0, delta: { tool_calls: [{ function: { arguments: '' } }] }, finish_reason: null },
        ],
      } as any),
    ).toBe(false)
  })
})

describe('isServerKeepaliveFrame（是服务端保活帧本身吗 —— 观测计数判据）', () => {
  test('两个 engine 的保活帧字面形状都判为真', () => {
    expect(
      isServerKeepaliveFrame({
        id: 'chatcmpl-abc',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: null }],
      } as any),
    ).toBe(true)
    // llm_proxy_engine 的裸形状
    expect(
      isServerKeepaliveFrame({
        choices: [{ index: 0, delta: {}, finish_reason: null }],
      } as any),
    ).toBe(true)
  })

  // ---- codex R3 P2：宽判据会把这几类误记成心跳，让无心跳的正常流也产出观测记录 ----

  test('角色初始化帧（delta:{role}）不是保活帧', () => {
    expect(
      isServerKeepaliveFrame({
        choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
      } as any),
    ).toBe(false)
  })

  test('usage-only 尾帧 / 空 choices 不是保活帧', () => {
    expect(isServerKeepaliveFrame({ usage: { prompt_tokens: 3 } } as any)).toBe(false)
    expect(isServerKeepaliveFrame({ choices: [] } as any)).toBe(false)
  })

  test('带 finish_reason 的空 delta 帧不是保活帧（它是终结帧）', () => {
    expect(
      isServerKeepaliveFrame({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      } as any),
    ).toBe(false)
  })

  test('空串 content / 空 tool_calls 数组不是保活帧（有键即非服务端保活形状）', () => {
    for (const delta of [{ content: '' }, { tool_calls: [] }]) {
      expect(
        isServerKeepaliveFrame({ choices: [{ index: 0, delta, finish_reason: null }] } as any),
      ).toBe(false)
    }
  })

  test('畸形 delta 形状一律不是保活帧（数组是 codex R7 P2：typeof 也是 object 且零键）', () => {
    for (const delta of [[], null, 'x', 0, undefined]) {
      expect(
        isServerKeepaliveFrame({ choices: [{ index: 0, delta, finish_reason: null }] } as any),
      ).toBe(false)
    }
  })

  test('内容帧不是保活帧；index !== 0 也不是', () => {
    expect(
      isServerKeepaliveFrame({
        choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
      } as any),
    ).toBe(false)
    expect(
      isServerKeepaliveFrame({ choices: [{ index: 1, delta: {}, finish_reason: null }] } as any),
    ).toBe(false)
  })

  test('宽窄关系：保活帧 ⊂ 可跳过', () => {
    const frames = [
      { choices: [{ index: 0, delta: {}, finish_reason: null }] },
      { choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 1 } },
    ]
    for (const f of frames) {
      if (isServerKeepaliveFrame(f as any)) {
        expect(isSkippableKeepaliveChunk(f as any)).toBe(true) // 子集
      }
    }
  })
})
