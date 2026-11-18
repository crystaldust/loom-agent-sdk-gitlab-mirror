import { describe, expect, test } from 'bun:test'
import { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } from '../tunnelLog.js'

/** 语义缺口记录已改道 tunnelLog（默认落盘 cli_event，不再只有 DEBUG 可见）：拦其落盘出口取 meta.what。
 *  ⚠️ 必须 reset 限流 —— drift 事件按 `drift:${what}` 每 60s 一条，跨测试会互相吞。 */
function captureDropped(run: () => void): string[] {
  const whats: string[] = []
  resetTunnelLogThrottleForTest()
  setTunnelLogSinkForTest((ev) => {
    if (ev.message === 'llm_tunnel_dialect_drift') whats.push(String((ev.meta as Record<string, unknown>).what))
  })
  try {
    run()
  } finally {
    setTunnelLogSinkForTest(null)
    resetTunnelLogThrottleForTest()
  }
  return whats
}
import { __resetToolSchemaDialectCacheForTest, anthropicToOpenAiRequest } from '../outbound.js'

describe('anthropicToOpenAiRequest', () => {
  test('system + 文本消息 + 采样参数 + stream_options', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      system: [{ type: 'text', text: 'sys A', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 32000,
      temperature: 1,
      stop_sequences: ['END'],
      stream: true,
    })
    expect(out).toEqual({
      model: 'm1',
      messages: [
        { role: 'system', content: 'sys A' },
        { role: 'user', content: 'hi' },
      ],
      max_tokens: 32000,
      temperature: 1,
      stop: ['END'],
      stream: true,
      stream_options: { include_usage: true },
    })
  })

  test('tools 声明 + tool_choice 映射', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: 'x' }],
      tools: [{ name: 'Bash', description: 'run', input_schema: { type: 'object', properties: {} } }],
      tool_choice: { type: 'auto' },
      stream: false,
    })
    expect(out.tools).toEqual([
      { type: 'function', function: { name: 'Bash', description: 'run', parameters: { type: 'object', properties: {} } } },
    ])
    expect(out.tool_choice).toBe('auto')
    expect(out.stream).toBe(false)
    expect('stream_options' in out).toBe(false)
  })

  test('assistant tool_use → tool_calls；user tool_result → role:tool 消息', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [
        { role: 'assistant', content: [
          { type: 'text', text: 'run it' },
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { cmd: 'ls' } },
        ]},
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'ok' }], is_error: false },
          { type: 'text', text: 'next' },
        ]},
      ],
      stream: false,
    }) as { messages: unknown[] }
    expect(out.messages).toEqual([
      { role: 'assistant', content: 'run it', tool_calls: [
        { id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"ls"}' } },
      ]},
      { role: 'tool', tool_call_id: 'tu_1', content: 'ok' },
      { role: 'user', content: 'next' },
    ])
  })

  test('is_error tool_result 前缀 [error]；图片块转 data URI', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'tu_2', content: 'boom', is_error: true },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          { type: 'text', text: 'see' },
        ]},
      ],
      stream: false,
    }) as { messages: any[] }
    expect(out.messages[0]).toEqual({ role: 'tool', tool_call_id: 'tu_2', content: '[error] boom' })
    expect(out.messages[1]).toEqual({ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'text', text: 'see' },
    ]})
  })

  test('语义缺口显式降级：thinking 块与 cache_control 剥离但不抛错', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      thinking: { type: 'enabled', budget_tokens: 1000 },
      messages: [
        { role: 'assistant', content: [
          { type: 'thinking', thinking: 'hmm', signature: 'sig' },
          { type: 'text', text: 'answer', cache_control: { type: 'ephemeral' } },
        ]},
        { role: 'user', content: 'y' },
      ],
      stream: false,
    }) as { messages: any[] }
    expect('thinking' in out).toBe(false)
    expect(out.messages[0]).toEqual({ role: 'assistant', content: 'answer' })
  })

  test('tool_choice none 映射为 none（非 auto）', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1', messages: [{ role: 'user', content: 'x' }], tool_choice: { type: 'none' }, stream: false,
    })
    expect(out.tool_choice).toBe('none')
  })

  test('语义缺口显式记录：system cache_control 与 tool_result 不可传输媒体块落 llm_tunnel_dialect_drift', () => {
    const calls = captureDropped(() => {
      anthropicToOpenAiRequest({
        model: 'm1',
        system: [{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: [
          { type: 'tool_result', tool_use_id: 't1', content: [
            { type: 'text', text: 'ok' },
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } },
          ] },
        ] }],
        stream: false,
      })
    })
    expect(calls.some((m) => m.includes('cache_control (system)'))).toBe(true)
    expect(calls.some((m) => m.includes('tool_result block document'))).toBe(true)
  })

  // Read PDF / 非 base64 媒体的 tool_result 若原样丢弃则模型收到空字符串，会判定
  // 「文件为空 / 读取失败」并据此作答 —— 静默降级里最糟的一种。
  test('tool_result 不可传输媒体块（如 document / PDF）被丢时补占位，绝不产出空工具结果', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } },
        ] },
      ] }],
      stream: false,
    })
    const toolMsg = (out.messages as any[]).find((m) => m.role === 'tool')
    expect(toolMsg.content).not.toBe('')
    expect(toolMsg.content).toContain('共 1 项媒体内容')
    expect(toolMsg.content).toContain('无法传输')
  })

  test('tool_result 同时含文本、base64 image 与 document 时：图片提取到后续 user 消息，document 保留在原位追加被丢占位', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [
          { type: 'text', text: 'read ok' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } },
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } },
        ] },
      ] }],
      stream: false,
    })
    const toolMsg = (out.messages as any[]).find((m) => m.role === 'tool')
    expect(toolMsg.content.startsWith('read ok\n')).toBe(true)
    expect(toolMsg.content).toContain('[图片：共 1 张工具返回图片已附在后续用户消息中（tool_call_id: t1）]')
    expect(toolMsg.content).toContain('共 1 项媒体内容')
    const userMsg = (out.messages as any[]).find((m) => m.role === 'user')
    expect(userMsg).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '[工具结果图片 | tool_call_id: t1]' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
      ],
    })
  })

  // 「绝不产出空工具结果」必须覆盖到 image/document 之外，否则不变式只是测试名里的口号：
  // 内层块是别的被丢类型，或 content 是空数组（MCP transformResultContent 对无 text 无 blob 的
  // resource 返回 []），同样会让模型判定「工具没有返回内容」。
  test('tool_result 内层是非 text 非媒体的块：同样补占位，不产出空串', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [
          { type: 'some_future_block', payload: 'x' },
          { type: 'another_future_block' },
        ] },
      ] }],
      stream: false,
    })
    const c = (out.messages as any[]).find((m) => m.role === 'tool').content
    expect(c).not.toBe('')
    expect(c).toContain('共 2 项非文本内容')
  })

  // 补占位的边界必须**只**覆盖 finding 点名的两种残留（非媒体被丢块 / 空数组）。
  // 「工具确实返回了一个空文本块」不在其列——那是工具的真实输出，改它等于扩大行为变更面。
  test('tool_result 只有空 text 块：逐字节维持现状（仍发空串，不补占位）', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '' }] },
      ] }],
      stream: false,
    })
    expect((out.messages as any[]).find((m) => m.role === 'tool').content).toBe('')
  })

  test('tool_result content 是空数组：补「结果为空」而不是空串', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [] }] }],
      stream: false,
    })
    expect((out.messages as any[]).find((m) => m.role === 'tool').content).toBe('[工具结果为空]')
  })

  test('媒体块优先：既有不可传输媒体又有其它被丢块时用媒体文案（提到像素内容才有指导意义）', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } },
          { type: 'some_future_block' },
        ] },
      ] }],
      stream: false,
    })
    expect((out.messages as any[]).find((m) => m.role === 'tool').content).toContain('共 1 项媒体内容')
  })

  test('无媒体块的 tool_result 不加占位（逐字节维持现状）', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'plain' }] },
      ] }],
      stream: false,
    })
    expect((out.messages as any[]).find((m) => m.role === 'tool').content).toBe('plain')
  })

  test('is_error + 不可传输媒体块：[error] 前缀与占位并存', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1',
      messages: [{ role: 'user', content: [
        { type: 'tool_result', tool_use_id: 't1', is_error: true, content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } },
        ] },
      ] }],
      stream: false,
    })
    const c = (out.messages as any[]).find((m) => m.role === 'tool').content
    expect(c.startsWith('[error] ')).toBe(true)
    expect(c).toContain('共 1 项媒体内容')
  })

  test('tool_result 含 base64 image（多工具批次与连续 user 消息）：全部 role:tool 先出，末尾合成为一条带归属标记的 role:user 图片消息，且不原地修改入参', () => {
    const req = {
      model: 'm1',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'a.png' } },
            { type: 'tool_use', id: 'call_2', name: 'Bash', input: { command: 'ls' } },
            { type: 'tool_use', id: 'call_3', name: 'Read', input: { file_path: 'b.jpg' } },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_1',
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'IMG1' } }],
            },
            {
              type: 'tool_result',
              tool_use_id: 'call_2',
              content: [{ type: 'text', text: 'file1\nfile2' }],
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_3',
              is_error: true,
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'IMG3' } }],
            },
            { type: 'text', text: 'user follow-up' },
          ],
        },
      ],
      stream: false,
    }
    const beforeSnapshot = JSON.stringify(req)
    const out = anthropicToOpenAiRequest(req) as { messages: any[] }

    // 纯函数校验：不修改输入 messages
    expect(JSON.stringify(req)).toBe(beforeSnapshot)

    // 顺序保证：assistant(tool_calls) → 3 条 role:tool → 合成的 role:user 工具结果图片消息 → user follow-up
    expect(out.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'tool', 'tool', 'user', 'user'])
    expect(out.messages[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '[图片：共 1 张工具返回图片已附在后续用户消息中（tool_call_id: call_1）]',
    })
    expect(out.messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_2',
      content: 'file1\nfile2',
    })
    expect(out.messages[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_3',
      content: '[error] [图片：共 1 张工具返回图片已附在后续用户消息中（tool_call_id: call_3）]',
    })
    expect(out.messages[4]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '[工具结果图片 | tool_call_id: call_1]' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,IMG1' } },
        { type: 'text', text: '[工具结果图片 | tool_call_id: call_3 | error]' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG3' } },
      ],
    })
    expect(out.messages[5]).toEqual({
      role: 'user',
      content: 'user follow-up',
    })
  })

  test('metadata.user_id 直映 OpenAI user 字段', () => {
    const out = anthropicToOpenAiRequest({
      model: 'm1', messages: [{ role: 'user', content: 'x' }], metadata: { user_id: 'u-1' }, stream: false,
    })
    expect(out.user).toBe('u-1')
  })

  test('未处理顶层字段与未知 tool_choice 显式记录，不静默丢', () => {
    const calls = captureDropped(() => {
      anthropicToOpenAiRequest({
        model: 'm1', messages: [{ role: 'user', content: 'x' }],
        output_config: { effort: 'high' }, speed: 'fast', context_management: {},
        tool_choice: { type: 'future_mode' },
        stream: false,
      })
    })
    expect(calls.some((m) => m.includes('request param output_config'))).toBe(true)
    expect(calls.some((m) => m.includes('request param speed'))).toBe(true)
    expect(calls.some((m) => m.includes('request param context_management'))).toBe(true)
    expect(calls.some((m) => m.includes('tool_choice type future_mode'))).toBe(true)
  })
})

describe('cache_control 承载（productionization design §4，能力门控）', () => {
  const REQ = {
    model: 'm1',
    system: [{ type: 'text', text: 'sys A', cache_control: { type: 'ephemeral' } }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'q', cache_control: { type: 'ephemeral' } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'X', input: { a: 1 } }, { type: 'text', text: 'ok', cache_control: { type: 'ephemeral' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'r', cache_control: { type: 'ephemeral' } }] },
    ],
    max_tokens: 8,
  }

  test('默认（carryCacheControl 缺省）→ 全部剥离，字节形状不变（string 折叠）', () => {
    let out: Record<string, unknown> = {}
    const calls = captureDropped(() => {
      out = anthropicToOpenAiRequest(REQ)
    })
    {
      expect(out.messages).toEqual([
        { role: 'system', content: 'sys A' },
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'ok', tool_calls: [{ id: 't1', type: 'function', function: { name: 'X', arguments: '{"a":1}' } }] },
        { role: 'tool', tool_call_id: 't1', content: 'r' },
      ])
      // 剥离必记录（语义缺口红线）
      expect(calls.length).toBeGreaterThan(0)
    }
  })

  test('能力开（carryCacheControl=true）→ 原位保留扩展字段，system/user 转 parts 形态', () => {
    const out = anthropicToOpenAiRequest(REQ, { carryCacheControl: true })
    expect(out.messages).toEqual([
      { role: 'system', content: [{ type: 'text', text: 'sys A', cache_control: { type: 'ephemeral' } }] },
      { role: 'user', content: [{ type: 'text', text: 'q', cache_control: { type: 'ephemeral' } }] },
      { role: 'assistant', content: 'ok', cache_control: { type: 'ephemeral' }, tool_calls: [{ id: 't1', type: 'function', function: { name: 'X', arguments: '{"a":1}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'r', cache_control: { type: 'ephemeral' } },
    ])
  })

  test('能力开但无 cache_control → 与默认逐字节一致（string 折叠不受 carry 影响）', () => {
    const plain = { model: 'm1', system: 'sys', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8 }
    expect(anthropicToOpenAiRequest(plain, { carryCacheControl: true })).toEqual(anthropicToOpenAiRequest(plain))
  })

  test('字节稳定：同输入两次运行全等（缓存友好）', () => {
    const a = JSON.stringify(anthropicToOpenAiRequest(REQ, { carryCacheControl: true }))
    const b = JSON.stringify(anthropicToOpenAiRequest(REQ, { carryCacheControl: true }))
    expect(a).toBe(b)
  })
})

describe('tool schema 方言归一化接线（spec 2026-08-05）', () => {
  const REQ_WITH_TOOLS = (input_schema: unknown, name = 'Bash') => ({
    model: 'm1',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name, description: 'd', input_schema }],
  })

  function parametersOf(req: Record<string, unknown>): unknown {
    return ((anthropicToOpenAiRequest(req).tools as any[])[0] as any).function.parameters
  }

  /** 捕获本 spec 的两个新事件（tunnelLog 出口注入 + 必须 reset 限流，见文件顶部 captureDropped） */
  function captureSchemaEvents(run: () => void): Array<Record<string, unknown>> {
    const events: Array<Record<string, unknown>> = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => {
      if (String(ev.message).startsWith('llm_tunnel_tool_schema')) events.push(ev)
    })
    try {
      run()
    } finally {
      setTunnelLogSinkForTest(null)
      resetTunnelLogThrottleForTest()
    }
    return events
  }

  test('归一化生效：$schema 被删、oneOf 中间层被拍平', () => {
    const raw = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { m: { anyOf: [{ type: 'string' }, { oneOf: [{ type: 'number' }, { type: 'boolean' }] }] } },
    }
    const params = parametersOf(REQ_WITH_TOOLS(raw)) as any
    expect(params.$schema).toBeUndefined()
    expect(params.properties.m.anyOf.map((b: any) => b.type)).toEqual(['string', 'number', 'boolean'])
  })

  test('记忆化：同一 input_schema 引用两次转换返回同一对象（字节稳定的结构保证）', () => {
    const raw = { $schema: 'x', type: 'object', properties: {} }
    const req = REQ_WITH_TOOLS(raw)
    expect(parametersOf(req)).toBe(parametersOf(req))
  })

  test('记忆化：观测事件只落一次，不随请求数放大', () => {
    const raw = { $schema: 'x', type: 'object', properties: {} }
    const req = REQ_WITH_TOOLS(raw)
    const events = captureSchemaEvents(() => {
      anthropicToOpenAiRequest(req)
      anthropicToOpenAiRequest(req)
      anthropicToOpenAiRequest(req)
    })
    expect(events).toHaveLength(1)
  })

  test('等价改写走 info，语义有损走 warn', () => {
    const equivalent = captureSchemaEvents(() => {
      anthropicToOpenAiRequest(REQ_WITH_TOOLS({ $schema: 'x', type: 'object', properties: {} }))
    })
    expect(equivalent[0]?.level).toBe('info')

    const lossy = captureSchemaEvents(() => {
      anthropicToOpenAiRequest(
        REQ_WITH_TOOLS({ type: 'object', properties: { a: { type: 'string', not: { type: 'null' } } } }),
      )
    })
    expect(lossy[0]?.level).toBe('warn')
    expect((lossy[0]?.meta as any).hits['r4.drop-conditional']).toBe(1)
  })

  test('等价改写按规则组合分桶：同组合合并、不同组合各自可见', () => {
    // 真机实测的反例（2026-08-05 loom-cli 探针）：固定 key 时 28 个工具只落 1 行 {r1.meta:1}，
    // SendMessage 的 r4.flatten / ExitPlanMode 的 r5.drop-empty 全被最常见的规则挤没了。
    const onlyMeta = (n: string) => ({ $schema: 'x', type: 'object', properties: {}, __n: n })
    const events = captureSchemaEvents(() => {
      // 三个工具同为纯 r1.meta → 应合成一条
      anthropicToOpenAiRequest(REQ_WITH_TOOLS(onlyMeta('a'), 'A'))
      anthropicToOpenAiRequest(REQ_WITH_TOOLS(onlyMeta('b'), 'B'))
      anthropicToOpenAiRequest(REQ_WITH_TOOLS(onlyMeta('c'), 'C'))
      // 组合不同（多一条 r4.oneof-to-anyof + r4.flatten）→ 必须另起一条，不被上面吞掉
      anthropicToOpenAiRequest(
        REQ_WITH_TOOLS(
          {
            $schema: 'x',
            type: 'object',
            properties: { m: { anyOf: [{ type: 'string' }, { oneOf: [{ type: 'number' }, { type: 'boolean' }] }] } },
          },
          'D',
        ),
      )
    })
    expect(events).toHaveLength(2)
    expect(Object.keys((events[0]?.meta as any).hits)).toEqual(['r1.meta'])
    expect(Object.keys((events[1]?.meta as any).hits).sort()).toEqual([
      'r1.meta',
      'r4.flatten',
      'r4.oneof-to-anyof',
    ])
  })

  test('MCP 工具名只落 hash，不落用户配置的 server 名', () => {
    const events = captureSchemaEvents(() => {
      anthropicToOpenAiRequest(
        REQ_WITH_TOOLS({ type: 'object', properties: { a: { not: {} } } }, 'mcp__acme_internal__query'),
      )
    })
    const tool = String((events[0]?.meta as any).tool)
    expect(tool).toMatch(/^mcp:[0-9a-f]{8}$/)
    expect(tool).not.toContain('acme_internal')
  })

  test('内置工具名落真名', () => {
    const events = captureSchemaEvents(() => {
      anthropicToOpenAiRequest(REQ_WITH_TOOLS({ type: 'object', properties: { a: { not: {} } } }, 'Bash'))
    })
    expect((events[0]?.meta as any).tool).toBe('Bash')
  })

  test('归一化抛错时回落原 schema、不上抛、落 error 事件', () => {
    // 归一化器是纯函数不该抛；用一个取 Object.keys 就抛的 getter 构造异常
    const hostile: Record<string, unknown> = { type: 'object' }
    Object.defineProperty(hostile, 'properties', {
      enumerable: true,
      get() {
        throw new Error('boom')
      },
    })
    const req = REQ_WITH_TOOLS(hostile)
    let params: unknown
    const events = captureSchemaEvents(() => {
      expect(() => {
        params = parametersOf(req)
      }).not.toThrow()
    })
    expect(params).toBe(hostile)
    expect(events.some((e) => e.message === 'llm_tunnel_tool_schema_error')).toBe(true)
  })

  test.each(['', '  ', 'lws1', 'garbage'])('LOOM_TOOL_SCHEMA_DIALECT=%p 仍走归一化（默认必须是安全档）', (value) => {
    const prev = process.env.LOOM_TOOL_SCHEMA_DIALECT
    process.env.LOOM_TOOL_SCHEMA_DIALECT = value
    __resetToolSchemaDialectCacheForTest()
    try {
      const params = parametersOf(REQ_WITH_TOOLS({ $schema: 'x', type: 'object', properties: {} })) as any
      expect(params.$schema).toBeUndefined()
    } finally {
      if (prev === undefined) delete process.env.LOOM_TOOL_SCHEMA_DIALECT
      else process.env.LOOM_TOOL_SCHEMA_DIALECT = prev
      __resetToolSchemaDialectCacheForTest()
    }
  })

  test('LOOM_TOOL_SCHEMA_DIALECT=off 回到旧行为（同引用透传）', () => {
    const prev = process.env.LOOM_TOOL_SCHEMA_DIALECT
    process.env.LOOM_TOOL_SCHEMA_DIALECT = 'off'
    __resetToolSchemaDialectCacheForTest()
    try {
      const raw = { $schema: 'x', type: 'object', properties: {} }
      expect(parametersOf(REQ_WITH_TOOLS(raw))).toBe(raw)
    } finally {
      if (prev === undefined) delete process.env.LOOM_TOOL_SCHEMA_DIALECT
      else process.env.LOOM_TOOL_SCHEMA_DIALECT = prev
      __resetToolSchemaDialectCacheForTest()
    }
  })

  test('无 tools 的请求不受影响', () => {
    const out = anthropicToOpenAiRequest({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] })
    expect('tools' in out).toBe(false)
  })
})
