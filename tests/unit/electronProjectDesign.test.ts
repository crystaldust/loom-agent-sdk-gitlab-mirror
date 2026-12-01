import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mockAppDesign, mockDrawingResult } from '../../examples/electron/diagram-mock.js'
import { DrawingRun } from '../../examples/electron/drawing-run.js'
import { assertProjectDesignIsolation, ProjectDesignStore } from '../../examples/electron/project-design.js'

function withStore(test: (store: ProjectDesignStore, root: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-project-design-')))
  try {
    test(new ProjectDesignStore(join(root, 'versions'), join(root, 'app-design.json')), root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('Electron 项目设计保存', () => {
  it('拒绝漏走必经任务，修正后允许提交，校验本身不保存', () => withStore(store => {
    const base = store.read()
    const result = mockDrawingResult(base, false)
    const invalid = structuredClone(result)
    invalid.design.workflow.edges.find(edge => edge.id === 'yes')!.target = 'end'
    invalid.design.workflow.edges.find(edge => edge.id === 'retry')!.target = 'dispatch'
    expect(() => store.verify(base, invalid, [])).toThrow(/绕过必经任务 dispatch/)
    expect(() => store.verify(base, result, [])).not.toThrow()
    expect(store.read()).toEqual(base)
    expect(store.commit(base, result, []).revision).toBe('1')
  }))

  it('反馈不可达节点的 ID，便于 Agent 同轮重接流程', () => withStore(store => {
    const base = store.read()
    const result = mockDrawingResult(base, false)
    result.design.workflow.nodes.push({ id: 'orphan-note', position: { x: 360, y: 120 }, data: { kind: 'task', label: '补充记录' } })
    expect(() => store.verify(base, result, [])).toThrow(/从开始节点不可达：orphan-note。无法通往结束节点：orphan-note/)
    expect(store.read().revision).toBeNull()
  }))

  it('拒绝不存在的复核证据，由 Agent 提交设备能力复核结论', () => withStore(store => {
    const base = store.read()
    const result = mockDrawingResult(base, false)
    result.design.systemDesign.nodes.find(node => node.id === 'dispatch')!.data.capabilityGap = '能力待核实'
    expect(() => store.verify(base, result, [])).not.toThrow()
    const invalid = structuredClone(result)
    invalid.review[0].workflowNodeIds = ['missing']
    expect(() => store.verify(base, invalid, [])).toThrow(/workflowNodeIds.*missing/)
    result.review[0].status = 'pending'
    result.review[0].note = '目录中的派工能力依赖受阻'
    expect(() => store.verify(base, result, [])).not.toThrow()
    expect(store.read()).toEqual(base)
  }))

  it('允许一次交付双图并清理本轮文件', () => withStore((store, root) => {
    const run = new DrawingRun(store, root)
    try {
      expect(JSON.parse(readFileSync(run.currentDesignPath, 'utf8'))).toEqual(store.read())
      const result = mockDrawingResult(run.base, false)
      expect(run.commit(result)).toMatchObject({ revision: '1', goals: result.goals, review: result.review })
    } finally {
      run.dispose()
    }
    expect(existsSync(run.currentDesignPath)).toBe(false)
    expect(store.read().revision).toBe('1')
  }))

  it('按 Agent 复核保存状态，普通改图可以更新证据和必经边', () => withStore(store => {
    const base = store.read()
    const first = store.commit(base, mockDrawingResult(base, false), [])
    const update = mockDrawingResult(first, true)
    update.review[0].status = 'pending'
    update.review[0].note = '待核实派单接口的可用性'
    expect(store.commit(first, update, [])).toMatchObject({
      revision: '2', goals: first.goals,
      review: [{ status: 'pending', mustVisit: { nodeId: 'dispatch', afterEdgeIds: ['ready-for-dispatch'] } }],
    })
  }))

  it('沿用已有目标，只有用户实际选中的调整可以改变目标', () => withStore(store => {
    const base = store.read()
    const first = store.commit(base, mockDrawingResult(base, false), [])
    const update = mockDrawingResult(first, false)
    const goal = { ...update.goals[0], acceptance: '人工确认后才派单' }
    update.goals = [goal]
    expect(() => store.commit(first, update, [])).toThrow(/与本轮用户确认不一致/)
    expect(() => store.commit(first, update, [{
      interactionId: 'question', option: '先电话核实', changes: [{ goalId: goal.id, after: { ...goal, acceptance: '电话核实后派单' } }],
    }])).toThrow(/与本轮用户确认不一致/)
    expect(store.commit(first, update, [{
      interactionId: 'question', option: '人工确认', changes: [{ goalId: goal.id, after: goal }],
    }])).toMatchObject({ revision: '2', goals: [goal] })
  }))

  it('拒绝无效成果格式及缺失或重复的复核', () => withStore(store => {
    const base = store.read()
    const result = mockDrawingResult(base, false)
    expect(() => store.commit(base, { ...result, kind: 'app-design' }, [])).toThrow(/kind/)
    expect(() => store.commit(base, { ...result, review: [] }, [])).toThrow(/一条复核记录/)
    expect(() => store.commit(base, { ...result, review: [...result.review, ...result.review] }, [])).toThrow(/一条复核记录/)
    expect(store.read()).toEqual(base)
  }))

  it('读取旧版本时迁移目标中的必经规则', () => withStore((store, root) => {
    const base = store.read()
    const { design, goals, review } = mockDrawingResult(base, false)
    const { mustVisit, ...legacyReview } = review[0]
    mkdirSync(join(root, 'versions'))
    writeFileSync(join(root, 'versions', '1.json'), JSON.stringify({
      revision: '1', design, goals: [{ ...goals[0], mustVisit }], review: [legacyReview], confirmations: [],
    }))
    expect(store.read()).toMatchObject({ goals, review })
    expect(store.read().goals[0]).not.toHaveProperty('mustVisit')
  }))

  it('以工作区旧图为起点，拒绝另一会话重复提交同一版本', () => withStore((store, root) => {
    const legacyPath = join(root, 'app-design.json')
    writeFileSync(legacyPath, JSON.stringify(mockAppDesign))
    const another = new ProjectDesignStore(join(root, 'versions'), legacyPath)
    const base = another.read()
    const result = mockDrawingResult(base, false)
    result.design.title = '正式设计'
    expect(store.commit(base, result, []).revision).toBe('1')
    expect(() => another.commit(base, result, [])).toThrow(/已更新/)
    expect(store.read().design?.title).toBe('正式设计')
    expect(JSON.parse(readFileSync(legacyPath, 'utf8')).title).toBe(mockAppDesign.title)
  }))

  it('拒绝工具授权范围与正式目录相交', () => withStore((_store, root) => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    expect(() => assertProjectDesignIsolation(join(root, 'versions'), [root])).toThrow(/重合/)
    expect(() => assertProjectDesignIsolation(join(root, 'versions'), [workspace])).not.toThrow()
  }))
})
