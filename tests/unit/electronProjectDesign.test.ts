import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PendingInteraction, RunResult } from '../../src/types.js'
import { APP_DESIGN_SKILL, parseAppDesign } from '../../examples/electron/app-design.js'
import { mockAppDesign, mockDrawingResult } from '../../examples/electron/diagram-mock.js'
import { completeDrawingResult, validateDrawingSubmission } from '../../examples/electron/drawing-result.js'
import { readDiagramCatalog } from '../../examples/electron/diagram-availability.js'
import { DrawingRun } from '../../examples/electron/drawing-run.js'
import { assertProjectDesignIsolation, ProjectDesignStore, readLegacyDesignDraft } from '../../examples/electron/project-design.js'

async function withStore(test: (store: ProjectDesignStore, root: string) => void | Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-project-design-')))
  try {
    await test(new ProjectDesignStore(join(root, 'formal')), root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it('requires a structured account submission for local diagrams', () => {
  const result: RunResult = {
    runId: 'direct-catalog', status: 'completed', text: '', data: mockAppDesign, files: [], referenceFiles: [], invokedSkills: [],
  }
  expect(() => completeDrawingResult({ runId: result.runId, result }, { allowedHostActions: new Set() },
    { docker: false })).toThrow('submit_result.data')
})

describe('Electron 项目设计保存', () => {
  it('保留旧版超限缩进图稿，并按实际持久化字节数拒绝过大的正式稿', () => withStore((store, root) => {
    const legacy = join(root, 'app-design.json')
    const data = structuredClone(mockAppDesign)
    for (let i = 0; i < 12000; i++) {
      data.systemDesign.nodes.push({ id: `check-${i}`, position: { x: 0, y: i }, data: { level: 'basic', label: '检查设备状态' } })
    }
    const compact = JSON.stringify(data)
    const pretty = JSON.stringify(parseAppDesign(data), null, 2) + '\n'
    expect(Buffer.byteLength(compact)).toBeLessThan(2 * 1024 * 1024)
    expect(Buffer.byteLength(pretty)).toBeGreaterThan(2 * 1024 * 1024)
    writeFileSync(legacy, pretty)
    expect(readLegacyDesignDraft(legacy)?.design?.systemDesign.nodes).toHaveLength(data.systemDesign.nodes.length)
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const saved = readFileSync(store.path, 'utf8')
    const submission = { ...mockDrawingResult(first, false), design: data }
    expect(() => store.commit(first, submission, [])).toThrow('绘图成果超过 2 MiB')
    expect(readFileSync(store.path, 'utf8')).toBe(saved)
    expect(readFileSync(legacy, 'utf8')).toBe(pretty)
  }))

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

  it('按本轮清单拒绝待定和错误达成结论，缺失目标可按未达成提交', () => withStore((store, root) => {
    writeFileSync(join(root, 'project_cascade.json'), JSON.stringify({
      modules: [{ id: 'uav', name: 'UAV', skills: [] }],
    }))
    const run = new DrawingRun(store, root, readDiagramCatalog(root))
    try {
      run.runId = 'run-catalog'
      const result = mockDrawingResult(run.base, false)
      const task = result.design.workflow.nodes.find(node => node.id === 'dispatch')!
      task.data.skillIds = ['gap.uav.inspection']
      task.data.module = 'other-module'
      result.design.systemDesign.nodes.push({
        id: 'gap.uav.inspection', position: { x: 0, y: 0 },
        data: { label: '采集巡检数据', level: 'basic', module: 'uav', capabilityGap: '清单缺少巡检采集技能' },
      })
      const validate = () => validateDrawingSubmission(store, {
        projectDesign: store, drawingRun: run, allowedHostActions: new Set(),
      }, { runId: 'run-catalog', data: result, filesCount: 0, signal: new AbortController().signal })
      expect(validate()).toMatchObject({ ok: false, error: expect.stringContaining('清单没有模组 other-module') })
      task.data.module = 'uav'
      expect(validate()).toMatchObject({ ok: false, error: expect.stringContaining('应标为 unmet') })
      const { goalId, note } = result.review[0]
      const edgeOnly = { ...result, review: [{ goalId, note, status: 'met', workflowEdgeIds: ['yes'] }] }
      const verifyEdgeOnly = () => validateDrawingSubmission(store, {
        projectDesign: store, drawingRun: run, allowedHostActions: new Set(),
      }, { runId: 'run-catalog', data: edgeOnly, filesCount: 0, signal: new AbortController().signal })
      expect(verifyEdgeOnly()).toMatchObject({ ok: false, error: expect.stringContaining('应标为 unmet') })
      expect(() => run.commit(edgeOnly)).toThrow('应标为 unmet')
      edgeOnly.review[0].workflowEdgeIds = ['receive']
      expect(verifyEdgeOnly()).toEqual({ ok: true })
      edgeOnly.review[0].workflowEdgeIds = ['yes']
      edgeOnly.review[0].status = 'unmet'
      expect(verifyEdgeOnly()).toEqual({ ok: true })
      result.review[0].status = 'pending'
      expect(validate()).toMatchObject({ ok: false, error: expect.stringContaining('met 或 unmet') })
      result.review[0].status = 'unmet'
      result.review[0].note = '清单缺少巡检采集技能'
      expect(validate()).toEqual({ ok: true })
      expect(run.commit(result)).toMatchObject({ revision: '1', review: [{ status: 'unmet' }] })
    } finally {
      run.dispose()
    }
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

  it('不能通过同时替换判断节点和出口 ID 丢弃原适用分支', () => withStore(store => {
    const base = store.read()
    const initial = mockDrawingResult(base, false)
    initial.goals[0] = { ...initial.goals[0], condition: '所有报修', acceptance: '每个出口均须派单后结束' }
    initial.review[0].mustVisit = { nodeId: 'dispatch', afterEdgeIds: ['yes', 'no'] }
    const first = store.commit(base, initial, [])
    const update = mockDrawingResult(first, false)
    const { nodes, edges } = update.design.workflow
    nodes.find(node => node.id === 'complete')!.id = 'complete-v2'
    for (const edge of edges) {
      if (edge.source === 'complete') edge.source = 'complete-v2'
      if (edge.target === 'complete') edge.target = 'complete-v2'
    }
    const branch = edges.find(edge => edge.id === 'no')!
    branch.id = 'no-v2'
    const retry = edges.find(edge => edge.id === 'retry')!
    retry.target = 'end'
    update.review[0].mustVisit = { nodeId: 'dispatch', afterEdgeIds: ['yes'] }
    expect(() => store.verify(first, update, [])).toThrow(/无法确认原适用出口 no/)
    expect(() => store.commit(first, update, [])).toThrow(/无法确认原适用出口 no/)
    expect(store.read()).toEqual(first)

    branch.id = 'no'
    update.review[0].mustVisit.afterEdgeIds!.push('no')
    expect(() => store.commit(first, update, [])).toThrow(/绕过必经任务 dispatch/)
    retry.target = 'collect'
    expect(() => store.verify(first, update, [])).not.toThrow()
    expect(store.commit(first, update, []).revision).toBe('2')
  }))

  it.each([true, false])('按已生效的取消回执拒绝后续提交和此前已校验的成果（有目标提议 %s）', withProposal => withStore(async (store, root) => {
    const base = store.read()
    const first = store.commit(base, mockDrawingResult(base, false), [])
    const run = new DrawingRun(store, root)
    try {
      run.runId = 'run-cancel-drawing'
      const context = { projectDesign: store, drawingRun: run, allowedHostActions: new Set<string>() }
      const result: RunResult = {
        runId: run.runId, status: 'completed', text: '已取消本次变更。',
        data: mockDrawingResult(first, true), files: [], referenceFiles: [],
        invokedSkills: [{ name: APP_DESIGN_SKILL, skillDir: root, skillFile: join(root, 'SKILL.md'), trigger: 'explicit' }],
      }
      const validate = () => validateDrawingSubmission(store, context, {
        runId: result.runId, data: result.data, filesCount: 0, signal: new AbortController().signal,
      })
      const ask = (interactionId: string) => {
        const goal = first.goals[0]
        const question = '继续修改派单流程吗？'
        const options = [
          { label: '保留原目标', changes: [] },
          ...(withProposal ? [{ label: '先人工确认', changes: [{ goalId: goal.id, after: { ...goal, acceptance: '确认后派单' } }] }] : []),
          { label: '取消本次变更', changes: [] },
        ]
        if (withProposal) writeFileSync(run.proposalPath, JSON.stringify({ baseRevision: first.revision, question, options }))
        const interaction: Extract<PendingInteraction, { kind: 'question' }> = {
          interactionId, runId: result.runId, kind: 'question',
          questions: [{ id: 'q', question, options: options.map(({ label }) => ({ label })) }],
        }
        run.captureQuestion(interaction)
      }
      const answer = (interactionId: string, choice: string, resolution: 'responded' | 'cancelled') => {
        return run.respond({ kind: 'question', interactionId, answers: { q: choice } }, async () => {
          expect(validate()).toEqual({ ok: true })
          run.resolve(interactionId, resolution)
        })
      }

      ask('keep')
      await answer('keep', '保留原目标', 'responded')
      ask('expired')
      await answer('expired', '取消本次变更', 'cancelled')
      expect(validate()).toEqual({ ok: true })
      ask('cancel')
      await answer('cancel', '取消本次变更', 'responded')
      expect(validate()).toMatchObject({ ok: false, error: expect.stringContaining('用户已取消本轮改图') })
      expect(() => completeDrawingResult({ runId: result.runId, result }, context, { docker: false }))
        .toThrow(/用户已取消本轮改图/)
      expect(store.read()).toEqual(first)
    } finally {
      run.dispose()
    }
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
    store.migrate([join(root, 'versions')])
    expect(store.read()).toMatchObject({ goals, review })
    expect(store.read().goals[0]).not.toHaveProperty('mustVisit')
    expect(JSON.parse(readFileSync(store.path, 'utf8'))).toMatchObject({
      kind: 'app-design', schemaVersion: 2, project: { revision: '1' },
    })
    expect(existsSync(join(root, 'versions', '1.json'))).toBe(true)
  }))

  it('迁移失败时禁止从空基线保存，迁移成功后接续旧版本', () => withStore((store, root) => {
    const empty = store.read()
    const submission = mockDrawingResult(empty, false)
    const legacyDirectory = join(root, 'versions')
    const legacyFile = join(legacyDirectory, '7.json')
    mkdirSync(legacyDirectory)
    writeFileSync(legacyFile, '{')

    expect(() => store.migrate([legacyDirectory])).toThrow()
    expect(() => store.read()).toThrow(/旧账户设计无法迁移/)
    expect(() => store.verify(empty, submission, [])).toThrow(/旧账户设计无法迁移/)
    expect(() => store.commit(empty, submission, [])).toThrow(/旧账户设计无法迁移/)
    expect(existsSync(store.path)).toBe(false)
    expect(readFileSync(legacyFile, 'utf8')).toBe('{')

    const { design, goals, review } = submission
    const recovered = JSON.stringify({ revision: '7', design, goals, review, confirmations: [] })
    writeFileSync(legacyFile, recovered)
    store.migrate([legacyDirectory])

    const base = store.read()
    expect(base).toMatchObject({ revision: '7', design, goals, review })
    expect(store.commit(base, mockDrawingResult(base, false), []).revision).toBe('8')
    expect(readFileSync(legacyFile, 'utf8')).toBe(recovered)
  }))

  it('copies an existing single-file design into protected storage and leaves its source intact', () => withStore((store, root) => {
    const previous = new ProjectDesignStore(join(root, 'previous'))
    const base = previous.read()
    const version = previous.commit(base, mockDrawingResult(base, false), [])
    const original = readFileSync(previous.path, 'utf8')
    store.migrate([join(root, 'missing-versions')], previous.path)
    expect(store.read()).toEqual(version)
    store.commit(version, mockDrawingResult(version, false), [])
    expect(readFileSync(previous.path, 'utf8')).toBe(original)
  }))

  it('以工作区旧图为起点，拒绝另一会话重复提交同一版本', () => withStore((store, root) => {
    const legacyPath = join(root, 'app-design.json')
    writeFileSync(legacyPath, JSON.stringify(mockAppDesign))
    const another = new ProjectDesignStore(join(root, 'formal'), readLegacyDesignDraft(legacyPath))
    const base = another.read()
    const result = mockDrawingResult(base, false)
    result.design.title = '正式设计'
    expect(store.read().revision).toBeNull()
    expect(another.readSaved()).toBeUndefined()
    expect(another.commit(base, result, []).revision).toBe('1')
    expect(() => another.commit(base, result, [])).toThrow(/已更新/)
    expect(() => store.commit(base, result, [])).toThrow(/已更新/)
    expect(store.read().design?.title).toBe('正式设计')
    expect(JSON.parse(readFileSync(legacyPath, 'utf8')).title).toBe(mockAppDesign.title)
  }))

  it('拒绝工具授权范围与正式目录相交', () => withStore((_store, root) => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    expect(() => assertProjectDesignIsolation(join(root, 'versions'), [root])).toThrow(/重合/)
    expect(() => assertProjectDesignIsolation(join(root, 'versions'), [workspace])).not.toThrow()
    const file = join(root, 'not-a-directory')
    writeFileSync(file, '')
    expect(() => assertProjectDesignIsolation(join(root, 'versions'), [file])).toThrow(/路径必须指向目录/)
  }))
})
