import { describe, expect, it } from 'bun:test'
import { createAdeTurnCollector, type SubsessionActivity } from '../adeTurnCollector.js'
import { SubsessionActivityBudget } from '../subsessionActivityBudget.js'

describe('SubsessionActivityBudget', () => {
  it('200 条额度为已展示工具保留终态，并给省略说明留位', () => {
    const budget = new SubsessionActivityBudget()
    const output: SubsessionActivity[] = []
    for (let i = 0; i < 300; i++) {
      output.push(...budget.push({ kind: 'tool_use', id: `tool-${i}`, name: 'Read', input: { i } }))
    }
    for (let i = 0; i < 300; i++) {
      output.push(...budget.push({ kind: 'tool_result', id: `tool-${i}`, content: `result-${i}`, isError: i === 0 }))
    }
    output.push(...budget.finish())
    const uses = output.filter(activity => activity.kind === 'tool_use')
    const results = output.filter(activity => activity.kind === 'tool_result')
    expect(uses.length).toBeGreaterThan(0)
    expect(results.map(activity => activity.id)).toEqual(uses.map(activity => activity.id))
    expect(results[0]).toMatchObject({ isError: true, content: 'result-0' })
    expect(output.length).toBeLessThanOrEqual(200)
    expect(budget.droppedCount).toBe(600 - uses.length * 2)
    expect(output.at(-1)).toMatchObject({ kind: 'text', text: `[已省略 ${budget.droppedCount} 条子会话活动]` })
  })

  it('接近上限不开放新工具，最后正文节选仍可到达', () => {
    const budget = new SubsessionActivityBudget()
    const output: SubsessionActivity[] = []
    for (let i = 0; i < 199; i++) output.push(...budget.push({ kind: 'text', text: `progress-${i}` }))
    output.push(...budget.push({ kind: 'tool_use', id: 'late', name: 'Write', input: {} }))
    output.push(...budget.push({ kind: 'tool_result', id: 'late', content: 'done', isError: false }))
    output.push(...budget.push({ kind: 'text', text: 'final answer' }))
    output.push(...budget.finish())
    expect(output.some(activity => activity.kind === 'tool_use')).toBe(false)
    expect(output.at(-1)).toMatchObject({ kind: 'text', text: 'final answer' })
    expect(output.length).toBeLessThanOrEqual(200)
    expect(budget.droppedCount).toBe(3)
  })

  it('百万字符、JSON 转义和已打开工具的结果共享字节预算', () => {
    const budget = new SubsessionActivityBudget({ maxBytes: 64 * 1024 })
    const output: SubsessionActivity[] = []
    output.push(...budget.push({ kind: 'tool_use', id: 'tool', name: 'Write', input: { body: '\u0000'.repeat(200_000) } }))
    for (let i = 0; i < 20; i++) output.push(...budget.push({ kind: 'text', text: '中😀'.repeat(100_000) }))
    output.push(...budget.push({ kind: 'tool_result', id: 'tool', content: '😀'.repeat(100_000), isError: true }))
    output.push(...budget.finish())
    expect(output.some(activity => activity.kind === 'tool_use' && activity.id === 'tool')).toBe(true)
    expect(output.some(activity => activity.kind === 'tool_result' && activity.id === 'tool' && activity.isError)).toBe(true)
    expect(budget.emittedBytes).toBeLessThanOrEqual(64 * 1024)
    expect(output.reduce((sum, activity) => sum + Buffer.byteLength(JSON.stringify(activity), 'utf8'), 0)).toBe(budget.emittedBytes)
    expect(JSON.stringify(output).includes('\uFFFD')).toBe(false)
  })

  it('缺失结果的补帧说明未知状态，finish 和迟到帧幂等', () => {
    const budget = new SubsessionActivityBudget()
    budget.push({ kind: 'tool_use', id: 'pending', name: 'Write', input: {} })
    const terminal = budget.finish()
    expect(terminal).toEqual([{ kind: 'tool_result', id: 'pending', content: '未观察到工具结果，实际执行状态未知。请核对原调用，勿自动重复执行。', isError: true }])
    expect(budget.finish()).toEqual([])
    expect(budget.push({ kind: 'tool_result', id: 'pending', content: 'late', isError: false })).toEqual([])
    expect(budget.droppedCount).toBe(0)
    expect(budget.emittedCount).toBe(2)
  })

  it('重复工具帧不重新开放工具或重复展示结果', () => {
    const budget = new SubsessionActivityBudget()
    expect(budget.push({ kind: 'tool_use', id: 'tool', name: 'Read', input: {} })).toHaveLength(1)
    expect(budget.push({ kind: 'tool_use', id: 'tool', name: 'Read', input: {} })).toEqual([])
    expect(budget.push({ kind: 'tool_result', id: 'tool', content: 'ok', isError: false })).toHaveLength(1)
    expect(budget.push({ kind: 'tool_result', id: 'tool', content: 'ok', isError: false })).toEqual([])
    expect(budget.finish()).toEqual([])
    expect(budget.droppedCount).toBe(0)
  })

  it('来源省略提示不覆盖额度已满时暂存的真实最终正文', () => {
    const budget = new SubsessionActivityBudget({ maxActivities: 4 })
    budget.push({ kind: 'text', text: 'first' })
    budget.push({ kind: 'text', text: 'second' })
    budget.push({ kind: 'text', text: 'FINAL_ANSWER_196' })
    budget.push({ kind: 'text', text: '[source omitted]', isOmissionNotice: true })
    expect(budget.finish().at(-1)).toMatchObject({ kind: 'text', text: 'FINAL_ANSWER_196' })
  })

  it('collector 来源被截断且展示字节预算已满时，最终正文仍穿过两层预算', async () => {
    const budget = new SubsessionActivityBudget({ maxBytes: 32 * 1024 })
    const output: SubsessionActivity[] = []
    const collector = createAdeTurnCollector({ sessionId: 's', budgetChars: 16_000, onActivity: activity => output.push(...budget.push(activity)) })
    for (let i = 0; i < 160; i++) collector.handleSessionUpdate({ sessionId: 's', update: {
      sessionUpdate: 'agent_thought', messageId: `thought-${i}`, content: { type: 'text', text: '中'.repeat(30_000) },
    } })
    collector.handleSessionUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message', messageId: 'final', content: { type: 'text', text: 'FINAL_ANSWER_196' } } })
    collector.handlePromptResult({ stopReason: 'end_turn' })
    output.push(...budget.finish())
    expect((await collector.waitForTerminal()).content).toBe('FINAL_ANSWER_196')
    expect(output.at(-1)).toMatchObject({ kind: 'text', text: 'FINAL_ANSWER_196' })
    expect(budget.emittedBytes).toBeLessThanOrEqual(32 * 1024)
  })
})
