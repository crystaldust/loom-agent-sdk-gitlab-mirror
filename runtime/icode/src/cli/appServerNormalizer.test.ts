import { describe, it, expect } from 'bun:test'
import { AppServerNormalizer } from './appServerNormalizer.js'

describe('AppServerNormalizer', () => {
  it('assistant 文本帧 → assistant_text typed 事件', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hi' }] } })
    expect(out).toContainEqual({ type: 'assistant_text', text: 'hi', messageId: 'm1' })
  })

  it('tool_use 帧 → tool_use typed 事件', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({
      type: 'assistant',
      message: { id: 'm2', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    })
    expect(out.find((e) => e.type === 'tool_use')).toMatchObject({ toolUseId: 't1', name: 'Bash', input: { command: 'ls' } })
  })

  it('result 帧 → result typed 事件', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({ type: 'result', subtype: 'success', duration_ms: 5, is_error: false })
    expect(out).toContainEqual(expect.objectContaining({ type: 'result', subtype: 'success', isError: false }))
  })

  it('user tool_result 帧 → tool_result typed 事件', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] },
    })
    expect(out).toContainEqual({ type: 'tool_result', toolUseId: 't1', result: 'ok', isError: false })
  })

  it('流式 text_delta → partial_assistant_text：首 delta 立即 emit，阈值内小尾巴合帧不发、由终态收口', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm9' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
    const p1 = n.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
    })
    const p2 = n.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
    })
    const done = n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    // 首帧立即发（首 token 延迟不变；单 delta fixture 产物不变）
    expect(p1).toContainEqual({ type: 'partial_assistant_text', messageId: 'm9', blockIndex: 0, delta: 'Hel', accumulated: 'Hel' })
    // 第二个 2 字符 delta 低于合帧阈值 → 缓冲不发（review F9：每 token 全量 accumulated 是 O(n²) 热路径）
    expect(p2.find((e) => e.type === 'partial_assistant_text')).toBeUndefined()
    // 缓冲尾巴无丢失：终态 assistant_text 收口全文
    expect(done).toContainEqual({ type: 'assistant_text', text: 'Hello', messageId: 'm9' })
  })

  it('合帧阈值：pending 累积到 max(16, 总长/64) 才再次 emit，delta 为合并段、accumulated 为全量', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm12' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
    const feed = (text: string) =>
      n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
    const p1 = feed('01234')      // 首帧：立即 emit（lastEmitted=5）
    const p2 = feed('56789ab')    // pending 7 < 16：缓冲
    const p3 = feed('cdefghij')   // pending 15 < 16：缓冲
    const p4 = feed('k')          // pending 16 ≥ 16：emit 合并段
    expect(p1).toContainEqual(expect.objectContaining({ type: 'partial_assistant_text', delta: '01234', accumulated: '01234' }))
    expect(p2.find((e) => e.type === 'partial_assistant_text')).toBeUndefined()
    expect(p3.find((e) => e.type === 'partial_assistant_text')).toBeUndefined()
    expect(p4).toContainEqual(
      expect.objectContaining({ type: 'partial_assistant_text', delta: '56789abcdefghijk', accumulated: '01234' + '56789abcdefghijk' }),
    )
  })

  it('合帧对 thinking_delta 同样生效（同一套阈值），首帧立即 emit', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm13' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } })
    const feed = (thinking: string) =>
      n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } } })
    const p1 = feed('mm')
    const p2 = feed('nn') // pending 2 < 16：缓冲
    expect(p1).toContainEqual(expect.objectContaining({ type: 'partial_assistant_thinking', delta: 'mm', accumulated: 'mm' }))
    expect(p2.find((e) => e.type === 'partial_assistant_thinking')).toBeUndefined()
    // 终态 thinking 收口全文（completed 走 per-block textBuffer）
    const done = n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    expect(done).toContainEqual(expect.objectContaining({ type: 'assistant_thinking', text: 'mmnn', messageId: 'm13' }))
  })

  it('流式处理过的 messageId → assistant 终态跳过文本（skipText），但保留 tool_use', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm10' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
    n.process({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    })
    // assistant 终态：文本已被流式 emit 过 → skipText 跳过 assistant_text；tool_use 仍保留
    const out = n.process({
      type: 'assistant',
      message: { id: 'm10', content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 'tx', name: 'Read', input: {} }] },
    })
    expect(out.find((e) => e.type === 'assistant_text')).toBeUndefined()
    expect(out.find((e) => e.type === 'tool_use')).toMatchObject({ toolUseId: 'tx', name: 'Read' })
  })

  it('同 messageId 按块分次 yield（thinking→text，daemon 无流式 partial）：text 不得被消息级去重吞掉', () => {
    // 复现 2026-07-21 dev host 实测：内核 claude.ts 在每个 content_block_stop yield 单块 assistant
    // 消息（同一 API message.id），daemon 生产路径无 stream_event。消息级 skipText 会把第二条
    // [text] 整条吞掉——UI 只见思考过程无正文。去重必须是「messageId+块类型」粒度。
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out1 = n.process({ type: 'assistant', message: { id: 'mB8', content: [{ type: 'thinking', thinking: 'ponder', signature: '' }] } })
    expect(out1).toContainEqual(expect.objectContaining({ type: 'assistant_thinking', text: 'ponder', messageId: 'mB8' }))
    const out2 = n.process({ type: 'assistant', message: { id: 'mB8', content: [{ type: 'text', text: 'answer' }] } })
    expect(out2).toContainEqual({ type: 'assistant_text', text: 'answer', messageId: 'mB8' })
  })

  it('流式只走过 thinking 的 messageId：终态 [text] 照常 emit，[thinking] 跳过（块类型粒度）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm11' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } })
    n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } } })
    const outThink = n.process({ type: 'assistant', message: { id: 'm11', content: [{ type: 'thinking', thinking: 'hm', signature: '' }] } })
    expect(outThink.find((e) => e.type === 'assistant_thinking')).toBeUndefined()
    const outText = n.process({ type: 'assistant', message: { id: 'm11', content: [{ type: 'text', text: 'ans' }] } })
    expect(outText).toContainEqual({ type: 'assistant_text', text: 'ans', messageId: 'm11' })
  })

  it('带 parent_tool_use_id 的 stream_event（subagent 内层流）：不得合成主 timeline partial（fail-safe 门）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const sub = (event: Record<string, unknown>) =>
      n.process({ type: 'stream_event', parent_tool_use_id: 'tsub1', event })
    const out = [
      ...sub({ type: 'message_start', message: { id: 'msub' } }),
      ...sub({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
      ...sub({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'inner' } }),
    ]
    expect(out.find((e) => e.type === 'partial_assistant_text')).toBeUndefined()
    expect(out.find((e) => e.type === 'assistant_text')).toBeUndefined()
  })

  it('token_usage 帧 → 嵌套 data typed 事件（对齐 SDK {type,data} 形态，opaque 透传）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({ type: 'token_usage', sessionId: 's1', current: 1200, threshold: 80000, warning: 'approaching', model: 'foo' })
    expect(out).toContainEqual({
      type: 'token_usage',
      data: {
        sessionId: 's1',
        current: 1200,
        threshold: 80000,
        warning: 'approaching',
        model: 'foo',
      },
    })
  })

  it('api_usage 帧 → typed 事件（真实 API token 计数，snake→camel，保留 0）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({
      type: 'api_usage',
      usage: {
        input_tokens: 43,
        output_tokens: 15,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 7,
      },
      model: 'glm-5.2',
    })
    expect(out).toContainEqual({
      type: 'api_usage',
      usage: {
        inputTokens: 43,
        outputTokens: 15,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 7,
      },
      model: 'glm-5.2',
    })
  })

  it('未识别帧 → 不 emit（空数组），绝不 throw', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    expect(n.process({ type: 'totally_unknown_frame', whatever: 1 })).toEqual([])
    expect(n.process({})).toEqual([]) // 无 type
    expect(n.process({ type: 'mcp_status_update', servers: [] })).toEqual([]) // v1 无 mcp_status 成员
  })

  it('subactivity tick：Bash tool_use enter → tickMs 后 emit subactivity；tool_result → exit 终帧', async () => {
    const events: Array<{ type: string; source?: string; sourceId?: string }> = []
    const n = new AppServerNormalizer({ tickMs: 20, emitSubactivity: (ev) => events.push(ev) })
    n.process({ type: 'assistant', message: { id: 'm11', content: [{ type: 'tool_use', id: 'bt1', name: 'Bash', input: { command: 'sleep 1' } }] } })
    // 等一个 tick 周期 → 应触发至少一帧 subactivity（bash source）
    await new Promise((r) => setTimeout(r, 35))
    expect(events.some((e) => e.type === 'subactivity' && e.source === 'bash' && e.sourceId === 'bt1')).toBe(true)
    const before = events.length
    // tool_result → exitSource 主动 emit 终帧
    n.process({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'bt1', content: 'done' }] } })
    expect(events.length).toBeGreaterThan(before)
    n.dispose()
  })

  it('tickMs=0：tool_use enter 不起 timer（无 tick subactivity），exit 仍发终帧', async () => {
    const events: Array<{ type: string }> = []
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: (ev) => events.push(ev) })
    n.process({ type: 'assistant', message: { id: 'm12', content: [{ type: 'tool_use', id: 'bt2', name: 'Bash', input: {} }] } })
    await new Promise((r) => setTimeout(r, 30))
    expect(events.length).toBe(0) // 无 timer → 无 tick emit
    n.process({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'bt2', content: 'x' }] } })
    expect(events.length).toBe(1) // exit 终帧
    n.dispose()
  })

  it('subagent 子消息（parent_tool_use_id）→ 100ms trailing flush 后 emit subagent_update', async () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const immediate = n.process({
      type: 'assistant',
      parent_tool_use_id: 'root1',
      message: { id: 'sub1', content: [{ type: 'text', text: 'child says hi' }] },
    })
    // trailing flush 100ms：当帧不立即产 subagent_update
    expect(immediate.find((e) => e.type === 'subagent_update')).toBeUndefined()
    await new Promise((r) => setTimeout(r, 130))
    // flush 后下一个 process 调用会带出 buffered subagent_update
    const next = n.process({ type: 'result', subtype: 'success', duration_ms: 1, is_error: false })
    const sub = next.find((e) => e.type === 'subagent_update')
    expect(sub).toMatchObject({ rootToolUseId: 'root1' })
    n.dispose()
  })

  it('error 帧到达时也 flush pending subagent_update（与所有兄弟分支对齐，不丢更新）', async () => {
    // 回归：error 分支曾是唯一漏 ...flushPending() 的发出分支。若 error 是 turn 终止帧，buffered 的
    // subagent 时间线更新会永久丢失（宿主 subagent 折叠卡片缺最后几条）。
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const immediate = n.process({
      type: 'assistant',
      parent_tool_use_id: 'root1',
      message: { id: 'sub1', content: [{ type: 'text', text: 'child says hi' }] },
    })
    expect(immediate.find((e) => e.type === 'subagent_update')).toBeUndefined()
    await new Promise((r) => setTimeout(r, 130)) // 等 trailing flush 把 subagent_update 推入 subagentBuffer
    const out = n.process({ type: 'error', message: 'boom' })
    expect(out.find((e) => e.type === 'error'), 'error 事件应在').toBeDefined()
    const sub = out.find((e) => e.type === 'subagent_update')
    expect(sub, 'error 帧必须带出 buffered subagent_update，否则丢失').toMatchObject({ rootToolUseId: 'root1' })
    n.dispose()
  })

  // Codex #1：error/result 终止帧若紧跟子 agent 帧到达（debounce 100ms 未到期），pending 仍在 SubagentFolder
  // 里，仅靠 flushPending() 带不出来 → turn 结束后永久丢失或串到下一轮。终止帧必须**强制** flush SubagentFolder
  // 的 pending（不依赖 trailing timer 到期），故以下两测**不等待 130ms**，直接验终止帧同步带出更新。
  it('error 终止帧紧跟子 agent 帧到达（无 130ms 等待）→ 强制 flush 仍带出 subagent_update', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const immediate = n.process({
      type: 'assistant',
      parent_tool_use_id: 'root1',
      message: { id: 'sub1', content: [{ type: 'text', text: 'child says hi' }] },
    })
    expect(immediate.find((e) => e.type === 'subagent_update')).toBeUndefined()
    // 不等待 trailing flush：error 在 debounce 窗口内到达，pending 仍在 SubagentFolder。
    const out = n.process({ type: 'error', message: 'boom' })
    const sub = out.find((e) => e.type === 'subagent_update')
    expect(sub, 'error 终止帧必须强制 flush 仍在 debounce 内的 subagent pending').toMatchObject({ rootToolUseId: 'root1' })
    n.dispose()
  })

  it('result 终止帧紧跟子 agent 帧到达（无 130ms 等待）→ 强制 flush 仍带出 subagent_update', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const immediate = n.process({
      type: 'assistant',
      parent_tool_use_id: 'root1',
      message: { id: 'sub1', content: [{ type: 'text', text: 'child says hi' }] },
    })
    expect(immediate.find((e) => e.type === 'subagent_update')).toBeUndefined()
    const out = n.process({ type: 'result', subtype: 'success', duration_ms: 1, is_error: false })
    const sub = out.find((e) => e.type === 'subagent_update')
    expect(sub, 'result 终止帧必须强制 flush 仍在 debounce 内的 subagent pending').toMatchObject({ rootToolUseId: 'root1' })
    n.dispose()
  })
})

describe('AppServerNormalizer ade_capabilities（spec 2026-08-04 §5）', () => {
  it('system/ade_capabilities → typed 事件，multimodal 原样透传', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({ type: 'system', subtype: 'ade_capabilities', multimodal: 'supported' })
    expect(out).toContainEqual({ type: 'ade_capabilities', multimodal: 'supported' })
  })

  it('未知取值宽松透传（forward-compat，宿主等值判定天然不命中）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({ type: 'system', subtype: 'ade_capabilities', multimodal: 'future_value' })
    expect(out).toContainEqual({ type: 'ade_capabilities', multimodal: 'future_value' })
  })

  it('multimodal 缺失/非字符串 → unknown（legacy 语义，不猜支持也不猜不支持）', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    expect(n.process({ type: 'system', subtype: 'ade_capabilities' })).toContainEqual({
      type: 'ade_capabilities',
      multimodal: 'unknown',
    })
    expect(n.process({ type: 'system', subtype: 'ade_capabilities', multimodal: 1 })).toContainEqual({
      type: 'ade_capabilities',
      multimodal: 'unknown',
    })
  })
})

describe('AppServerNormalizer perBlockTextIds', () => {
  it('assigns distinct block-level messageIds across blocks and repeated upstream message.id calls within one turn', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, perBlockTextIds: true })
    n.resetForNewTurn('run-123')

    const evs: Array<Record<string, unknown>> = []
    const pushAll = (items: unknown[]) => evs.push(...(items as Array<Record<string, unknown>>))

    // Call 1 with two text blocks sharing upstream msg_same
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_same' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Block one' } } }))
    // assistant arrives BEFORE content_block_stop (real claude.ts order)
    pushAll(n.process({ type: 'assistant', message: { id: 'msg_same', content: [{ type: 'text', text: 'Block one' }] } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))

    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Block two' } } }))
    pushAll(n.process({ type: 'assistant', message: { id: 'msg_same', content: [{ type: 'text', text: 'Block two' }] } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } }))

    // Call 2 in the SAME turn reuses upstream id msg_same again (and emits assistant AFTER content_block_stop)
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_same' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Second call' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
    pushAll(n.process({ type: 'assistant', message: { id: 'msg_same', content: [{ type: 'text', text: 'Second call' }] } }))

    const partials = evs.filter((e) => e.type === 'partial_assistant_text')
    const finals = evs.filter((e) => e.type === 'assistant_text')

    expect(partials).toEqual([
      { type: 'partial_assistant_text', messageId: 'run-123:a:1', blockIndex: 0, delta: 'Block one', accumulated: 'Block one' },
      { type: 'partial_assistant_text', messageId: 'run-123:a:2', blockIndex: 1, delta: 'Block two', accumulated: 'Block two' },
      { type: 'partial_assistant_text', messageId: 'run-123:a:3', blockIndex: 0, delta: 'Second call', accumulated: 'Second call' },
    ])
    expect(finals).toEqual([
      { type: 'assistant_text', messageId: 'run-123:a:1', text: 'Block one' },
      { type: 'assistant_text', messageId: 'run-123:a:2', text: 'Block two' },
      { type: 'assistant_text', messageId: 'run-123:a:3', text: 'Second call' },
    ])
    n.dispose()
  })

  it('deduplicates streamed assistant text even when upstream message.id is empty without dropping unrelated empty-id terminal text', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, perBlockTextIds: true })
    n.resetForNewTurn('run-empty-id')

    const evs: Array<Record<string, unknown>> = []
    const pushAll = (items: unknown[]) => evs.push(...(items as Array<Record<string, unknown>>))

    // Case 1: empty upstream message.id with assistant arriving before content_block_stop
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First empty id' } } }))
    pushAll(n.process({ type: 'assistant', message: { id: '', content: [{ type: 'text', text: 'First empty id' }] } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_stop' } }))

    // Case 2: empty upstream message.id with assistant arriving after content_block_stop
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_start', message: { id: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Second empty id' } } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
    pushAll(n.process({ type: 'stream_event', event: { type: 'message_stop' } }))
    pushAll(n.process({ type: 'assistant', message: { id: '', content: [{ type: 'text', text: 'Second empty id' }] } }))

    // Case 3: subsequent non-streamed assistant message with id: '' must STILL be emitted
    pushAll(n.process({ type: 'assistant', message: { id: '', content: [{ type: 'text', text: 'Unstreamed fallback' }] } }))

    const finals = evs.filter((e) => e.type === 'assistant_text')
    expect(finals).toEqual([
      { type: 'assistant_text', messageId: 'run-empty-id:a:1', text: 'First empty id' },
      { type: 'assistant_text', messageId: 'run-empty-id:a:2', text: 'Second empty id' },
      { type: 'assistant_text', messageId: 'run-empty-id:a:3', text: 'Unstreamed fallback' },
    ])
    n.dispose()
  })
})
