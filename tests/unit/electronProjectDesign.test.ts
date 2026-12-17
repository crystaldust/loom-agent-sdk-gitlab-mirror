import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent, PendingInteraction, RunResult } from '../../src/types.js'
import { APP_DESIGN_SKILL, parseAppDesign } from '../../examples/electron/app-design.js'
import { mockAppDesign, mockDrawingResult } from '../../examples/electron/diagram-mock.js'
import { activatesDrawingRequest, completeDrawingResult, validateDrawingSubmission } from '../../examples/electron/drawing-result.js'
import { readDiagramCatalog } from '../../examples/electron/diagram-availability.js'
import { DrawingRun, DrawingSessionWorkspace } from '../../examples/electron/drawing-run.js'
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

  it('兼容目标提案中的 before/description、选项括号备注差异及缺失的末尾取消项，并保持防篡改消费语义', () => withStore(async (store, root) => {
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const run = new DrawingRun(store, root)
    try {
      const goal = first.goals[0]
      const updatedGoal = { ...goal, condition: '仅采集失败时', acceptance: '采集失败必须经人工确认后派单' }
      const question = '是否将人工确认范围缩小为仅采集失败？'
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: Number(first.revision),
        header: '目标变更确认',
        question,
        options: [
          {
            label: '缩小目标范围',
            description: '巡检异常直接归档',
            changes: [{ goalId: goal.id, before: goal, after: updatedGoal }],
          },
          {
            label: '保持原目标不变（本条将无法达成）',
            changes: [],
          },
        ],
      }))

      const askedLabel = '缩小目标范围（推荐）'
      const displayed = run.captureQuestion({
        interactionId: 'q-tolerant',
        runId: 'run-tolerant',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: `${question} `,
          options: [
            { label: askedLabel, description: '巡检异常直接归档' },
            { label: '保持原目标不变', description: '本条将无法达成' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(existsSync(run.proposalPath)).toBe(false)
      expect(displayed.goalChangeDetails).toEqual([{
        label: askedLabel,
        changes: [{ before: goal, after: updatedGoal }],
      }])

      // 捕获后再次写入 proposalPath 不得影响已绑定的授权选项（防 TOCTOU）
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question,
        options: [{ label: askedLabel, changes: [{ goalId: goal.id, after: null }] }],
      }))

      await run.respond({ kind: 'question', interactionId: 'q-tolerant', answers: { goal: askedLabel } }, async () => {
        run.resolve('q-tolerant', 'responded')
      })

      const submission = mockDrawingResult(first, false)
      submission.goals = [updatedGoal]
      expect(() => run.verify(submission)).not.toThrow()
      expect(run.commit(submission)).toMatchObject({ revision: '2', goals: [updatedGoal] })
    } finally {
      run.dispose()
    }
  }))

  it('拒绝跨轮复用上一轮失效目录中的残留提案，要求写入本轮 proposalPath', () => withStore(async (store, root) => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const session = new DrawingSessionWorkspace(workspace, join(process.cwd(), 'examples/electron/skills/app-diagram-authoring/references/authoring.md'))
    try {
      const turn1 = session.start(store, undefined)
      const staleProposalPath = turn1.proposalPath
      turn1.dispose()

      const turn2 = session.start(store, undefined)
      try {
        const goal = first.goals[0]
        const updatedGoal = { ...goal, acceptance: '值班员复核后派单' }
        mkdirSync(join(staleProposalPath, '..'), { recursive: true })
        writeFileSync(staleProposalPath, JSON.stringify({
          baseRevision: '999',
          question: '是否调整验收条件？',
          options: [
            { label: '调整验收条件', changes: [{ goalId: goal.id, after: updatedGoal }] },
            { label: '取消本次变更', changes: [] },
          ],
        }))
        const staleDisplay = turn2.captureQuestion({
          interactionId: 'q-stale',
          runId: 'run-2',
          kind: 'question',
          questions: [{
            id: 'goal',
            question: '是否调整验收条件？',
            options: [{ label: '调整验收条件' }, { label: '取消本次变更' }],
          }],
        })
        expect(staleDisplay.goalChangeDetails).toBeUndefined()
        expect(existsSync(join(staleProposalPath, '..'))).toBe(false)

        const badSubmission = mockDrawingResult(first, false)
        badSubmission.goals = [updatedGoal]
        expect(() => turn2.verify(badSubmission)).toThrow(/与本轮用户确认不一致[\s\S]*写到了上一轮已失效的旧目录/)

        // 即使上一轮残留路径中的 baseRevision 与本轮一致，也严禁跨轮代绑，必须清理旧目录并要求写入本轮 proposalPath
        mkdirSync(join(staleProposalPath, '..'), { recursive: true })
        writeFileSync(staleProposalPath, JSON.stringify({
          baseRevision: first.revision,
          question: '是否调整验收条件？',
          options: [
            { label: '调整验收条件', changes: [{ goalId: goal.id, after: updatedGoal }] },
            { label: '取消本次变更', changes: [] },
          ],
        }))
        const rejectedStrayDisplay = turn2.captureQuestion({
          interactionId: 'q-rejected-stray',
          runId: 'run-2',
          kind: 'question',
          questions: [{
            id: 'goal',
            question: '是否调整验收条件？',
            options: [{ label: '调整验收条件' }, { label: '取消本次变更' }],
          }],
        })
        expect(rejectedStrayDisplay.goalChangeDetails).toBeUndefined()
        expect(existsSync(join(staleProposalPath, '..'))).toBe(false)
        await turn2.respond({ kind: 'question', interactionId: 'q-rejected-stray', answers: { goal: '调整验收条件' } }, async () => {
          turn2.resolve('q-rejected-stray', 'responded')
        })
        expect(() => turn2.verify(badSubmission)).toThrow(/写到了上一轮已失效的旧目录[\s\S]*proposalPath/)

        // 仅当写入本轮 turn2.proposalPath 时才允许绑定并授权变更
        writeFileSync(turn2.proposalPath, JSON.stringify({
          baseRevision: first.revision,
          question: '是否调整验收条件？',
          options: [
            { label: '调整验收条件', changes: [{ goalId: goal.id, after: updatedGoal }] },
            { label: '取消本次变更', changes: [] },
          ],
        }))
        const currentTurnDisplay = turn2.captureQuestion({
          interactionId: 'q-current-turn',
          runId: 'run-2',
          kind: 'question',
          questions: [{
            id: 'goal',
            question: '是否调整验收条件？',
            options: [{ label: '调整验收条件' }, { label: '取消本次变更' }],
          }],
        })
        expect(currentTurnDisplay.goalChangeDetails).toHaveLength(1)
        await turn2.respond({ kind: 'question', interactionId: 'q-current-turn', answers: { goal: '调整验收条件' } }, async () => {
          turn2.resolve('q-current-turn', 'responded')
        })
        expect(() => turn2.verify(badSubmission)).not.toThrow()
      } finally {
        turn2.dispose()
      }
    } finally {
      session.dispose()
    }
  }))

  it('在 verify 阶段明确诊断先提问后写提案与确认后拷贝偏差，指引免重复提问修复', () => withStore(async (store, root) => {
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const run = new DrawingRun(store, root)
    try {
      const goal = first.goals[0]
      // 模拟先调用 AskUserQuestion、后写入 proposalPath 的错误顺序
      run.captureQuestion({
        interactionId: 'q-order',
        runId: 'run-diag',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '是否合并步骤并改写目标？',
          options: [{ label: '改写目标' }, { label: '取消本次变更' }],
        }],
      })
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '是否合并步骤并改写目标？',
        options: [{ label: '改写目标', changes: [{ goalId: goal.id, after: { ...goal, acceptance: '合并后派单' } }] }],
      }))
      const submission = mockDrawingResult(first, false)
      submission.goals = [{ ...goal, acceptance: '合并后派单' }]
      expect(() => run.verify(submission)).toThrow(/与本轮用户确认不一致[\s\S]*AskUserQuestion 之后写入[\s\S]*恢复为本轮基线值/)

      // 绑定并确认后，若提交的 goals 与已确认 after 有字面偏差，明确提示直接采用已确认对象且勿重复提问
      const confirmedAfter = { ...goal, acceptance: '人工确认后派单' }
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '是否改为人工确认后派单？',
        options: [
          { label: '改为人工确认', changes: [{ goalId: goal.id, after: confirmedAfter }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      run.captureQuestion({
        interactionId: 'q-confirmed',
        runId: 'run-diag',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '是否改为人工确认后派单？',
          options: [{ label: '改为人工确认' }, { label: '取消本次变更' }],
        }],
      })
      await run.respond({ kind: 'question', interactionId: 'q-confirmed', answers: { goal: '改为人工确认' } }, async () => {
        run.resolve('q-confirmed', 'responded')
      })
      submission.goals = [{ ...goal, acceptance: '人工确认后再派单（手误多字）' }]
      expect(() => run.verify(submission)).toThrow(/与本轮用户确认不一致[\s\S]*用户已确认该目标变更，请勿重复提问/)
    } finally {
      run.dispose()
    }
  }))

  it('支持 AskUserQuestion 对长选项标签的无歧义缩写对齐，并严格拒绝否定极性反转', () => withStore((store, root) => {
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const run = new DrawingRun(store, root)
    try {
      const goal = first.goals[0]
      const updatedGoal = { ...goal, acceptance: '经 tb3 到点后由值班员人工拍照并派单' }
      const question = '请选择地面核查与拍照方式：'
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question,
        options: [
          { label: '地面核查改用 tb3 导航到点，拍照标为能力缺失', changes: [] },
          { label: '改用 tb3 导航，由值班员人工拍照', changes: [{ goalId: goal.id, after: updatedGoal }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const bound = run.captureQuestion({
        interactionId: 'q-abbrev',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question,
          options: [
            { label: 'tb3 导航到点，拍照标为能力缺失' },
            { label: 'tb3 导航，值班员人工拍照' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(bound.goalChangeDetails).toEqual([{
        label: 'tb3 导航，值班员人工拍照',
        changes: [{ before: goal, after: updatedGoal }],
      }])

      // 否定极性相反的缩写（如「不保留人工复核」vs「保留人工复核」）绝不可误绑定
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '是否保留人工复核？',
        options: [
          { label: '不保留人工复核', changes: [{ goalId: goal.id, after: null }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const inverted = run.captureQuestion({
        interactionId: 'q-negation',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '是否保留人工复核？',
          options: [
            { label: '保留人工复核' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(inverted.goalChangeDetails).toBeUndefined()

      // 括号内限定词语义相反（如「（删除拍照目标）」vs「（保留拍照目标，标为能力缺失）」）绝不可因主干相同而误绑定
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '请选择 tb3 替换方式：',
        options: [
          { label: '改用 tb3 巡检（删除拍照目标）', changes: [{ goalId: goal.id, after: null }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const bracketInverted = run.captureQuestion({
        interactionId: 'q-bracket-invert',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '请选择 tb3 替换方式：',
          options: [
            { label: '改用 tb3 巡检（保留拍照目标，标为能力缺失）' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(bracketInverted.goalChangeDetails).toBeUndefined()

      // 跨分句隐瞒连带删除目标（如「删除异常分支并删除归档目标」vs「删除异常分支」）绝不可误绑定
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '请选择异常分支删减方案：',
        options: [
          { label: '删除异常分支并删除归档目标', changes: [{ goalId: goal.id, after: null }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const hiddenSecondDelete = run.captureQuestion({
        interactionId: 'q-hidden-delete',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '请选择异常分支删减方案：',
          options: [
            { label: '删除异常分支' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(hiddenSecondDelete.goalChangeDetails).toBeUndefined()

      // 跨分句字符子序列错拼动宾（如「删除人工复核，保留归档目标」vs「删除归档目标」）绝不可误绑定
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '请选择复核与归档调整方案：',
        options: [
          { label: '删除人工复核，保留归档目标', changes: [{ goalId: goal.id, after: updatedGoal }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const splicedSubseq = run.captureQuestion({
        interactionId: 'q-spliced-subseq',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '请选择复核与归档调整方案：',
          options: [
            { label: '删除归档目标' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(splicedSubseq.goalChangeDetails).toBeUndefined()

      // 同名选项仅靠 description 区分时，由于回执按 label 键传值会导致后项覆盖前项，必须拒绝绑定并提示唯一 label
      const altGoal = { ...goal, acceptance: '方案B：仅在夜间值班员确认后派单' }
      writeFileSync(run.proposalPath, JSON.stringify({
        baseRevision: first.revision,
        question: '请选择目标调整方案：',
        options: [
          { label: '调整派单目标（方案A）', changes: [{ goalId: goal.id, after: updatedGoal }] },
          { label: '调整派单目标（方案B）', changes: [{ goalId: goal.id, after: altGoal }] },
          { label: '取消本次变更', changes: [] },
        ],
      }))
      const duplicateAskedLabels = run.captureQuestion({
        interactionId: 'q-dup-label',
        runId: 'run-abbrev',
        kind: 'question',
        questions: [{
          id: 'goal',
          question: '请选择目标调整方案：',
          options: [
            { label: '调整派单目标', description: '方案A' },
            { label: '调整派单目标', description: '方案B' },
            { label: '取消本次变更' },
          ],
        }],
      })
      expect(duplicateAskedLabels.goalChangeDetails).toBeUndefined()
      const dupSubmission = mockDrawingResult(first, false)
      dupSubmission.goals = [updatedGoal]
      expect(() => run.verify(dupSubmission)).toThrow(/重复 label/)
    } finally {
      run.dispose()
    }
  }))

  it('当存在多个历史残留提案目录时全部清理并拒绝歧义代绑', () => withStore((store, root) => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const first = store.commit(store.read(), mockDrawingResult(store.read(), false), [])
    const session = new DrawingSessionWorkspace(workspace, join(process.cwd(), 'examples/electron/skills/app-diagram-authoring/references/authoring.md'))
    try {
      const stale1 = session.start(store, undefined)
      const path1 = stale1.proposalPath
      stale1.dispose()
      const stale2 = session.start(store, undefined)
      const path2 = stale2.proposalPath
      stale2.dispose()

      const active = session.start(store, undefined)
      try {
        const goal = first.goals[0]
        for (const [idx, p] of [path1, path2].entries()) {
          mkdirSync(join(p, '..'), { recursive: true })
          writeFileSync(p, JSON.stringify({
            baseRevision: first.revision,
            question: '是否调整验收条件？',
            options: [
              { label: '调整验收条件', changes: [{ goalId: goal.id, after: { ...goal, acceptance: `候选方案-${idx}` } }] },
              { label: '取消本次变更', changes: [] },
            ],
          }))
        }
        const displayed = active.captureQuestion({
          interactionId: 'q-ambig-stray',
          runId: 'run-ambig',
          kind: 'question',
          questions: [{
            id: 'goal',
            question: '是否调整验收条件？',
            options: [{ label: '调整验收条件' }, { label: '取消本次变更' }],
          }],
        })
        expect(displayed.goalChangeDetails).toBeUndefined()
        expect(existsSync(join(path1, '..'))).toBe(false)
        expect(existsSync(join(path2, '..'))).toBe(false)

        const badSubmission = mockDrawingResult(first, false)
        badSubmission.goals = [{ ...goal, acceptance: '候选方案-0' }]
        expect(() => active.verify(badSubmission)).toThrow(/多个.*残留/)
      } finally {
        active.dispose()
      }
    } finally {
      session.dispose()
    }
  }))

  it('将 mustVisit.afterEdgeIds 空数组归一化为全路径必经校验，同时拒绝空白边 ID', () => withStore(store => {
    const base = store.read()
    const submission = mockDrawingResult(base, false)
    submission.goals = [{
      id: 'record-all',
      source: '所有路径均须派单',
      condition: '收到报修请求',
      acceptance: '结束前经过派单任务',
    }]
    submission.review = [{
      goalId: 'record-all',
      status: 'met',
      note: '所有路径均经过 dispatch 后结束',
      workflowNodeIds: ['dispatch'],
      mustVisit: { nodeId: 'dispatch', afterEdgeIds: [] },
    }]
    const saved = store.commit(base, submission, [])
    expect(saved.review[0].mustVisit).toEqual({ nodeId: 'dispatch' })

    const bypass = structuredClone(submission)
    bypass.baseRevision = saved.revision
    bypass.design.workflow.edges.push({ id: 'skip-dispatch', source: 'collect', target: 'end' })
    expect(() => store.verify(saved, bypass, [])).toThrow(/绕过必经任务 dispatch/)

    const blankEdge = structuredClone(submission)
    blankEdge.baseRevision = saved.revision
    blankEdge.review[0].mustVisit = { nodeId: 'dispatch', afterEdgeIds: ['   '] }
    expect(() => store.verify(saved, blankEdge, [])).toThrow(/afterEdgeIds/)
  }))

  it('支持 mustVisit.nodeIds 分路等效必经、任务合并/串行插入边回溯与全路径支配免锁旧边', () => withStore((store, root) => {
    const viewport = { x: 0, y: 0, zoom: 1 }
    const baseSubmission = {
      kind: 'app-design-result',
      baseRevision: null,
      design: {
        kind: 'app-design',
        schemaVersion: 2,
        title: '无人机巡逻归档基线',
        workflow: {
          viewport,
          nodes: [
            { id: 'start', position: { x: 0, y: 0 }, data: { kind: 'start', label: '开始' } },
            { id: 'check-data', position: { x: 0, y: 100 }, data: { kind: 'decision', label: '数据是否有效？' } },
            { id: 'detect', position: { x: 0, y: 200 }, data: { kind: 'decision', label: '是否发现异常？' } },
            { id: 'manual-review', position: { x: 200, y: 300 }, data: { kind: 'task', label: '值班员人工复核' } },
            { id: 'archive', position: { x: 0, y: 400 }, data: { kind: 'task', label: '归档记录' } },
            { id: 'unknown', position: { x: -200, y: 300 }, data: { kind: 'task', label: '登记未知' } },
            { id: 'end', position: { x: 0, y: 500 }, data: { kind: 'end', label: '结束' } },
          ],
          edges: [
            { id: 'e-start', source: 'start', target: 'check-data' },
            { id: 'data-valid', source: 'check-data', target: 'detect', label: '有效' },
            { id: 'data-invalid', source: 'check-data', target: 'unknown', label: '无效' },
            { id: 'no-anomaly', source: 'detect', target: 'archive', label: '无异常' },
            { id: 'anomaly', source: 'detect', target: 'manual-review', label: '疑似异常' },
            { id: 'review-to-archive', source: 'manual-review', target: 'archive', label: '已给出结论' },
            { id: 'archive-end', source: 'archive', target: 'end' },
            { id: 'unknown-end', source: 'unknown', target: 'end' },
          ],
        },
        systemDesign: structuredClone(mockAppDesign.systemDesign),
      },
      goals: [{
        id: 'archive-before-end',
        source: '有效巡检归档',
        condition: '数据有效',
        acceptance: '结束前完成归档记录',
      }],
      review: [{
        goalId: 'archive-before-end',
        status: 'met',
        note: '有效路径均经过归档',
        workflowNodeIds: ['archive'],
        mustVisit: { nodeId: 'archive', afterEdgeIds: ['no-anomaly', 'review-to-archive'] },
      }],
    }
    const v1 = store.commit(store.read(), baseSubmission, [])

    // 1) 在 manual-review 后串行插入无标签出边的备注任务（G11 场景）
    const inserted = structuredClone(baseSubmission)
    inserted.baseRevision = v1.revision
    inserted.design.workflow.nodes.push({ id: 'paper-note', position: { x: 200, y: 350 }, data: { kind: 'task', label: '填写纸质备注' } })
    inserted.design.workflow.edges = inserted.design.workflow.edges.filter(e => e.id !== 'review-to-archive')
    inserted.design.workflow.edges.push(
      { id: 'review-to-note', source: 'manual-review', target: 'paper-note' },
      { id: 'note-to-archive', source: 'paper-note', target: 'archive' },
    )
    inserted.review[0].mustVisit = { nodeId: 'archive', afterEdgeIds: ['no-anomaly', 'review-to-note'] }
    expect(() => store.verify(v1, inserted, [])).not.toThrow()

    // 2) 异常分支将 manual-review 合并为 review-and-archive 直连 end，正常分支仍走 archive（G09 场景）
    const mergedBranch = structuredClone(baseSubmission)
    mergedBranch.baseRevision = v1.revision
    mergedBranch.design.workflow.nodes = mergedBranch.design.workflow.nodes
      .filter(n => n.id !== 'manual-review')
      .concat([{ id: 'review-and-archive', position: { x: 200, y: 350 }, data: { kind: 'task', label: '复核结论并归档记录' } }])
    mergedBranch.design.workflow.edges = mergedBranch.design.workflow.edges
      .filter(e => e.id !== 'anomaly' && e.id !== 'review-to-archive')
      .concat([
        { id: 'anomaly', source: 'detect', target: 'review-and-archive', label: '疑似异常' },
        { id: 'merged-end', source: 'review-and-archive', target: 'end' },
      ])
    mergedBranch.review[0].workflowNodeIds = ['archive', 'review-and-archive']
    mergedBranch.review[0].mustVisit = {
      nodeIds: ['archive', 'review-and-archive'],
      afterEdgeIds: ['no-anomaly', 'anomaly'],
    } as unknown as typeof mergedBranch.review[0]['mustVisit']
    expect(() => store.verify(v1, mergedBranch, [])).not.toThrow()

    // 若其中一条分支仍绕过两个候选归档节点直达 end，必须拦截
    const brokenMerged = structuredClone(mergedBranch)
    brokenMerged.design.workflow.edges.find(e => e.id === 'anomaly')!.target = 'end'
    brokenMerged.design.workflow.edges.push({ id: 'keep-reach', source: 'detect', target: 'review-and-archive', label: '需深度复核' })
    expect(() => store.verify(v1, brokenMerged, [])).toThrow(/绕过必经任务/)

    // 2b) 保留原节点 ID manual-review 并将其出边 review-to-archive 直连 end，同时保留 review-to-archive 在 afterEdgeIds 中（G09 首投场景）
    const inPlaceMerged = structuredClone(baseSubmission)
    inPlaceMerged.baseRevision = v1.revision
    inPlaceMerged.design.workflow.nodes.find(n => n.id === 'manual-review')!.data.label = '值班员复核结论并归档记录'
    inPlaceMerged.design.workflow.edges.find(e => e.id === 'review-to-archive')!.target = 'end'
    inPlaceMerged.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'review-to-archive'],
    } as unknown as typeof inPlaceMerged.review[0]['mustVisit']
    expect(() => store.verify(v1, inPlaceMerged, [])).not.toThrow()

    // 2b 跨轮持续性回归：就地合并成功保存为 v2 后，下一轮仅修改标题（不改图拓扑与复核结论）必须正常通过，不得误报漏做任务或连续性死锁
    const sequentialStore = new ProjectDesignStore(join(root, 'sequential-merge-store'))
    const seqV1 = sequentialStore.commit(sequentialStore.read(), baseSubmission, [])
    const seqMergeInput = structuredClone(inPlaceMerged)
    seqMergeInput.baseRevision = seqV1.revision
    const seqV2 = sequentialStore.commit(seqV1, seqMergeInput, [])
    expect(seqV2.review[0].mustVisit?.afterEdgeIds).toEqual(['no-anomaly', 'anomaly'])
    const titleOnlyOnV2 = {
      kind: 'app-design-result',
      baseRevision: seqV2.revision,
      design: { ...structuredClone(seqV2.design), title: '无人机巡逻归档基线（夜间版）' },
      goals: structuredClone(seqV2.goals),
      review: structuredClone(seqV2.review),
    }
    expect(() => sequentialStore.verify(seqV2, titleOnlyOnV2, [])).not.toThrow()

    // 兼容已落盘旧存档（磁盘上 afterEdgeIds 仍存有合并节点自身出边 review-to-archive -> end）：
    // 下一轮无论保持原复核只改标题，还是主动修正为上游入口 anomaly，均须通过；若将原上游入口直连 end 则仍须拦截
    const legacySavedV2: typeof seqV2 = {
      ...structuredClone(seqV2),
      review: [{
        ...structuredClone(seqV2.review[0]),
        mustVisit: {
          nodeId: 'archive',
          nodeIds: ['archive', 'manual-review'],
          afterEdgeIds: ['no-anomaly', 'review-to-archive'],
        },
      }],
    }
    const legacyStoreDir = join(root, 'legacy-merged-store')
    mkdirSync(legacyStoreDir, { recursive: true })
    const legacyStore = new ProjectDesignStore(legacyStoreDir)
    writeFileSync(legacyStore.path, JSON.stringify({
      ...legacySavedV2.design,
      project: {
        revision: legacySavedV2.revision,
        goals: legacySavedV2.goals,
        review: legacySavedV2.review,
        confirmations: [],
      },
    }, null, 2) + '\n')
    const loadedLegacyV2 = legacyStore.read()
    const keepLegacyEdgesEdit = {
      kind: 'app-design-result',
      baseRevision: loadedLegacyV2.revision,
      design: { ...structuredClone(loadedLegacyV2.design!), title: '旧存档仅改标题' },
      goals: structuredClone(loadedLegacyV2.goals),
      review: structuredClone(loadedLegacyV2.review),
    }
    expect(() => legacyStore.verify(loadedLegacyV2, keepLegacyEdgesEdit, [])).not.toThrow()

    const fixLegacyToUpstreamEdit = structuredClone(keepLegacyEdgesEdit)
    fixLegacyToUpstreamEdit.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'anomaly'],
    } as unknown as typeof fixLegacyToUpstreamEdit.review[0]['mustVisit']
    expect(() => legacyStore.verify(loadedLegacyV2, fixLegacyToUpstreamEdit, [])).not.toThrow()

    const bypassOnLegacyEdit = structuredClone(keepLegacyEdgesEdit)
    bypassOnLegacyEdit.design.workflow.edges.find(e => e.id === 'anomaly')!.target = 'end'
    bypassOnLegacyEdit.design.workflow.edges.push({
      id: 'legacy-keep-reach',
      source: 'detect',
      target: 'manual-review',
      label: '其他复核',
    })
    expect(() => legacyStore.verify(loadedLegacyV2, bypassOnLegacyEdit, [])).toThrow(/绕过必经任务/)

    // 共用归档任务的已排除分支回归：
    // 1) 若「参考材料」(ref-material) 在 v1 已标为 outsideScopeEdgeIds 不适用，且与异常分支共用 manual-review，
    //    合并 manual-review 时归一化不得把 ref-material 写进 afterEdgeIds 造成自相矛盾，下一轮只改标题必须通过；
    // 2) 若某原适用分支在 v1 未被排除，合并当轮试图同时将其加入 outsideScopeEdgeIds，必须在合并当轮直接拦截，不得保存冲突规则。
    const sharedBranchStore = new ProjectDesignStore(join(root, 'shared-outside-scope-store'))
    const sharedBaseInput = structuredClone(baseSubmission)
    sharedBaseInput.baseRevision = null
    sharedBaseInput.design.workflow.edges.push({
      id: 'ref-material',
      source: 'detect',
      target: 'manual-review',
      label: '参考材料',
    })
    sharedBaseInput.review[0].outsideScopeEdgeIds = ['ref-material']
    const sharedV1 = sharedBranchStore.commit(sharedBranchStore.read(), sharedBaseInput, [])

    const sharedMergeInput = structuredClone(sharedBaseInput)
    sharedMergeInput.baseRevision = sharedV1.revision
    sharedMergeInput.design.workflow.nodes.find(n => n.id === 'manual-review')!.data.label = '复核结论并归档记录'
    sharedMergeInput.design.workflow.edges.find(e => e.id === 'review-to-archive')!.target = 'end'
    sharedMergeInput.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'review-to-archive'],
    } as unknown as typeof sharedMergeInput.review[0]['mustVisit']
    const sharedV2 = sharedBranchStore.commit(sharedV1, sharedMergeInput, [])
    expect(sharedV2.review[0].outsideScopeEdgeIds).toEqual(['ref-material'])
    expect(sharedV2.review[0].mustVisit?.afterEdgeIds).toEqual(['no-anomaly', 'anomaly'])

    const sharedV3TitleOnly = {
      kind: 'app-design-result',
      baseRevision: sharedV2.revision,
      design: { ...structuredClone(sharedV2.design), title: '参考材料排除后改标题' },
      goals: structuredClone(sharedV2.goals),
      review: structuredClone(sharedV2.review),
    }
    expect(() => sharedBranchStore.verify(sharedV2, sharedV3TitleOnly, [])).not.toThrow()

    // 若合并当轮试图把原本适用的 anomaly 分支新塞进 outsideScopeEdgeIds，必须在当轮直接拒绝，不得保存冲突规则
    const sneakyExcludeOnMerge = structuredClone(inPlaceMerged)
    sneakyExcludeOnMerge.review[0].outsideScopeEdgeIds = ['anomaly']
    expect(() => store.verify(v1, sneakyExcludeOnMerge, [])).toThrow(/必经分支 anomaly 不能同时被排除/)

    // 2c) 就地合并原节点 manual-review 并同时重命名其唯一出边为 review-archive-end -> end 时，不得与边覆盖要求死锁冲突
    const inPlaceMergedRenamedEdge = structuredClone(inPlaceMerged)
    inPlaceMergedRenamedEdge.design.workflow.edges.find(e => e.id === 'review-to-archive')!.id = 'review-archive-end'
    inPlaceMergedRenamedEdge.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'review-archive-end'],
    } as unknown as typeof inPlaceMergedRenamedEdge.review[0]['mustVisit']
    expect(() => store.verify(v1, inPlaceMergedRenamedEdge, [])).not.toThrow()

    // 2b/2c 安全回归：保留合并任务出边（review-to-archive -> end）时，若将原「需归档」分支（anomaly）改为直连 end，即便另加分支维持 manual-review 可达，也必须拦截漏归档
    const bypassedInPlaceMerged = structuredClone(inPlaceMerged)
    bypassedInPlaceMerged.design.workflow.edges.find(e => e.id === 'anomaly')!.target = 'end'
    bypassedInPlaceMerged.design.workflow.edges.push({
      id: 'other-to-review',
      source: 'detect',
      target: 'manual-review',
      label: '其他复核分支',
    })
    expect(() => store.verify(v1, bypassedInPlaceMerged, [])).toThrow(/绕过必经任务/)

    // 多入边合并回归：若合并任务原本承接两条适用分支（anomaly 与 minor-anomaly），将其中一条改为直连 end 且保留合并任务出边时，同样必须拦截
    const multiStore = new ProjectDesignStore(join(root, 'multi-in-store'))
    const multiInBase = structuredClone(baseSubmission)
    multiInBase.baseRevision = null
    multiInBase.design.workflow.edges.push({
      id: 'minor-anomaly',
      source: 'detect',
      target: 'manual-review',
      label: '轻微异常',
    })
    const vMulti = multiStore.commit(multiStore.read(), multiInBase, [])
    const bypassedMultiInPlace = structuredClone(multiInBase)
    bypassedMultiInPlace.baseRevision = vMulti.revision
    bypassedMultiInPlace.design.workflow.nodes.find(n => n.id === 'manual-review')!.data.label = '值班员复核并归档'
    bypassedMultiInPlace.design.workflow.edges.find(e => e.id === 'review-to-archive')!.target = 'end'
    bypassedMultiInPlace.design.workflow.edges.find(e => e.id === 'minor-anomaly')!.target = 'end'
    bypassedMultiInPlace.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'review-to-archive'],
    } as unknown as typeof bypassedMultiInPlace.review[0]['mustVisit']
    expect(() => multiStore.verify(vMulti, bypassedMultiInPlace, [])).toThrow(/绕过必经任务/)

    // 2d) 就地合并原节点 manual-review 后，模型将 afterEdgeIds 回溯到该节点的唯一上游分支入边 anomaly（G09 首投场景）同样合法；若 anomaly 绕过则仍拦截
    const inPlaceMergedUpstreamEdge = structuredClone(inPlaceMergedRenamedEdge)
    inPlaceMergedUpstreamEdge.review[0].mustVisit = {
      nodeIds: ['archive', 'manual-review'],
      afterEdgeIds: ['no-anomaly', 'anomaly'],
    } as unknown as typeof inPlaceMergedUpstreamEdge.review[0]['mustVisit']
    expect(() => store.verify(v1, inPlaceMergedUpstreamEdge, [])).not.toThrow()

    const bypassedUpstream = structuredClone(inPlaceMergedUpstreamEdge)
    bypassedUpstream.design.workflow.edges.find(e => e.id === 'anomaly')!.target = 'end'
    bypassedUpstream.design.workflow.edges.push({ id: 'alt-to-review', source: 'detect', target: 'manual-review', label: '特大异常' })
    expect(() => store.verify(v1, bypassedUpstream, [])).toThrow(/绕过必经任务/)

    // 3) mustVisit 误填判断节点时明确提示删除 mustVisit 改用 workflowNodeIds/workflowEdgeIds（G01 场景）
    const decisionMustVisit = structuredClone(baseSubmission)
    decisionMustVisit.baseRevision = v1.revision
    decisionMustVisit.review[0].mustVisit = { nodeId: 'detect', afterEdgeIds: ['no-anomaly', 'review-to-archive'] }
    expect(() => store.verify(v1, decisionMustVisit, [])).toThrow(/必须是任务节点.*删除.*mustVisit/)

    // 4) 删除并行分发任务后保留单路现已支配全图所有路径（G19 Turn 3 场景）
    const forkBase = {
      kind: 'app-design-result',
      baseRevision: v1.revision,
      design: {
        kind: 'app-design',
        schemaVersion: 2,
        title: '空地并行',
        workflow: {
          viewport,
          nodes: [
            { id: 'start', position: { x: 0, y: 0 }, data: { kind: 'start', label: '开始' } },
            { id: 'dispatch', position: { x: 0, y: 100 }, data: { kind: 'task', label: '同时派出两路' } },
            { id: 'uav-task', position: { x: -120, y: 200 }, data: { kind: 'task', label: '无人机巡查' } },
            { id: 'ugv-task', position: { x: 120, y: 200 }, data: { kind: 'task', label: '机器狗巡查' } },
            { id: 'end', position: { x: 0, y: 320 }, data: { kind: 'end', label: '结束' } },
          ],
          edges: [
            { id: 's-d', source: 'start', target: 'dispatch' },
            { id: 'to-uav', source: 'dispatch', target: 'uav-task' },
            { id: 'to-ugv', source: 'dispatch', target: 'ugv-task' },
            { id: 'uav-e', source: 'uav-task', target: 'end' },
            { id: 'ugv-e', source: 'ugv-task', target: 'end' },
          ],
        },
        systemDesign: structuredClone(mockAppDesign.systemDesign),
      },
      goals: [{ id: 'ugv-patrol', source: '机器狗巡查', condition: '派出机器狗', acceptance: '执行机器狗巡查' }],
      review: [{
        goalId: 'ugv-patrol',
        status: 'met',
        note: '机器狗分支执行巡查',
        workflowNodeIds: ['ugv-task'],
        mustVisit: { nodeId: 'ugv-task', afterEdgeIds: ['to-ugv'] },
      }],
    }
    const v2 = store.commit(v1, forkBase, [{
      interactionId: 'replace-to-fork',
      option: '替换为并行',
      changes: [
        { goalId: 'archive-before-end', after: null },
        { goalId: 'ugv-patrol', after: forkBase.goals[0] },
      ],
    }])
    const singlePath = structuredClone(forkBase)
    singlePath.baseRevision = v2.revision
    singlePath.design.workflow.nodes = singlePath.design.workflow.nodes.filter(n => n.id !== 'dispatch' && n.id !== 'uav-task')
    singlePath.design.workflow.edges = [
      { id: 'start-to-ugv', source: 'start', target: 'ugv-task' },
      { id: 'ugv-e', source: 'ugv-task', target: 'end' },
    ]
    singlePath.review[0].mustVisit = { nodeId: 'ugv-task', afterEdgeIds: ['start-to-ugv'] }
    expect(() => store.verify(v2, singlePath, [])).not.toThrow()

    // 5) 重试回路或任务自身出边不得因 targetSet.has(edge.source) 漏检逃逸路径
    const retryEscape = {
      kind: 'app-design-result',
      baseRevision: null,
      design: {
        kind: 'app-design',
        schemaVersion: 2,
        title: '失败必重试校验',
        workflow: {
          viewport,
          nodes: [
            { id: 'start', position: { x: 0, y: 0 }, data: { kind: 'start', label: '开始' } },
            { id: 'attempt', position: { x: 0, y: 100 }, data: { kind: 'task', label: '执行采集' } },
            { id: 'check', position: { x: 0, y: 200 }, data: { kind: 'decision', label: '采集是否成功？' } },
            { id: 'retry-decide', position: { x: 180, y: 300 }, data: { kind: 'decision', label: '是否继续重试？' } },
            { id: 'end', position: { x: 0, y: 420 }, data: { kind: 'end', label: '结束' } },
          ],
          edges: [
            { id: 's-a', source: 'start', target: 'attempt' },
            { id: 'a-c', source: 'attempt', target: 'check' },
            { id: 'c-ok', source: 'check', target: 'end', label: '采集成功' },
            { id: 'c-fail', source: 'check', target: 'retry-decide', label: '采集失败' },
            { id: 'r-again', source: 'retry-decide', target: 'attempt', label: '继续重试' },
            { id: 'r-giveup', source: 'retry-decide', target: 'end', label: '放弃直退' },
          ],
        },
        systemDesign: structuredClone(mockAppDesign.systemDesign),
      },
      goals: [{ id: 'must-retry', source: '失败必重采', condition: '采集后进入复核', acceptance: '必须再次执行采集' }],
      review: [{
        goalId: 'must-retry',
        status: 'met',
        note: '测试自出边 a-c 后的逃逸路径',
        workflowNodeIds: ['attempt'],
        mustVisit: { nodeId: 'attempt', afterEdgeIds: ['a-c'] },
      }],
    }
    const freshStore = new ProjectDesignStore(join(root, 'fresh-retry'))
    expect(() => freshStore.verify(freshStore.read(), retryEscape, [])).toThrow(/绕过必经任务 attempt/)

    // 6) 上游回溯边与直接保留边共存时，校验结果不得依赖 previous.mustVisit.afterEdgeIds 的排列顺序
    const orderBase = {
      kind: 'app-design-result',
      baseRevision: v2.revision,
      design: {
        kind: 'app-design',
        schemaVersion: 2,
        title: '回溯顺序无关性',
        workflow: {
          viewport,
          nodes: [
            { id: 'start', position: { x: 0, y: 0 }, data: { kind: 'start', label: '开始' } },
            { id: 'detect', position: { x: 0, y: 100 }, data: { kind: 'decision', label: '是否异常？' } },
            { id: 'prep', position: { x: 150, y: 200 }, data: { kind: 'task', label: '整理材料' } },
            { id: 'archive', position: { x: 150, y: 300 }, data: { kind: 'task', label: '异常归档' } },
            { id: 'end', position: { x: 0, y: 420 }, data: { kind: 'end', label: '结束' } },
          ],
          edges: [
            { id: 's-det', source: 'start', target: 'detect' },
            { id: 'e-normal-skip', source: 'detect', target: 'end', label: '正常免归档' },
            { id: 'e-parent', source: 'detect', target: 'prep', label: '异常需归档' },
            { id: 'e-child', source: 'prep', target: 'archive' },
            { id: 'arch-end', source: 'archive', target: 'end' },
          ],
        },
        systemDesign: structuredClone(mockAppDesign.systemDesign),
      },
      goals: [{ id: 'anom-archive', source: '异常必归档', condition: '异常分支', acceptance: '结束前完成异常归档' }],
      review: [{
        goalId: 'anom-archive',
        status: 'met',
        note: '同时登记子边在父边之前',
        workflowNodeIds: ['archive'],
        outsideScopeEdgeIds: ['e-normal-skip'],
        mustVisit: { nodeId: 'archive', afterEdgeIds: ['e-child', 'e-parent'] },
      }],
    }
    const v3 = store.commit(v2, orderBase, [{
      interactionId: 'replace-order-base',
      option: '切换测试基线',
      changes: [
        { goalId: 'ugv-patrol', after: null },
        { goalId: 'anom-archive', after: orderBase.goals[0] },
      ],
    }])
    const collapsedPrep = structuredClone(orderBase)
    collapsedPrep.baseRevision = v3.revision
    collapsedPrep.design.workflow.nodes = collapsedPrep.design.workflow.nodes.filter(n => n.id !== 'prep')
    collapsedPrep.design.workflow.edges = [
      { id: 's-det', source: 'start', target: 'detect' },
      { id: 'e-normal-skip', source: 'detect', target: 'end', label: '正常免归档' },
      { id: 'e-parent', source: 'detect', target: 'archive', label: '异常需归档' },
      { id: 'arch-end', source: 'archive', target: 'end' },
    ]
    collapsedPrep.review[0].mustVisit = { nodeId: 'archive', afterEdgeIds: ['e-parent'] }
    expect(() => store.verify(v3, collapsedPrep, [])).not.toThrow()
  }))

  it('常驻助手通过访问绘图会话目录自动激活绘图态，拦截空对象/files 错误提交且不误伤显式非绘图结构化结果', () => withStore((store, root) => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const session = new DrawingSessionWorkspace(workspace, join(process.cwd(), 'examples/electron/skills/app-diagram-authoring/references/authoring.md'))
    const run = session.start(store, undefined)
    try {
      run.runId = 'run-assistant-missing-kind'
      const baseEvent = { sessionId: 's1', sessionInstanceId: 'si1', timestamp: '2026-12-15T00:00:00Z' }
      const unrelatedRead: AgentEvent = {
        ...baseEvent, type: 'tool.started', runId: run.runId, toolUseId: 't1', toolName: 'Read',
        input: { file_path: join(workspace, 'README.md') },
      }
      const contextRead: AgentEvent = {
        ...baseEvent, type: 'tool.started', runId: run.runId, toolUseId: 't2', toolName: 'Read',
        input: { file_path: session.contextPath },
      }
      expect(activatesDrawingRequest(unrelatedRead, workspace, session)).toBe(false)
      expect(activatesDrawingRequest(contextRead, workspace, session)).toBe(true)

      const idleCtx = {
        scene: 'assistant' as const,
        projectDesign: store,
        drawingRun: run,
        drawingRequested: false,
        allowedHostActions: new Set<string>(),
      }
      // 未进入绘图态时：放行带显式非绘图 kind（即使含 workflow / design 字段）及普通非绘图结果
      expect(validateDrawingSubmission(store, idleCtx, {
        runId: run.runId, data: { kind: 'inspection-report', workflow: 'daily', design: 'modular' }, filesCount: 0,
        signal: new AbortController().signal,
      })).toEqual({ ok: true })
      expect(validateDrawingSubmission(store, idleCtx, {
        runId: run.runId, data: {}, filesCount: 0, signal: new AbortController().signal,
      })).toEqual({ ok: true })
      expect(validateDrawingSubmission(store, idleCtx, {
        runId: run.runId, data: { answerSummary: '普通非绘图问答输出' }, filesCount: 0, signal: new AbortController().signal,
      })).toEqual({ ok: true })

      // 即使尚未置位 drawingRequested，漏填外层 data.kind 的真实双图提交仍能被识别拦截
      const { kind: _omitted, ...withoutKind } = mockDrawingResult(run.base, false)
      expect(validateDrawingSubmission(store, idleCtx, {
        runId: run.runId, data: withoutKind, filesCount: 0, signal: new AbortController().signal,
      })).toMatchObject({ ok: false, error: expect.stringContaining('submit_result.data') })

      // 访问绘图目录激活 drawingRequested 后：空对象 {}、files 提交与残缺字段一律严格拦截
      const activeCtx = { ...idleCtx, drawingRequested: true }
      expect(validateDrawingSubmission(store, activeCtx, {
        runId: run.runId, data: {}, filesCount: 0, signal: new AbortController().signal,
      })).toMatchObject({ ok: false, error: expect.stringContaining('submit_result.data') })
      expect(validateDrawingSubmission(store, activeCtx, {
        runId: run.runId, data: undefined, filesCount: 1, signal: new AbortController().signal,
      })).toMatchObject({ ok: false, error: expect.stringContaining('submit_result.data') })
    } finally {
      run.dispose()
      session.dispose()
    }
  }))
})
