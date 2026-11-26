import { z } from 'zod'

export const APP_DESIGN_SKILL = 'app-diagram-authoring'

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
const label = z.string().trim().min(1)
const workflowNode = z.object({
  id,
  kind: z.enum(['start', 'task', 'decision', 'end']),
  label,
  skillIds: z.array(id).optional(),
}).strict()
const workflowEdge = z.object({ id, source: id, target: id, condition: label.optional() }).strict()
const skillLevel = z.enum(['business', 'composite', 'basic'])
const skillNode = z.object({
  id,
  label,
  level: skillLevel,
  componentSkillIds: z.array(id).nullable(),
}).strict()

export const skillLevels = ['business', 'composite', 'basic'] as const

const appDesignSchema = z.object({
  kind: z.literal('app-design'),
  schemaVersion: z.literal(1),
  title: label,
  workflow: z.object({ nodes: z.array(workflowNode).min(2), edges: z.array(workflowEdge).min(1) }).strict(),
  systemDesign: z.object({ skills: z.array(skillNode).min(1) }).strict(),
}).strict()

export type AppDesign = z.infer<typeof appDesignSchema>
export type DiagramView = 'workflow' | 'systemDesign'
export type WorkflowNodeKind = AppDesign['workflow']['nodes'][number]['kind']
export type SkillLevel = AppDesign['systemDesign']['skills'][number]['level']

function indexById<T extends { id: string }>(items: T[], field: string): Map<string, T> {
  const indexed = new Map(items.map(item => [item.id, item]))
  if (indexed.size !== items.length) throw new Error(`${field} 中存在重复 ID`)
  return indexed
}

function validateWorkflow(workflow: AppDesign['workflow'], skills: Map<string, unknown>): void {
  const { nodes, edges } = workflow
  const indexedNodes = indexById(nodes, 'workflow.nodes')
  indexById(edges, 'workflow.edges')
  const starts = nodes.filter(node => node.kind === 'start')
  if (starts.length !== 1 || !nodes.some(node => node.kind === 'end')) {
    throw new Error('流程需要一个开始节点和至少一个结束节点')
  }

  const outgoing = new Map<string, typeof edges>()
  const incoming = new Map<string, string[]>()
  for (const edge of edges) {
    const source = indexedNodes.get(edge.source)
    const target = indexedNodes.get(edge.target)
    if (!source || !target) throw new Error(`流程边 ${edge.id} 引用了不存在的节点`)
    if (source.kind === 'end' || target.kind === 'start') throw new Error(`流程边 ${edge.id} 的方向无效`)
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge])
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source])
  }

  for (const node of nodes) {
    for (const skillId of node.skillIds ?? []) {
      if (!skills.has(skillId)) throw new Error(`流程节点 ${node.id} 引用了不存在的技能 ${skillId}`)
    }
    const branches = outgoing.get(node.id) ?? []
    if (node.kind !== 'decision') continue
    const conditions = branches.map(edge => edge.condition)
    if (conditions.length < 2 || conditions.some(condition => !condition) || new Set(conditions).size !== conditions.length) {
      throw new Error(`判断节点 ${node.id} 需要至少两条条件不同的出边`)
    }
  }

  const reachable = (initial: string[], next: (nodeId: string) => string[]): number => {
    const visited = new Set<string>()
    const queue = [...initial]
    for (const nodeId of queue) {
      if (visited.has(nodeId)) continue
      visited.add(nodeId)
      queue.push(...next(nodeId))
    }
    return visited.size
  }
  const fromStart = reachable([starts[0].id], nodeId => (outgoing.get(nodeId) ?? []).map(edge => edge.target))
  const ends = nodes.filter(node => node.kind === 'end').map(node => node.id)
  const toEnd = reachable(ends, nodeId => incoming.get(nodeId) ?? [])
  if (fromStart !== nodes.length || toEnd !== nodes.length) {
    throw new Error('每个流程节点均需从开始节点可达，并存在通往结束节点的路径')
  }
}

function withSharedWorkflowEnd(workflow: AppDesign['workflow']): AppDesign['workflow'] {
  const { nodes, edges } = workflow
  const ends = nodes.filter(node => node.kind === 'end')
  if (ends.length === 1) return workflow

  const usedIds = new Set([...nodes, ...edges].map(item => item.id))
  const uniqueId = (base: string) => {
    let candidate = base
    for (let suffix = 2; usedIds.has(candidate); suffix++) candidate = `${base}-${suffix}`
    usedIds.add(candidate)
    return candidate
  }
  const endId = uniqueId('workflow-end')
  return {
    // Keep each branch's last step and its existing references when older designs have multiple ends.
    nodes: [...nodes.map(node => node.kind === 'end' ? { ...node, kind: 'task' as const } : node),
      { id: endId, kind: 'end', label: '流程结束' }],
    edges: [...edges, ...ends.map(node => ({
      id: uniqueId(`${node.id}-to-${endId}`), source: node.id, target: endId,
    }))],
  }
}

export function parseAppDesign(data: unknown): AppDesign {
  const parsed = appDesignSchema.safeParse(data)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`${issue.path.join('.') || 'data'}: ${issue.message}`)
  }
  const design = parsed.data
  const skills = indexById(design.systemDesign.skills, 'systemDesign.skills')
  for (const skill of skills.values()) {
    const components = skill.componentSkillIds
    if (skill.level === 'basic') {
      if (components?.length !== 0) throw new Error(`基础技能 ${skill.id} 的 componentSkillIds 应为空数组`)
      continue
    }
    if (components === null) continue
    if (components.length === 0 || new Set(components).size !== components.length) {
      throw new Error(`技能 ${skill.id} 的组成需填写唯一的技能 ID，或使用 null 表示未知`)
    }
    const nextLevel = skillLevels[skillLevels.indexOf(skill.level) + 1]
    if (components.some(component => skills.get(component)?.level !== nextLevel)) {
      throw new Error(`技能 ${skill.id} 的组成关系需引用已有的下一层技能`)
    }
  }
  validateWorkflow(design.workflow, skills)
  return { ...design, workflow: withSharedWorkflowEnd(design.workflow) }
}
