import { describe, expect, it } from 'bun:test'
import { createAdeTurnCollector, snapshotAdeTurnCollector, type AdeTurnResult } from '../adeTurnCollector.js'

const update = (sessionId: string, value: Record<string, unknown>) => ({ sessionId, update: value })

async function expectPending(promise: Promise<unknown>): Promise<void> {
  const state = await Promise.race([
    promise.then(() => 'settled', () => 'settled'),
    new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 0)),
  ])
  expect(state).toBe('pending')
}

describe('createAdeTurnCollector', () => {
  it('保留服务端真实工具名、结构化输入和失败正文', async () => {
    const activities: unknown[] = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000, onActivity: activity => activities.push(activity) })
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call', toolCallId: 'tool-1', kind: 'other', title: 'Run command',
      _meta: { toolName: 'GitExecution', futureField: 'ignored' }, rawInput: { command: 'git status' }, status: 'pending',
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'failed', title: 'Run command',
      content: [{ type: 'content', content: { type: 'text', text: 'fatal: not a git repository' } }],
    }))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    await collector.waitForTerminal()
    expect(activities).toEqual([
      { kind: 'tool_use', id: 'tool-1', name: 'GitExecution', input: { command: 'git status' } },
      { kind: 'tool_result', id: 'tool-1', content: 'fatal: not a git repository', isError: true },
    ])
  })

  it('工具名兼容 namespace，并优先采用服务端顶层 meta 名称', () => {
    const activities: unknown[] = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000, onActivity: activity => activities.push(activity) })
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call', toolCallId: 'tool-1', kind: 'other',
      _meta: { 'aicoda.tech': { toolName: 'FileRead' } },
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call', toolCallId: 'tool-2', kind: 'other',
      _meta: { toolName: 'GitExecution', 'aicoda.tech': { toolName: 'old-name' } },
    }))
    expect(activities).toEqual([
      { kind: 'tool_use', id: 'tool-1', name: 'FileRead', input: {} },
      { kind: 'tool_use', id: 'tool-2', name: 'GitExecution', input: {} },
    ])
  })

  it('百万字符在保留态和活动产生前按 UTF-8 截断，终态仍保留正文预算', async () => {
    const activities: Array<{ kind: string; text?: string; sourceTruncated?: boolean; originalBytes?: number }> = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000, onActivity: activity => activities.push(activity) })
    const text = '中😀'.repeat(200_000)
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message', messageId: 'large', content: { type: 'text', text } }))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    const result = await collector.waitForTerminal()
    expect(result.truncated).toBe(true)
    expect(result.content.startsWith(text.slice(0, 100))).toBe(true)
    expect(activities).toHaveLength(1)
    expect(Buffer.byteLength(activities[0]?.text ?? '', 'utf8')).toBeLessThanOrEqual(50 * 1024)
    expect(activities[0]).toMatchObject({ kind: 'text', sourceTruncated: true, originalBytes: Buffer.byteLength(text, 'utf8') })
    expect(activities[0]?.text?.includes('\uFFFD')).toBe(false)
    expect(snapshotAdeTurnCollector(collector).retainedBytes).toBeLessThanOrEqual(256 * 1024)
  })

  it('海量 message 与 tool ID 不会使保留集合无界增长', () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000 })
    for (let i = 0; i < 2_000; i++) {
      collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message', messageId: `m-${i}`, content: { type: 'text', text: 'x'.repeat(8_000) } }))
      collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_thought', messageId: `t-${i}`, content: { type: 'text', text: 'x'.repeat(8_000) } }))
      collector.handleSessionUpdate(update('s1', { sessionUpdate: 'tool_call', toolCallId: `tool-${i}`, status: 'completed' }))
    }
    const snapshot = snapshotAdeTurnCollector(collector)
    expect(snapshot.retainedBytes).toBeLessThanOrEqual(256 * 1024)
    expect(snapshot.trackedStreams).toBeLessThanOrEqual(128)
    expect(snapshot.trackedTools).toBeLessThanOrEqual(128)
    expect(snapshot.truncated).toBe(true)
  })

  it('思考和早期正文耗尽空间后仍保留最新答案，并说明来源省略', async () => {
    const activities: Array<{ kind: string; text?: string }> = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000, onActivity: activity => activities.push(activity) })
    for (let i = 0; i < 150; i++) collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_thought', messageId: `thought-${i}`, content: { type: 'text', text: 'reasoning'.repeat(10_000) },
    }))
    for (let i = 0; i < 150; i++) collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message', messageId: `message-${i}`, content: { type: 'text', text: 'early progress '.repeat(5_000) },
    }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message', messageId: 'final', content: { type: 'text', text: 'FINAL_ANSWER_196' } }))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    const result = await collector.waitForTerminal()
    expect(result.content).toContain('FINAL_ANSWER_196')
    expect(result.truncated).toBe(true)
    expect(activities.some(activity => activity.text?.includes('来源记录'))).toBe(true)
    const snapshot = snapshotAdeTurnCollector(collector)
    expect(snapshot.retainedBytes).toBeLessThanOrEqual(256 * 1024)
    expect(snapshot.trackedStreams).toBeLessThanOrEqual(128)
  })

  it('工具 ID 限额省略在取消时也可见，不把真实执行结果改写为失败', async () => {
    const activities: Array<{ kind: string; text?: string }> = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000, onActivity: activity => activities.push(activity) })
    for (let i = 0; i < 150; i++) collector.handleSessionUpdate(update('s1', { sessionUpdate: 'tool_call', toolCallId: `tool-${i}` }))
    collector.cancel(new Error('cancelled'))
    await expect(collector.waitForTerminal()).rejects.toThrow('cancelled')
    expect(activities.at(-1)?.text).toBe('[已省略 22 项子会话来源记录]')
    expect(snapshotAdeTurnCollector(collector).truncated).toBe(true)
  })

  it('大工具输入和正文仅传递有界预览，并保留来源大小', () => {
    const activities: Array<Record<string, unknown>> = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000, onActivity: activity => activities.push(activity) })
    const input = { body: '中'.repeat(80_000) }
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'tool_call', toolCallId: 'large-tool', rawInput: input }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'tool_call_update', toolCallId: 'large-tool', status: 'completed', rawOutput: '😀'.repeat(80_000) }))
    expect(activities).toHaveLength(2)
    expect(activities[0]).toMatchObject({ sourceTruncated: true, originalBytes: Buffer.byteLength(JSON.stringify(input), 'utf8') })
    expect(typeof activities[0]?.input).toBe('string')
    expect(activities[0]?.inputPreview).toBe(activities[0]?.input)
    expect(Buffer.byteLength(String(activities[0]?.inputPreview), 'utf8')).toBeLessThanOrEqual(50 * 1024)
    // 与 SDK entry 一致，截断后的 input 和 inputPreview 指向同一有界预览。
    expect(Buffer.byteLength(JSON.stringify(activities[0]), 'utf8')).toBeLessThan(101 * 1024)
    expect(activities[1]).toMatchObject({ kind: 'tool_result', isError: false, sourceTruncated: true, originalBytes: 320_000 })
    expect(Buffer.byteLength(String(activities[1]?.content), 'utf8')).toBeLessThanOrEqual(50 * 1024)
  })

  it('UTF-8 chunk 和累计全文替换不会重复累加来源或截断半个字符', async () => {
    const activities: Array<{ kind: string; text?: string; originalBytes?: number }> = []
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 16_000, onActivity: activity => activities.push(activity) })
    const whole = '中😀'.repeat(30_000)
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: whole.slice(0, 30_000) } }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message', messageId: 'm', content: { type: 'text', text: whole } }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: '尾部' } }))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    const result = await collector.waitForTerminal()
    expect(activities).toHaveLength(1)
    expect(activities[0]?.originalBytes).toBe(Buffer.byteLength(whole + '尾部', 'utf8'))
    expect(activities[0]?.text?.includes('\uFFFD')).toBe(false)
    expect(result.content.includes('\uFFFD')).toBe(false)
    expect(snapshotAdeTurnCollector(collector).retainedBytes).toBeLessThanOrEqual(50 * 1024)
  })

  it('正文字符额度落在 surrogate pair 中间时保留完整字符', async () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 2 })
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'agent_message', content: { type: 'text', text: '中😀' } }))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    expect((await collector.waitForTerminal()).content).toBe('中\n[ade_subsession result truncated by client budget]')
  })

  it('agent_message 按 messageId 整条替换已有 chunk，后续 chunk 继续追加', async () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000 })

    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'partial' },
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message',
      messageId: 'm1',
      content: [{ type: 'text', text: 'whole' }],
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: ' answer' },
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'state_update',
      state: 'idle',
      stopReason: 'end_turn',
    }))

    expect(await collector.waitForTerminal()).toEqual<AdeTurnResult>({
      content: 'whole answer',
      stopReason: 'end_turn',
      truncated: false,
    })
  })

  it('tool_call 与 tool_call_update 产生一次 tool_use 和一次终态 tool_result', async () => {
    const activities: unknown[] = []
    const collector = createAdeTurnCollector({
      sessionId: 's1',
      budgetChars: 1_000,
      onActivity: (activity) => activities.push(activity),
    })

    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc1',
      kind: 'search',
      title: '搜索',
      rawInput: { q: 'loom' },
      status: 'pending',
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc1',
      title: '找到结果',
      status: 'completed',
    }))
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc1',
      title: '重复终态',
      status: 'completed',
    }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'state_update', state: 'idle' }))

    await collector.waitForTerminal()
    expect(activities).toEqual([
      { kind: 'tool_use', id: 'tc1', name: 'search', input: { q: 'loom' } },
      { kind: 'tool_result', id: 'tc1', content: '找到结果', isError: false },
    ])
  })

  it('prompt response 带 stopReason 时终结 turn，空 ACK 不终结', async () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000 })
    const terminal = collector.waitForTerminal()

    collector.handlePromptResult({})
    await expectPending(terminal)
    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'answer' },
    }))
    collector.handlePromptResult({ stopReason: 'max_tokens' })

    expect(await terminal).toEqual({ content: 'answer', stopReason: 'max_tokens', truncated: false })
  })

  it('外来 sessionId 的正文和 idle 均不进入 collector，也不触发进度回调', async () => {
    let progressFrames = 0
    const collector = createAdeTurnCollector({
      sessionId: 's1',
      budgetChars: 1_000,
      onProgressFrame: () => progressFrames++,
    })
    const terminal = collector.waitForTerminal()

    collector.handleSessionUpdate(update('other', {
      sessionUpdate: 'agent_message',
      messageId: 'm1',
      content: [{ type: 'text', text: 'INTRUDER' }],
    }))
    collector.handleSessionUpdate(update('other', { sessionUpdate: 'state_update', state: 'idle' }))
    await expectPending(terminal)
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'state_update', state: 'idle' }))

    expect(await terminal).toEqual({ content: '', stopReason: undefined, truncated: false })
    expect(progressFrames).toBe(1)
  })

  it('字符预算截断正文并标记 truncated', async () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 5 })

    collector.handleSessionUpdate(update('s1', {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: '123456789' },
    }))
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'state_update', state: 'idle' }))

    const result = await collector.waitForTerminal()
    expect(result.content).toBe('12345\n[ade_subsession result truncated by client budget]')
    expect(result.truncated).toBe(true)
  })

  it('cancel 只以第一次错误终结一次，后续终态不会覆盖', async () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000 })
    const first = new Error('first cancellation')
    const terminal = collector.waitForTerminal()

    collector.cancel(first)
    collector.cancel(new Error('second cancellation'))
    collector.handlePromptResult({ stopReason: 'end_turn' })
    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'state_update', state: 'idle' }))

    await expect(terminal).rejects.toBe(first)
    await expect(collector.waitForTerminal()).rejects.toBe(first)
  })

  it('snapshot 同步反映 resolved 终态，供连接层在 close 前仲裁', () => {
    const collector = createAdeTurnCollector({ sessionId: 's1', budgetChars: 1_000 })
    expect(snapshotAdeTurnCollector(collector).settlement).toBe('pending')

    collector.handleSessionUpdate(update('s1', { sessionUpdate: 'state_update', state: 'idle' }))

    expect(snapshotAdeTurnCollector(collector).settlement).toBe('resolved')
  })
  it('首次 resolved 后迟到内容、活动和终态不再修改 result 或 snapshot', async () => {
    const activities: unknown[] = []
    const collector = createAdeTurnCollector({
      sessionId: 's1',
      budgetChars: 1_000,
      onActivity: (activity) => activities.push(activity),
    })
    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'agent_message',
        messageId: 'm1',
        content: [{ type: 'text', text: 'final' }],
      }),
    )
    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'state_update',
        state: 'idle',
        stopReason: 'end_turn',
      }),
    )
    const result = await collector.waitForTerminal()
    const terminalSnapshot = snapshotAdeTurnCollector(collector)
    const terminalActivities = [...activities]

    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'agent_message',
        messageId: 'm1',
        content: [{ type: 'text', text: 'MUTATED' }],
      }),
    )
    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'tool_call',
        toolCallId: 'late-tool',
        kind: 'write',
        status: 'completed',
      }),
    )
    collector.handlePromptResult({ stopReason: 'late-terminal' })

    expect(result).toEqual({
      content: 'final',
      stopReason: 'end_turn',
      truncated: false,
    })
    expect(snapshotAdeTurnCollector(collector)).toEqual(terminalSnapshot)
    expect(activities).toEqual(terminalActivities)
  })

  it('首次 rejected 后迟到帧不再修改 partial snapshot', async () => {
    const collector = createAdeTurnCollector({
      sessionId: 's1',
      budgetChars: 1_000,
    })
    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: 'partial' },
      }),
    )
    const terminal = collector.waitForTerminal()
    collector.cancel(new Error('disconnected'))
    await expect(terminal).rejects.toThrow('disconnected')
    const rejectedSnapshot = snapshotAdeTurnCollector(collector)

    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: '-late' },
      }),
    )
    collector.handleSessionUpdate(
      update('s1', {
        sessionUpdate: 'state_update',
        state: 'idle',
        stopReason: 'late-idle',
      }),
    )

    expect(snapshotAdeTurnCollector(collector)).toEqual(rejectedSnapshot)
  })
})
