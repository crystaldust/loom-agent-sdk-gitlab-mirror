import { describe, expect, it } from 'bun:test'
import { SubagentFolder } from '../../../../packages/icode-sdk/src/subagentFolder.js'
import { AppServerNormalizer, type ServerEvent } from './appServerNormalizer.js'

type Frame = { type: string; parent_tool_use_id: string; message: { content: Array<Record<string, unknown>> } }
type Update = { rootToolUseId: string; entries: Array<{ timestamp: number }>; omittedCount?: number }

function fixture(frames: Frame[]) {
  const normalizer = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
  const sdk = new SubagentFolder()
  const actual: ServerEvent[] = []
  const expected: Update[] = []
  sdk.onUpdate(update => expected.push(update))
  for (const frame of frames) {
    actual.push(...normalizer.process(frame))
    sdk.ingestMessage(frame)
  }
  actual.push(...normalizer.process({ type: 'result', subtype: 'success', duration_ms: 1, is_error: false }))
  sdk.flushAll()
  normalizer.dispose()
  sdk.clear()
  return { actual: actual.filter(event => event.type === 'subagent_update'), expected }
}

function withoutTime(updates: Update[]) {
  return updates.map(update => ({
    rootToolUseId: update.rootToolUseId,
    entries: update.entries.map(({ timestamp: _timestamp, ...entry }) => entry),
    ...(update.omittedCount ? { omittedCount: update.omittedCount } : {}),
  }))
}

describe('内核与 SDK 的子活动预算契约', () => {
  it('同一百万字符输入在两条路径均按 UTF-8 截断并保留来源元数据', () => {
    const large = '中😀'.repeat(200_000)
    const { actual, expected } = fixture([
      { type: 'assistant', parent_tool_use_id: 'root', message: { content: [
        { type: 'text', text: large },
        { type: 'thinking', thinking: large },
        { type: 'tool_use', id: 'tool', name: 'Read', input: { body: large } },
      ] } },
      { type: 'user', parent_tool_use_id: 'root', message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: large, is_error: true }] } },
    ])
    expect(withoutTime(actual)).toEqual(withoutTime(expected))
    expect(actual[0]?.entries).toHaveLength(4)
    for (const entry of actual[0]?.entries ?? []) {
      expect(entry.sourceTruncated).toBe(true)
      expect(entry.originalBytes).toBeGreaterThan(50 * 1024)
    }
  })

  it('高速事件批次同样有界，并保留准确的省略增量', () => {
    const frames: Frame[] = []
    for (let i = 0; i < 600; i++) frames.push({ type: 'assistant', parent_tool_use_id: 'root', message: { content: [{ type: 'text', text: `${i}:` + 'x'.repeat(2_000) }] } })
    const { actual, expected } = fixture(frames)
    expect(withoutTime(actual)).toEqual(withoutTime(expected))
    expect(actual[0]?.entries.length).toBeLessThanOrEqual(256)
    expect(actual[0]?.omittedCount).toBe(600 - (actual[0]?.entries.length ?? 0))
  })

  it('并发根共享总预算，超过根数上限时两条路径刷新相同根', () => {
    const frames: Frame[] = []
    for (let i = 0; i < 180; i++) frames.push({ type: 'assistant', parent_tool_use_id: `root-${i}`, message: { content: [{ type: 'text', text: '中'.repeat(20_000) }] } })
    const { actual, expected } = fixture(frames)
    expect(withoutTime(actual)).toEqual(withoutTime(expected))
    expect(actual.reduce((count, update) => count + (update.omittedCount ?? 0), 0)).toBeGreaterThan(0)
  })
})
