import { describe, it, expect } from 'bun:test'
import { normalizeMessage } from '../../../utils/queryHelpers.js'
import { activityToMessage } from '../AdeSubsessionTool.js'
import { AppServerNormalizer } from '../../../cli/appServerNormalizer.js'
import { createAdeTurnCollector } from '../../../services/acp/adeTurnCollector.js'

/**
 * 接缝测试（spec §5.6）：activityToMessage 构造的 agent_progress 经内核既有
 * queryHelpers.normalizeMessage 序列化后，必须产出带 parent_tool_use_id 的
 * assistant/user 帧——这是进 SubagentFolder 折叠（→ subagent_update → webview
 * 嵌套面板）的唯一前提。此形状漂移只能在这里抓，工具单测覆盖不到。
 */
function bridge(activity: Parameters<typeof activityToMessage>[0], rootToolUseId = 'root-1') {
  const progressMessage = {
    type: 'progress',
    data: { type: 'agent_progress', message: activityToMessage(activity) },
    parentToolUseID: rootToolUseId,
    toolUseID: 'subsession_1',
    uuid: 'u-1',
    timestamp: new Date().toISOString(),
  }
  return [...normalizeMessage(progressMessage as never)]
}

describe('agent_progress 接缝：activity → normalizeMessage → 带 parent_tool_use_id 的帧', () => {
  it('内部省略提示标志不进入 SDK 内容块', () => {
    const frames = bridge({ kind: 'text', text: '[来源省略]', isOmissionNotice: true })
    expect(JSON.stringify(frames)).not.toContain('isOmissionNotice')
    expect(JSON.stringify(frames)).toContain('[来源省略]')
  })
  it('真实 ACP 工具帧的名称、输入和 fatal 正文穿过 collector 到 typed 子活动', async () => {
    const normalizer = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const collector = createAdeTurnCollector({ sessionId: 'child', budgetChars: 16_000, onActivity: activity => {
      for (const frame of bridge(activity)) normalizer.process(frame as never)
    } })
    collector.handleSessionUpdate({ sessionId: 'child', update: {
      sessionUpdate: 'tool_call', toolCallId: 'tool', kind: 'other', title: 'Run command',
      _meta: { toolName: 'GitExecution' }, rawInput: { command: 'git status' },
    } })
    collector.handleSessionUpdate({ sessionId: 'child', update: {
      sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'failed', title: 'Run command',
      content: [{ type: 'content', content: { type: 'text', text: 'fatal: permission denied' } }],
    } })
    collector.handlePromptResult({ stopReason: 'end_turn' })
    await collector.waitForTerminal()
    const output = normalizer.process({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1 })
    expect(output.find(event => event.type === 'subagent_update')).toMatchObject({ entries: [
      { kind: 'tool_use', name: 'GitExecution', input: { command: 'git status' } },
      { kind: 'tool_result', content: 'fatal: permission denied', isError: true },
    ] })
    normalizer.dispose()
  })
  it('来源截断元数据随 progress 到达 typed 子活动，不重新夹带原始大输入', () => {
    const normalizer = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const activities: Parameters<typeof activityToMessage>[0][] = [
      { kind: 'text', text: 'preview', sourceTruncated: true, originalBytes: 1_000_000 },
      { kind: 'tool_use', id: 'tool', name: 'GitExecution', input: '{"preview":', inputPreview: '{"preview":', sourceTruncated: true, originalBytes: 2_000_000 },
      { kind: 'tool_result', id: 'tool', content: 'fatal: denied', isError: true, sourceTruncated: true, originalBytes: 3_000_000 },
    ]
    for (const activity of activities) for (const frame of bridge(activity)) normalizer.process(frame as never)
    const output = normalizer.process({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1 })
    const update = output.find(event => event.type === 'subagent_update')
    expect(update).toMatchObject({ rootToolUseId: 'root-1', entries: [
      { kind: 'text', text: 'preview', sourceTruncated: true, originalBytes: 1_000_000 },
      { kind: 'tool_use', name: 'GitExecution', input: '{"preview":', inputPreview: '{"preview":', sourceTruncated: true, originalBytes: 2_000_000 },
      { kind: 'tool_result', content: 'fatal: denied', isError: true, sourceTruncated: true, originalBytes: 3_000_000 },
    ] })
    normalizer.dispose()
  })
  it('thinking → assistant 帧（thinking block + parent id）', () => {
    const frames = bridge({ kind: 'thinking', text: '想一想' }) as any[]
    expect(frames.length).toBe(1)
    expect(frames[0].type).toBe('assistant')
    expect(frames[0].parent_tool_use_id).toBe('root-1')
    expect(frames[0].message.content[0]).toMatchObject({ type: 'thinking', thinking: '想一想' })
  })
  it('tool_use → assistant 帧；tool_result → user 帧（SubagentFolder 认的两种形状）', () => {
    const use = bridge({ kind: 'tool_use', id: 'tc1', name: 'search', input: { q: 1 } }) as any[]
    expect(use[0].type).toBe('assistant')
    expect(use[0].parent_tool_use_id).toBe('root-1')
    expect(use[0].message.content[0]).toMatchObject({ type: 'tool_use', id: 'tc1', name: 'search' })

    const result = bridge({ kind: 'tool_result', id: 'tc1', content: 'ok', isError: false }) as any[]
    expect(result[0].type).toBe('user')
    expect(result[0].parent_tool_use_id).toBe('root-1')
    expect(result[0].message.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tc1' })
  })
  it('text → assistant 帧（text block）', () => {
    const frames = bridge({ kind: 'text', text: '[plan] 查A / 查B' }) as any[]
    expect(frames[0].type).toBe('assistant')
    expect(frames[0].message.content[0]).toMatchObject({ type: 'text', text: '[plan] 查A / 查B' })
  })
})
