import type { AppDesign } from './app-design'

export const mockAppDesign: AppDesign = {
  kind: 'app-design',
  schemaVersion: 1,
  title: '报修派单应用',
  workflow: {
    nodes: [
      { id: 'start', kind: 'start', label: '收到报修请求' },
      { id: 'collect', kind: 'task', label: '收集报修信息', skillIds: ['repair-intake'] },
      { id: 'complete', kind: 'decision', label: '信息是否完整？' },
      { id: 'dispatch', kind: 'task', label: '分派维修工单', skillIds: ['dispatch'] },
      { id: 'supplement', kind: 'task', label: '请申请人补充设备位置、故障现象和联系方式' },
      { id: 'end', kind: 'end', label: '通知申请人派单结果' },
    ],
    edges: [
      { id: 'receive', source: 'start', target: 'collect' },
      { id: 'validate', source: 'collect', target: 'complete' },
      { id: 'yes', source: 'complete', target: 'dispatch', condition: '完整' },
      { id: 'no', source: 'complete', target: 'supplement', condition: '需要补充' },
      { id: 'retry', source: 'supplement', target: 'collect' },
      { id: 'finish', source: 'dispatch', target: 'end' },
    ],
  },
  systemDesign: {
    skills: [
      { id: 'repair-intake', label: '受理报修', level: 'business', componentSkillIds: ['collect-fields'] },
      { id: 'dispatch', label: '分派工单', level: 'business', componentSkillIds: ['pick-team'] },
      { id: 'collect-fields', label: '核对报修单', level: 'composite', componentSkillIds: ['read-record', 'check-fields'] },
      { id: 'pick-team', label: '匹配维修团队', level: 'composite', componentSkillIds: ['read-record', 'find-team'] },
      { id: 'read-record', label: '读取表单', level: 'basic', componentSkillIds: [] },
      { id: 'check-fields', label: '检查必填项', level: 'basic', componentSkillIds: [] },
      { id: 'find-team', label: '查询团队名录', level: 'basic', componentSkillIds: [] },
    ],
  },
}
