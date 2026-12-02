/** 为 Electron Mock 和冒烟提供双图夹具，以及逐次响应绘图工具的过程。 */
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { APP_DESIGN_SKILL, type AppDesign } from './app-design'
import { readDesignJson, type ProjectDesignVersion } from './project-design'
import { mockDrawingToolProbePrompt, nextDrawingToolProbe } from './drawing-tool-probe-mock'

const viewport = { x: 0, y: 0, zoom: 1 }

export const mockAppDesign: AppDesign = {
  kind: 'app-design',
  title: '报修派单应用',
  schemaVersion: 2,
  workflow: {
    edges: [
      { id: 'receive', source: 'start', target: 'collect' },
      { id: 'validate', source: 'collect', target: 'complete' },
      { id: 'yes', source: 'complete', target: 'dispatch', label: '完整' },
      { id: 'no', source: 'complete', target: 'supplement', label: '需要补充' },
      { id: 'retry', source: 'supplement', target: 'collect' },
      { id: 'finish', source: 'dispatch', target: 'end' },
    ],
    viewport,
    nodes: [
      { id: 'start', position: { x: 0, y: 0 }, data: { label: '收到报修请求', kind: 'start' } },
      { id: 'collect', position: { x: 0, y: 110 }, data: { label: '收集报修信息', kind: 'task', skillIds: ['repair-intake'] } },
      { id: 'complete', position: { x: 0, y: 220 }, data: { label: '信息是否完整？', kind: 'decision' } },
      { id: 'dispatch', position: { x: 0, y: 330 }, data: { label: '分派维修工单', kind: 'task', skillIds: ['dispatch'] } },
      { id: 'supplement', position: { x: 220, y: 330 }, data: { label: '请申请人补充设备位置、故障现象和联系方式', kind: 'task' } },
      { id: 'end', position: { x: 0, y: 440 }, data: { label: '通知申请人派单结果', kind: 'end' } },
    ],
  },
  systemDesign: {
    edges: [
      { id: 'repair-intake:collect-fields', source: 'repair-intake', target: 'collect-fields' },
      { id: 'dispatch:pick-team', source: 'dispatch', target: 'pick-team' },
      { id: 'collect-fields:read-record', source: 'collect-fields', target: 'read-record' },
      { id: 'collect-fields:check-fields', source: 'collect-fields', target: 'check-fields' },
      { id: 'pick-team:read-record', source: 'pick-team', target: 'read-record' },
      { id: 'pick-team:find-team', source: 'pick-team', target: 'find-team' },
    ],
    viewport,
    nodes: [
      { id: 'repair-intake', position: { x: 0, y: 0 }, data: { label: '受理报修', level: 'business' } },
      { id: 'dispatch', position: { x: 220, y: 0 }, data: { label: '分派工单', level: 'business' } },
      { id: 'collect-fields', position: { x: 0, y: 110 }, data: { label: '核对报修单', level: 'composite' } },
      { id: 'pick-team', position: { x: 220, y: 110 }, data: { label: '匹配维修团队', level: 'composite' } },
      { id: 'read-record', position: { x: 0, y: 220 }, data: { label: '读取表单', level: 'basic' } },
      { id: 'check-fields', position: { x: 220, y: 220 }, data: { label: '检查必填项', level: 'basic' } },
      { id: 'find-team', position: { x: 440, y: 220 }, data: { label: '查询团队名录', level: 'basic' } },
    ],
  },
}

export const mockAppDesignRevisionPrompt = '在结束前增加一个记录派单结果的节点。'
export const mockInvalidAppDesignPrompt = '测试提交一条引用不存在节点的流程边。'
export const mockDrawingClarificationPrompt = '我要开发一个园区报修派单应用。'
export const mockDrawingClarificationAnswer = '自动派单'
export const mockDrawingEditPrompt = '将分派维修工单节点改为先核实联系方式再派单。'
export const mockDrawingEditLabel = '核实联系方式后派单'
export const mockDrawingGoalPrompt = '不再自动派单，完整报修先由值班员确认。'
export const mockDrawingGoalQuestion = '现有目标是完整报修自动派单，要改成值班员确认后再派单吗？'
export const mockDrawingGoalChoice = '由值班员确认'
export const mockDrawingCancelChoice = '取消本次变更'

export const mockDesignToolIdPrefix = 'mock_app_design_'
const mockDesignFileToolIdPrefix = 'mock_design_file_'
const mockDesignQuestionToolIdPrefix = 'mock_design_question_'
const mockDesignSkillToolIdPrefix = 'mock_design_skill_'

export function mockMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content ?? '').slice(0, 120)
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').at(-1)?.text ?? ''
}

type MockDrawingTurn = { text?: string; tool?: { id: string; name: string; input: object } }
type MockToolResult = { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }

function drawingTool(prefix: string, name: string, input: object) {
  return { id: prefix + randomUUID(), name, input }
}

/** 按本轮工具结果选择下一步，主进程统一负责发送 SSE。 */
export function mockDrawingTurn({ text, systemText, messages, blocks, tools, submitted, designPath, allowModelDrawing, probeProjectRoot }: {
  text: string
  systemText: string
  messages: readonly { role: string; content: unknown }[]
  blocks?: readonly MockToolResult[]
  tools?: readonly { name: string }[]
  submitted: boolean
  designPath?: string
  allowModelDrawing?: boolean
  probeProjectRoot?: () => string
}): MockDrawingTurn | undefined {
  const fileResult = blocks?.find(block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockDesignFileToolIdPrefix))
  const questionResult = blocks?.find(block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockDesignQuestionToolIdPrefix))
  const skillResult = blocks?.find(block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockDesignSkillToolIdPrefix))
  const skillMarker = `<invoked_skill name="${APP_DESIGN_SKILL}"`
  const explicitDesign = text.includes(skillMarker)
  const hostContext = /<host_drawing_context>\n([^\r\n]+)\n<\/host_drawing_context>/.exec(systemText)?.[1]
  const contextPath: string | undefined = hostContext && JSON.parse(hostContext).contextPath
  const fileStage = fileResult?.tool_use_id?.slice(mockDesignFileToolIdPrefix.length).split('_', 1)[0]
  const drawingRequest = contextPath
    ? text || [...messages].reverse().filter(message => message.role === 'user')
      .map(message => mockMessageText(message.content)).find(Boolean) || ''
    : explicitDesign ? text
      : (questionResult || fileResult || submitted) ? [...messages].reverse().map(message => mockMessageText(message.content))
        .find(message => message.includes(skillMarker)) ?? '' : ''
  const drawingSkill = drawingRequest.split('</invoked_skill>', 1)[0]
  const changeGoal = drawingRequest.includes(mockDrawingGoalPrompt)

  if (contextPath && submitted) return
  if (contextPath && !questionResult && !fileResult) {
    return { tool: drawingTool(mockDesignFileToolIdPrefix + 'context_', 'Read', { file_path: contextPath }) }
  }
  if (contextPath && fileStage === 'context' && fileResult?.is_error) {
    return { text: 'Mock 绘图无法读取本轮绘图上下文。' }
  }
  const { currentDesignPath, proposalPath } = contextPath
    ? JSON.parse(readDesignJson(contextPath) ?? '{}') as Record<string, string> : {}

  if (allowModelDrawing && text === mockAssistantDrawingPrompt && tools?.some(tool => tool.name === 'Skill')) {
    return { tool: drawingTool(mockDesignSkillToolIdPrefix, 'Skill', { skill: APP_DESIGN_SKILL, args: '园区报修派单' }) }
  }
  if (skillResult && (skillResult.is_error || !designPath ||
    !systemText.includes(`<host_design>\n${JSON.stringify({ designPath })}\n</host_design>`))) {
    return { text: 'Mock 绘图需要宿主在会话指令中提供当前设计文件路径。' }
  }
  if (explicitDesign && !currentDesignPath && (!designPath || !drawingSkill.includes(JSON.stringify({ designPath })))) {
    return { text: 'Mock 绘图需要宿主在 Skill 参数中提供当前设计文件路径。' }
  }
  if ((fileStage === 'context' || (!contextPath && explicitDesign)) && drawingRequest.includes(mockDrawingClarificationPrompt)) {
    return { tool: drawingTool(mockDesignQuestionToolIdPrefix, 'AskUserQuestion', { questions: [{
      header: '派单方式',
      question: '报修信息完整后，应该直接派单还是先确认？',
      multiSelect: false,
      options: [
        { label: mockDrawingClarificationAnswer, description: '信息完整后直接派单' },
        { label: '稍后确定', description: '暂缓设计，等确认派单方式后再继续' },
      ],
    }] }) }
  }
  if (questionResult) {
    const answer = JSON.stringify(questionResult.content ?? '')
    if (questionResult.is_error || !answer.includes(changeGoal ? mockDrawingGoalChoice : mockDrawingClarificationAnswer)) {
      const cancelled = changeGoal && answer.includes(mockDrawingCancelChoice)
      return { text: cancelled ? '已取消本次变更。' : '确定派单方式后再继续生成设计。' }
    }
  }
  if (probeProjectRoot && currentDesignPath && drawingRequest.includes(mockDrawingToolProbePrompt)) {
    const probe = fileStage === 'context' ? nextDrawingToolProbe(probeProjectRoot(), tools, undefined, undefined)
      : nextDrawingToolProbe(probeProjectRoot(), tools, fileStage, fileResult)
    if (!probe.tool) return { text: probe.text }
    const { name, input } = probe.tool
    return { tool: drawingTool(`${mockDesignFileToolIdPrefix}probe-${name}_`, name, input) }
  }
  if (submitted) return
  if (currentDesignPath) {
    if (fileResult?.is_error) return {}
    if (fileStage === 'context' || (!fileResult && !(changeGoal && questionResult))) {
      return { tool: drawingTool(mockDesignFileToolIdPrefix + 'current_', 'Read', { file_path: currentDesignPath }) }
    }
    const version = JSON.parse(readDesignJson(currentDesignPath) ?? 'null') as ProjectDesignVersion
    if (!changeGoal) {
      const data = mockDrawingResult(version, drawingRequest.includes(mockDrawingEditPrompt))
      if (drawingRequest.includes(mockDrawingFollowupPrompt)) {
        data.design.workflow.nodes.find(node => node.id === 'collect')!.data.label = mockDrawingFollowupLabel
      }
      return { tool: drawingTool(mockDesignToolIdPrefix, 'submit_result', { data }) }
    }
    const { result, proposal } = mockDrawingGoalChange(version)
    if (fileStage === 'current') {
      return { tool: drawingTool(mockDesignFileToolIdPrefix + 'proposal_', 'Write', {
        file_path: proposalPath, content: JSON.stringify(proposal),
      }) }
    }
    if (fileStage === 'proposal') {
      return { tool: drawingTool(mockDesignQuestionToolIdPrefix, 'AskUserQuestion', { questions: [{
        question: proposal.question, header: '派单目标', multiSelect: false,
        options: proposal.options.map(({ label }) => ({ label, description: label })),
      }] }) }
    }
    return { tool: drawingTool(mockDesignToolIdPrefix, 'submit_result', { data: result }) }
  }

  // 独立文件交付保留 Read、写入、回读、登记的顺序。
  if (designPath && (explicitDesign || skillResult || questionResult || fileResult)) {
    if (fileResult?.is_error && !(fileStage === 'read' && !lstatSync(designPath, { throwIfNoEntry: false }))) {
      return { text: '应用设计文件操作失败。' }
    }
    const progressText = '正在处理工作区设计文件。'
    if (fileStage === 'read') {
      return { text: progressText, tool: drawingTool(mockDesignFileToolIdPrefix + 'write_', 'Write', {
        file_path: designPath, content: JSON.stringify(mockAppDesign),
      }) }
    }
    if (fileStage === 'edit-read') {
      return { text: progressText, tool: drawingTool(mockDesignFileToolIdPrefix + 'edit_', 'Edit', {
        file_path: designPath, old_string: '"label":"分派维修工单"', new_string: `"label":"${mockDrawingEditLabel}"`,
      }) }
    }
    if (fileStage === 'verify') {
      return { text: progressText, tool: drawingTool(mockDesignToolIdPrefix, 'submit_result', {
        files: [{ path: designPath, name: 'app-design.json', mimeType: 'application/json' }],
      }) }
    }
    const readStage = fileStage === 'write' || fileStage === 'edit' ? 'verify'
      : text.includes(mockDrawingEditPrompt) ? 'edit-read' : 'read'
    return { text: progressText, tool: drawingTool(mockDesignFileToolIdPrefix + readStage + '_', 'Read', { file_path: designPath }) }
  }
  const design = tools?.some(tool => tool.name === 'submit_result') ? mockDiagramResult(text) : undefined
  if (design) {
    return { text: `正在整理「${design.title}」的流程和技能。`, tool: drawingTool(mockDesignToolIdPrefix, 'submit_result', { data: design }) }
  }
}

export function mockDrawingResult(version: ProjectDesignVersion, edit: boolean) {
  const goal = {
    id: 'dispatch-complete', source: '报修信息完整后自动派单', condition: '报修信息完整',
    acceptance: '结束前经过派单任务',
  }
  const design = structuredClone(version.design ?? mockAppDesign)
  const review = structuredClone(version.review.length ? version.review : [
    { goalId: goal.id, status: 'met', note: '信息完整出口通往派单任务', workflowNodeIds: ['dispatch'],
      mustVisit: { nodeId: 'dispatch', afterEdgeIds: ['yes'] } },
  ])
  if (edit) {
    design.workflow.nodes.find(node => node.id === 'dispatch')!.data.label = mockDrawingEditLabel
    const edge = design.workflow.edges.find(edge => edge.id === 'yes')!
    edge.id = 'ready-for-dispatch'
    review[0].mustVisit = { nodeId: 'dispatch', afterEdgeIds: [edge.id] }
  }
  return {
    kind: 'app-design-result', baseRevision: version.revision, design,
    goals: version.goals.length ? version.goals : [goal], review,
  }
}

/** 为 Electron 冒烟提供选项提议和正式成果，验证回执所授权的目标修改。 */
function mockDrawingGoalChange(version: ProjectDesignVersion) {
  const result = mockDrawingResult(version, false)
  const current = result.goals[0]
  const goal = { ...current, source: mockDrawingGoalPrompt, acceptance: '值班员确认后派单' }
  const { workflow } = result.design
  const before = workflow.nodes.find(node => node.id === 'dispatch')!
  workflow.nodes.push({
    id: 'operator-review', position: { x: before.position.x - 260, y: before.position.y },
    data: { kind: 'task', label: mockDrawingGoalChoice },
  })
  const branch = workflow.edges.find(edge => edge.id === result.review[0].mustVisit?.afterEdgeIds?.[0])!
  branch.target = 'operator-review'
  workflow.edges.push({ id: 'confirmed', source: 'operator-review', target: 'dispatch' })
  result.goals = [goal]
  result.review = [{
    goalId: goal.id, status: 'met', note: '完整报修先由值班员确认，再到达派单任务',
    workflowNodeIds: ['operator-review', 'dispatch'], mustVisit: { nodeId: 'dispatch', afterEdgeIds: [branch.id] },
  }]
  const proposal = { baseRevision: version.revision, question: mockDrawingGoalQuestion, options: [
    { label: mockDrawingGoalChoice, changes: [{ goalId: goal.id, after: goal }] },
    { label: mockDrawingCancelChoice, changes: [] },
  ] }
  return { result, proposal }
}

const mockAppDesignRevision: AppDesign = {
  ...mockAppDesign,
  workflow: {
    ...mockAppDesign.workflow,
    edges: [
      ...mockAppDesign.workflow.edges.filter(edge => edge.id !== 'finish'),
      { id: 'record', source: 'dispatch', target: 'record-result' },
      { id: 'finish', source: 'record-result', target: 'end' },
    ],
    nodes: [
      ...mockAppDesign.workflow.nodes.map(node => node.id === 'end' ? { ...node, position: { x: 0, y: 550 } } : node),
      { id: 'record-result', position: { x: 0, y: 440 }, data: { label: '记录派单结果', kind: 'task' } },
    ],
  },
}

const mockInvalidAppDesign: AppDesign = {
  ...mockAppDesignRevision,
  workflow: {
    ...mockAppDesignRevision.workflow,
    edges: mockAppDesignRevision.workflow.edges.map(edge => edge.id === 'finish' ? { ...edge, target: 'missing' } : edge),
  },
}

export const mockCatalogDesignPrompt = '设计巡检应用。用无人机定点观测，再做红外测温。请直接给两张图的 React Flow JSON。'

const mockCatalogDesign: AppDesign = {
  kind: 'app-design',
  title: '观测与温度巡检',
  schemaVersion: 2,
  workflow: {
    edges: [
      { id: 'start-observe', source: 'start', target: 'observe' },
      { id: 'observe-measure', source: 'observe', target: 'measure' },
      { id: 'measure-end', source: 'measure', target: 'end' },
    ],
    viewport,
    nodes: [
      { id: 'start', position: { x: 0, y: 0 }, data: { label: '开始巡检', kind: 'start' } },
      {
        id: 'observe', position: { x: 0, y: 110 },
        data: { label: '观测型无人机（候选） · 定点观测', kind: 'task', skillIds: ['UAV-OBSERVE.composite.stationary-observation'], module: 'example-observation' },
      },
      {
        id: 'measure', position: { x: 0, y: 220 },
        data: { label: '能力缺失 · 红外测温', kind: 'task', skillIds: ['temperature-measurement'] },
      },
      { id: 'end', position: { x: 0, y: 330 }, data: { label: '结束巡检', kind: 'end' } },
    ],
  },
  systemDesign: {
    edges: [
      { id: 'observe-skill', source: 'inspection', target: 'UAV-OBSERVE.composite.stationary-observation' },
      { id: 'measure-skill', source: 'inspection', target: 'temperature-measurement' },
      { id: 'takeoff', source: 'UAV-OBSERVE.composite.stationary-observation', target: 'UAV-OBSERVE.basic.takeoff' },
      { id: 'hover', source: 'UAV-OBSERVE.composite.stationary-observation', target: 'UAV-OBSERVE.basic.hover' },
      { id: 'thermal-sensor', source: 'temperature-measurement', target: 'gap.thermal-sensor' },
      { id: 'direct-takeoff', source: 'inspection', target: 'UAV-OBSERVE.basic.takeoff' },
    ],
    viewport,
    nodes: [
      { id: 'inspection', position: { x: 220, y: 0 }, data: { label: '能力缺失 · 观测与温度巡检', level: 'business' } },
      {
        id: 'UAV-OBSERVE.composite.stationary-observation', position: { x: 0, y: 110 },
        data: {
          label: '定点观测', level: 'composite', module: 'example-observation',
          skillId: 'UAV-OBSERVE.composite.stationary-observation', deviceId: 'example-observation', modelId: 'UAV-OBSERVE',
          declaredAvailability: 'available', effectiveAvailability: 'unavailable', blocked: true,
        },
      },
      { id: 'temperature-measurement', position: { x: 440, y: 110 }, data: { label: '能力缺失 · 测量巡检点温度', level: 'composite' } },
      { id: 'UAV-OBSERVE.basic.takeoff', position: { x: 0, y: 220 }, data: { label: '起飞', level: 'basic', module: 'example-observation' } },
      { id: 'UAV-OBSERVE.basic.hover', position: { x: 220, y: 220 }, data: { label: '悬停', level: 'basic', module: 'example-observation' } },
      {
        id: 'gap.thermal-sensor', position: { x: 440, y: 220 },
        data: { label: '能力缺失 · 红外测温传感', level: 'basic', capabilityGap: '目录未提供支持红外测温的硬件或技能。', module: 'example-observation' },
      },
    ],
  },
}

export const mockDrawingFollowupLabel = '收集报修信息并附现场照片'
export const mockDrawingFollowupPrompt = '把信息采集步骤改为' + mockDrawingFollowupLabel + '。'
export const mockAssistantDrawingPrompt = '用绘图技能生成园区报修派单双图'

function mockDiagramResult(text: string): AppDesign | undefined {
  switch (text) {
    case mockAppDesignRevisionPrompt: return mockAppDesignRevision
    case mockInvalidAppDesignPrompt: return mockInvalidAppDesign
    case mockCatalogDesignPrompt: return mockCatalogDesign
    default: return text.includes(`<invoked_skill name="${APP_DESIGN_SKILL}"`) ? mockAppDesign : undefined
  }
}
