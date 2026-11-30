import { APP_DESIGN_SKILL, type AppDesign } from './app-design'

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
        data: { label: '能力缺失 · 红外测温传感', level: 'basic', capabilityGap: '目录未提供支持红外测温的硬件或技能。' },
      },
    ],
  },
}

export function mockDiagramResult(text: string): AppDesign | undefined {
  switch (text) {
    case mockAppDesignRevisionPrompt: return mockAppDesignRevision
    case mockInvalidAppDesignPrompt: return mockInvalidAppDesign
    case mockCatalogDesignPrompt: return mockCatalogDesign
    default: return text.includes(`<invoked_skill name="${APP_DESIGN_SKILL}"`) ? mockAppDesign : undefined
  }
}
