import { z } from 'zod'
import type { DiagramSkillRestrictions } from './diagram-availability'

export const APP_DESIGN_SKILL = 'app-diagram-authoring'
export const skillLevels = ['business', 'composite', 'basic'] as const

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
const label = z.string().trim().min(1)
const workflowData = z.object({
  label,
  kind: z.enum(['start', 'task', 'decision', 'end']),
  skillIds: z.array(id).optional(),
  module: label.optional(),
}).strict()
const skillData = z.object({
  label,
  level: z.enum(skillLevels),
  capabilityGap: label.optional(),
  module: label.optional(),
}).strict()

const position = z.object({ x: z.number().finite(), y: z.number().finite() }).strict()
const node = z.object({ id, type: z.enum(['default', 'input', 'output']).optional(), position }).strict()
const edge = z.object({
  id: label,
  source: id,
  target: id,
  label: label.optional(),
  type: z.enum(['default', 'straight', 'step', 'smoothstep', 'simplebezier']).optional(),
}).strict()
const flow = z.object({
  edges: z.array(edge),
  viewport: position.extend({ zoom: z.number().finite().positive() }),
}).strict()
const envelope = { kind: z.literal('app-design'), title: label }

const appDesignSchema = z.object({
  ...envelope,
  schemaVersion: z.literal(2),
  workflow: flow.extend({ nodes: z.array(node.extend({ data: workflowData.passthrough() })).min(2), edges: z.array(edge).min(1) }),
  systemDesign: flow.extend({ nodes: z.array(node.extend({ data: skillData.passthrough() })).min(1) }),
}).strict()

const legacyLayout = flow.extend({ nodes: z.array(node.extend({ data: z.object({ label }).strict() })) })
const legacyDesignSchema = z.object({
  ...envelope,
  schemaVersion: z.literal(1),
  workflow: z.object({
    nodes: z.array(workflowData.extend({ id })).min(2),
    edges: z.array(z.object({ id, source: id, target: id, condition: label.optional() }).strict()).min(1),
  }).strict(),
  systemDesign: z.object({ skills: z.array(skillData.extend({ id, componentSkillIds: z.array(id).nullable() })).min(1) }).strict(),
  reactFlow: z.object({ workflow: legacyLayout, systemDesign: legacyLayout }).strict().optional(),
}).strict()

export type AppDesign = z.infer<typeof appDesignSchema>
type LegacyAppDesign = z.infer<typeof legacyDesignSchema>
type Workflow = AppDesign['workflow']
type SystemDesign = AppDesign['systemDesign']
export type DiagramView = 'workflow' | 'systemDesign'
export type WorkflowNodeKind = Workflow['nodes'][number]['data']['kind']
export type SkillLevel = SystemDesign['nodes'][number]['data']['level']

const missingPrefix = '能力缺失 · '
const missingSuffixPattern = /\s*(?:[（(]\s*能力缺失\s*[)）]|[-—·]\s*能力缺失)\s*$/

export function capabilityLabel(label: string, capabilityGap?: string): string {
  const withoutPrefix = label.startsWith(missingPrefix) ? label.slice(missingPrefix.length) || label : label
  const title = capabilityGap ? withoutPrefix.replace(missingSuffixPattern, '').trim() || withoutPrefix : withoutPrefix
  return capabilityGap ? missingPrefix + title : title
}

export function firstCapabilityGap(gaps: ReadonlyMap<string, string>, skillIds: readonly string[] = []): string | undefined {
  for (const skillId of skillIds) {
    const reason = gaps.get(skillId)
    if (reason) return reason
  }
}

export function resolveCapabilityGaps(
  { nodes, edges }: SystemDesign, restrictions: DiagramSkillRestrictions = {},
): Map<string, string> {
  const components = new Map<string, string[]>()
  for (const { source, target } of edges) {
    const items = components.get(source)
    if (items) items.push(target)
    else components.set(source, [target])
  }
  const gaps = new Map<string, string>()
  for (const level of ['basic', 'composite', 'business'] as const) {
    for (const { id, data } of nodes) {
      if (data.level !== level) continue
      const restriction = Object.hasOwn(restrictions, id) ? restrictions[id] : undefined
      const reason = data.capabilityGap ?? (restriction === 'unavailable' ? '清单标注该技能不可用' : undefined)
        ?? firstCapabilityGap(gaps, components.get(id)) ?? (restriction === 'blocked' ? '清单中的必需依赖技能缺失' : undefined)
      if (reason) gaps.set(id, reason)
    }
  }
  return gaps
}

function indexById<T extends { id: string }>(items: T[], field: string): Map<string, T> {
  const indexed = new Map(items.map(item => [item.id, item]))
  if (indexed.size !== items.length) throw new Error(`${field} 中存在重复 ID`)
  return indexed
}

function validateSystemDesign({ nodes, edges }: SystemDesign): Set<string> {
  const skills = indexById(nodes, 'systemDesign.nodes')
  indexById(edges, 'systemDesign.edges')
  const relations = new Set<string>()
  for (const { id, source, target } of edges) {
    const parent = skills.get(source)
    const child = skills.get(target)
    if (!parent || !child) throw new Error(`概要图连线 ${id} 引用了不存在的技能`)
    if (skillLevels.indexOf(child.data.level) <= skillLevels.indexOf(parent.data.level)) {
      throw new Error(
        `概要图连线 ${id}（${source} [${parent.data.level}] -> ${target} [${child.data.level}]）须从上层技能指向下层依赖技能（仅允许 business -> composite/basic 或 composite -> basic，父技能作为 source、被依赖项作为 target）`,
      )
    }
    if (parent.type === 'output' || child.type === 'input') {
      throw new Error(`概要图连线 ${id} 的端点缺少对应的连接口`)
    }
    const relation = `${source}:${target}`
    if (relations.has(relation)) throw new Error(`概要图连线 ${id} 重复表达同一组成关系`)
    relations.add(relation)
  }
  return new Set(skills.keys())
}

function validateWorkflow({ nodes, edges }: Workflow, skills: ReadonlySet<string>): void {
  const indexedNodes = indexById(nodes, 'workflow.nodes')
  indexById(edges, 'workflow.edges')
  const starts = nodes.filter(node => node.data.kind === 'start')
  const ends = nodes.filter(node => node.data.kind === 'end')
  if (starts.length !== 1 || ends.length !== 1) {
    throw new Error('流程需要一个开始节点和一个结束节点：开始与结束节点不可删除，也不可与普通业务节点合并或伪装替代；若用户要求删除开始或结束节点，请勿发提问卡或调用 submit_result，直接用正文说明规范要求保留开始与结束节点')
  }

  const outgoing = new Map<string, typeof edges>()
  const incoming = new Map<string, string[]>()
  for (const edge of edges) {
    const source = indexedNodes.get(edge.source)
    const target = indexedNodes.get(edge.target)
    if (!source || !target) throw new Error(`流程边 ${edge.id} 引用了不存在的节点`)
    if (source.data.kind === 'end' || target.data.kind === 'start' || source.type === 'output' || target.type === 'input') {
      throw new Error(`流程边 ${edge.id} 的方向无效`)
    }
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge])
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source])
  }

  for (const node of nodes) {
    for (const skillId of node.data.skillIds ?? []) {
      if (!skills.has(skillId)) throw new Error(`流程节点 ${node.id} 引用了不存在的技能 ${skillId}`)
    }
    if (node.data.kind !== 'decision') continue
    const conditions = (outgoing.get(node.id) ?? []).map(edge => edge.label)
    if (conditions.length < 2 || conditions.some(condition => !condition) || new Set(conditions).size !== conditions.length) {
      throw new Error(`判断节点 ${node.id} 需要至少两条条件不同的出边`)
    }
  }

  const reachable = (startId: string, next: (nodeId: string) => string[]): Set<string> => {
    const visited = new Set<string>()
    const queue = [startId]
    for (const nodeId of queue) {
      if (visited.has(nodeId)) continue
      visited.add(nodeId)
      queue.push(...next(nodeId))
    }
    return visited
  }
  const fromStart = reachable(starts[0].id, nodeId => (outgoing.get(nodeId) ?? []).map(edge => edge.target))
  const toEnd = reachable(ends[0].id, nodeId => incoming.get(nodeId) ?? [])
  if (fromStart.size !== nodes.length || toEnd.size !== nodes.length) {
    const details = [
      ['从开始节点不可达', fromStart],
      ['无法通往结束节点', toEnd],
    ] as const
    const messages = details.flatMap(([reason, seen]) => {
      const missing = nodes.filter(node => !seen.has(node.id))
      return missing.length ? [`${reason}：${missing.slice(0, 8).map(node => node.id).join('、')}${missing.length > 8 ? ' 等' : ''}`] : []
    })
    throw new Error(`流程节点连接不完整。${messages.join('。')}`)
  }
}

function withSharedWorkflowEnd(workflow: Workflow): Workflow {
  const { nodes, edges } = workflow
  const ends = nodes.filter(node => node.data.kind === 'end')
  if (ends.length <= 1) return workflow

  const usedIds = new Set([...nodes, ...edges].map(item => item.id))
  const uniqueId = (base: string) => {
    let candidate = base
    for (let suffix = 2; usedIds.has(candidate); suffix++) candidate = `${base}-${suffix}`
    usedIds.add(candidate)
    return candidate
  }
  const endId = uniqueId('workflow-end')
  const endY = nodes.reduce((max, node) => Math.max(max, node.position.y), 0) + 110
  return {
    ...workflow,
    nodes: [...nodes.map(node => node.data.kind === 'end' ? { ...node, data: { ...node.data, kind: 'task' as const } } : node),
      { id: endId, position: { x: 0, y: endY },
        data: { kind: 'end', label: '流程结束' } }],
    edges: [...edges, ...ends.map(node => ({
      id: uniqueId(`${node.id}-to-${endId}`), source: node.id, target: endId,
    }))],
  }
}

function convertLegacyDesign(design: LegacyAppDesign): AppDesign {
  const { workflow, systemDesign, reactFlow } = design
  const defaultViewport = { x: 0, y: 0, zoom: 1 }
  const workflowPositions = new Map(reactFlow?.workflow.nodes.map(node => [node.id, node.position]))
  const skillPositions = new Map(reactFlow?.systemDesign.nodes.map(node => [node.id, node.position]))
  const nextColumn = { business: 0, composite: 0, basic: 0 }
  const skillEdges: SystemDesign['edges'] = []
  const skillNodes = systemDesign.skills.map(({ id, componentSkillIds, ...data }): SystemDesign['nodes'][number] => {
    if (data.level === 'basic' ? componentSkillIds?.length !== 0 : componentSkillIds?.length === 0) {
      throw new Error(`历史技能 ${id} 的组成关系无效`)
    }
    for (const target of componentSkillIds ?? []) {
      skillEdges.push({ id: `${id}:${target}`, source: id, target })
    }
    const position = skillPositions.get(id) ?? { x: nextColumn[data.level] * 240, y: skillLevels.indexOf(data.level) * 110 }
    nextColumn[data.level]++
    return { id, position, data }
  })
  return {
    kind: 'app-design',
    schemaVersion: 2,
    title: design.title,
    workflow: withSharedWorkflowEnd({
      nodes: workflow.nodes.map(({ id, ...data }, index) => ({
        id, position: workflowPositions.get(id) ?? { x: 0, y: index * 110 }, data,
      })),
      edges: workflow.edges.map(({ condition, ...item }) => condition ? { ...item, label: condition } : item),
      viewport: reactFlow?.workflow.viewport ?? defaultViewport,
    }),
    systemDesign: { nodes: skillNodes, edges: skillEdges, viewport: reactFlow?.systemDesign.viewport ?? defaultViewport },
  }
}

function parseSchema<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  throw new Error(`${issue.path.join('.') || 'data'}: ${issue.message}`)
}

export function parseAppDesign(data: unknown): AppDesign {
  const design = data && typeof data === 'object' && 'schemaVersion' in data && data.schemaVersion === 1
    ? convertLegacyDesign(parseSchema(legacyDesignSchema, data))
    : parseSchema(appDesignSchema, data)
  const skills = validateSystemDesign(design.systemDesign)
  validateWorkflow(design.workflow, skills)
  const gaps = resolveCapabilityGaps(design.systemDesign)
  for (const node of design.workflow.nodes) {
    node.data.label = capabilityLabel(node.data.label, firstCapabilityGap(gaps, node.data.skillIds))
  }
  for (const node of design.systemDesign.nodes) {
    node.data.label = capabilityLabel(node.data.label, gaps.get(node.id))
  }
  return design
}

export function orderWorkflowNodeIds(graph: {
  nodes: readonly { id: string; kind: WorkflowNodeKind | SkillLevel }[]
  edges: readonly { source: string; target: string }[]
}): string[] {
  const start = graph.nodes.find(node => node.kind === 'start')
  const end = graph.nodes.find(node => node.kind === 'end')
  if (!start) return graph.nodes.map(node => node.id)
  const outgoing = new Map<string, string[]>(graph.nodes.map(node => [node.id, []]))
  for (const edge of graph.edges) {
    outgoing.get(edge.source)?.push(edge.target)
  }

  const bfsDist = new Map<string, number>([[start.id, 0]])
  const queue = [start.id]
  for (const id of queue) {
    const dist = bfsDist.get(id)!
    for (const target of outgoing.get(id) ?? []) {
      if (!bfsDist.has(target)) {
        bfsDist.set(target, dist + 1)
        queue.push(target)
      }
    }
  }

  const active = new Set(graph.nodes.map(node => node.id).filter(id => id !== end?.id))
  const ordered: string[] = []
  while (active.size > 0) {
    const indegree = new Map<string, number>([...active].map(id => [id, 0]))
    for (const id of active) {
      for (const target of outgoing.get(id) ?? []) {
        if (target !== id && active.has(target)) {
          indegree.set(target, (indegree.get(target) ?? 0) + 1)
        }
      }
    }
    let ready = [...active].filter(id => indegree.get(id) === 0)
    if (ready.length === 0) {
      const minDist = Math.min(...[...active].map(id => bfsDist.get(id) ?? Number.MAX_SAFE_INTEGER))
      const minDistNodes = [...active].filter(id => (bfsDist.get(id) ?? Number.MAX_SAFE_INTEGER) === minDist)
      const minDistSet = new Set(minDistNodes)
      const internalIndegree = new Map<string, number>(minDistNodes.map(id => [id, 0]))
      for (const id of minDistNodes) {
        for (const target of outgoing.get(id) ?? []) {
          if (target !== id && minDistSet.has(target)) {
            internalIndegree.set(target, (internalIndegree.get(target) ?? 0) + 1)
          }
        }
      }
      const entryNodes = minDistNodes.filter(id => (internalIndegree.get(id) ?? 0) === 0)
      ready = entryNodes.length > 0 ? entryNodes : [minDistNodes[0]]
    }
    ready.sort((a, b) => (bfsDist.get(a) ?? Number.MAX_SAFE_INTEGER) - (bfsDist.get(b) ?? Number.MAX_SAFE_INTEGER))
    for (const id of ready) {
      active.delete(id)
      ordered.push(id)
    }
  }
  if (end) ordered.push(end.id)
  return ordered
}
