import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Background, BaseEdge, ControlButton, Controls, Handle, MarkerType, Position, ReactFlow,
  type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowJsonObject,
} from '@xyflow/react'
import ELK, { type ElkExtendedEdge, type ElkNode } from 'elkjs/lib/elk.bundled.js'
import { toSvg } from 'html-to-image'
import '@xyflow/react/dist/style.css'
import './diagram.css'
import {
  capabilityLabel, firstCapabilityGap, parseAppDesign, resolveCapabilityGaps, skillLevels,
  type AppDesign, type DiagramView, type SkillLevel, type WorkflowNodeKind,
} from './app-design'
import type { DiagramSkillRestrictions } from './diagram-availability'
import { DiagramDataView } from './diagram-data-view'
import type { StoredDiagram } from './result-history'

type Direction = 'DOWN' | 'RIGHT'
type DiagramKind = WorkflowNodeKind | SkillLevel
type SemanticNodeData = {
  label: string; kind: DiagramKind; restriction?: 'missing'; capabilityGap?: string; module?: string
}
type SemanticGraph = {
  nodes: (SemanticNodeData & { id: string })[]
  edges: AppDesign['workflow']['edges']
}
type DiagramNode = Node<SemanticNodeData & { direction: Direction; showModule?: boolean }, 'diagram'>
type ModuleFrame = Node<{ label: string }, 'module'>
type DiagramData = { spec: AppDesign; skillRestrictions: DiagramSkillRestrictions }
type RoutedEdge = Edge<{ path: string; labelX?: number; labelY?: number }, 'routed'>
type LaidOutGraph = {
  nodes: DiagramNode[]; frames: ModuleFrame[]; edges: RoutedEdge[]; nodeStyles: CSSProperties[]; width: number; height: number
}

const kindLabels: Record<DiagramKind, string> = {
  start: '开始', task: '任务', decision: '判断', end: '结束',
  business: '业务能力', composite: '组合能力', basic: '基础能力',
}
const elk = new ELK()
const namedModuleFrameStyle: CSSProperties = {
  boxSizing: 'border-box', border: '1.5px solid #93c5fd', borderRadius: 14,
  background: '#edf4fb',
  boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
  color: '#1e3a8a', font: '650 13.5px/20px system-ui, -apple-system, sans-serif', padding: '10px 16px',
  textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none',
}
const unnamedModuleFrameStyle: CSSProperties = {
  ...namedModuleFrameStyle,
  border: '1px dashed #cbd5e1',
  background: 'rgba(248, 250, 252, 0.65)',
  boxShadow: 'none',
}

function kindCaption(data: SemanticNodeData, showModule = false): string {
  const parts = [kindLabels[data.kind]]
  if (showModule && data.module) parts.push(data.module)
  if (data.capabilityGap) parts.push('能力缺失')
  return parts.join(' · ')
}

function DiagramNodeView({ data }: NodeProps<DiagramNode>) {
  const vertical = data.direction === 'DOWN'
  return (
    <div className="diagram-node" data-kind={data.kind} data-status={data.restriction}
      title={data.capabilityGap}>
      <Handle id="in" type="target" position={vertical ? Position.Top : Position.Left} />
      <div className="diagram-node-kind">{kindCaption(data, data.showModule)}</div>
      <div className="diagram-node-label">{data.label}</div>
      <Handle id="out" type="source" position={vertical ? Position.Bottom : Position.Right} />
    </div>
  )
}

function RoutedEdgeView({
  id, data, label, markerEnd, style, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius,
}: EdgeProps<RoutedEdge>) {
  if (!data) return null
  return (
    <BaseEdge id={id} path={data.path} label={label} markerEnd={markerEnd}
      labelX={data.labelX} labelY={data.labelY} labelShowBg style={style}
      labelStyle={labelStyle} labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding} labelBgBorderRadius={labelBgBorderRadius}
    />
  )
}

function ModuleFrameView({ data }: NodeProps<ModuleFrame>) {
  return <div className="diagram-module-title" data-module={data.label} title={data.label || undefined}>{data.label}</div>
}

const nodeTypes = { diagram: DiagramNodeView, module: ModuleFrameView }
const edgeTypes = { routed: RoutedEdgeView }

function workflowGraph(
  workflow: AppDesign['workflow'], gaps: ReadonlyMap<string, string>,
): SemanticGraph {
  return {
    nodes: workflow.nodes.map(({ id, data: { label, kind, skillIds, module } }) => {
      const capabilityGap = firstCapabilityGap(gaps, skillIds)
      return { id, label: capabilityLabel(label), kind, restriction: capabilityGap ? 'missing' : undefined, capabilityGap, module }
    }),
    edges: workflow.edges,
  }
}

function systemDesignGraph(
  design: AppDesign['systemDesign'], gaps: ReadonlyMap<string, string>,
): SemanticGraph {
  return {
    nodes: design.nodes.map(({ id, data: { label, level, module } }) => {
      const capabilityGap = gaps.get(id)
      const restriction = capabilityGap ? 'missing' : undefined
      return { id, label: capabilityLabel(label), kind: level, restriction, capabilityGap, module }
    }),
    edges: design.edges,
  }
}

function groupByModule(nodes: SemanticGraph['nodes']): Map<string, SemanticGraph['nodes']> {
  const groups = new Map<string, SemanticGraph['nodes']>()
  for (const node of nodes) {
    const name = node.module ?? ''
    const group = groups.get(name)
    if (group) group.push(node)
    else groups.set(name, [node])
  }
  return groups
}

/**
 * 基于从 start 出发的最短 BFS 距离配合 Kahn 拓扑剥离排列流程节点（end 置底）：
 * - 并行分支（如同时派出的无人机与地面车）具有相同 BFS 距离，保持同层并排，不被深度优先遍历拆散；
 * - 无环菱形汇合按真实拓扑先后排列，不误反转正向边；
 * - 遇到循环时仅在距 start 最近的环入口节点处破环，配合 MODEL_ORDER 只把真实回边向上/向左回指。
 */
function orderWorkflowNodeIds(graph: SemanticGraph): string[] {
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
      ready = [...active].filter(id => (bfsDist.get(id) ?? Number.MAX_SAFE_INTEGER) === minDist)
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

// Measure with the same DOM classes used in the graph, including label wrapping.
function measureGraph(graph: SemanticGraph, showModule: boolean) {
  const measure = document.createElement('div')
  measure.className = 'diagram-measure'
  const nodeElements = graph.nodes.map(node => {
    const element = document.createElement('div')
    element.className = 'diagram-node'
    element.dataset.kind = node.kind
    if (node.restriction) element.dataset.status = node.restriction
    const kind = document.createElement('div')
    kind.className = 'diagram-node-kind'
    kind.textContent = kindCaption(node, showModule)
    const label = document.createElement('div')
    label.className = 'diagram-node-label'
    label.textContent = node.label
    element.append(kind, label)
    measure.append(element)
    return element
  })
  const edgeElements = graph.edges.map(edge => {
    if (!edge.label) return undefined
    const element = document.createElement('span')
    element.className = 'diagram-edge-label'
    element.textContent = edge.label
    measure.append(element)
    return element
  })
  document.body.append(measure)
  try {
    return {
      nodes: nodeElements.map(element => ({ width: element.offsetWidth, height: element.offsetHeight })),
      nodeStyles: nodeElements.map(element => {
        const { backgroundColor, border, borderRadius, color, fontFamily, fontSize, fontWeight, lineHeight, padding } = getComputedStyle(element)
        return { backgroundColor, border, borderRadius, color, fontFamily, fontSize, fontWeight, lineHeight, padding }
      }),
      labels: edgeElements.map(element => element && {
        text: element.textContent ?? '', width: element.offsetWidth + 16, height: element.offsetHeight + 8,
        layoutOptions: { 'elk.edgeLabels.inline': 'true' },
      }),
    }
  } finally {
    measure.remove()
  }
}

function formatCoord(value: number): number {
  return Math.round(value * 10) / 10
}

function routePath(sections: NonNullable<ElkExtendedEdge['sections']>): string {
  return sections.map(({ startPoint, bendPoints, endPoint }) => {
    const raw = [startPoint, ...(bendPoints ?? []), endPoint]
    const points = raw.filter((pt, idx) => idx === 0 || Math.hypot(pt.x - raw[idx - 1].x, pt.y - raw[idx - 1].y) >= 0.5)
    if (points.length === 1) return `M${formatCoord(points[0].x)},${formatCoord(points[0].y)} L${formatCoord(points[0].x)},${formatCoord(points[0].y)}`
    if (points.length === 2) {
      return `M${formatCoord(points[0].x)},${formatCoord(points[0].y)} L${formatCoord(points[1].x)},${formatCoord(points[1].y)}`
    }
    const commands = [`M${formatCoord(points[0].x)},${formatCoord(points[0].y)}`]
    for (let i = 1; i < points.length - 1; i++) {
      const prev = points[i - 1]
      const curr = points[i]
      const next = points[i + 1]
      const dx1 = curr.x - prev.x
      const dy1 = curr.y - prev.y
      const len1 = Math.hypot(dx1, dy1)
      const dx2 = next.x - curr.x
      const dy2 = next.y - curr.y
      const len2 = Math.hypot(dx2, dy2)
      const radius = Math.min(8, len1 * 0.4, len2 * 0.4)
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2)
      if (radius < 1.5 || cross < 1e-2) {
        commands.push(`L${formatCoord(curr.x)},${formatCoord(curr.y)}`)
      } else {
        const enterX = formatCoord(curr.x - (dx1 / len1) * radius)
        const enterY = formatCoord(curr.y - (dy1 / len1) * radius)
        const exitX = formatCoord(curr.x + (dx2 / len2) * radius)
        const exitY = formatCoord(curr.y + (dy2 / len2) * radius)
        commands.push(`L${enterX},${enterY} Q${formatCoord(curr.x)},${formatCoord(curr.y)} ${exitX},${exitY}`)
      }
    }
    const last = points[points.length - 1]
    commands.push(`L${formatCoord(last.x)},${formatCoord(last.y)}`)
    return commands.join(' ')
  }).join(' ')
}

/**
 * 消除正交布局中上下/左右本已对齐的相邻节点之间因多端口偏移产生的微小 Z 字小折角（如 5~30px 横跳），
 * 在不越出两端节点圆角安全区、不与同侧兄弟箭头碰撞且走廊无遮挡时拉直为单一直线并居中标签。
 */
function straightenWorkflowMicroJogs(
  graph: SemanticGraph,
  positioned: ReadonlyMap<string, { placed: ElkNode; parentId?: string }>,
  routed: ReadonlyMap<string, ElkExtendedEdge>,
  vertical: boolean,
): void {
  type Box = { x: number; y: number; width: number; height: number; kind: DiagramKind; inDeg: number; outDeg: number }
  const inCount = new Map<string, number>()
  const outCount = new Map<string, number>()
  for (const edge of graph.edges) {
    outCount.set(edge.source, (outCount.get(edge.source) ?? 0) + 1)
    inCount.set(edge.target, (inCount.get(edge.target) ?? 0) + 1)
  }
  const boxes = new Map<string, Box>()
  for (const node of graph.nodes) {
    const placed = positioned.get(`node:${node.id}`)?.placed
    if (placed?.x === undefined || placed.y === undefined || !placed.width || !placed.height) return
    boxes.set(node.id, {
      x: placed.x, y: placed.y, width: placed.width, height: placed.height, kind: node.kind,
      inDeg: inCount.get(node.id) ?? 0, outDeg: outCount.get(node.id) ?? 0,
    })
  }

  const outPortPos = new Map<string, Map<string, number>>()
  const inPortPos = new Map<string, Map<string, number>>()
  for (const edge of graph.edges) {
    const sec = routed.get(`edge:${edge.id}`)?.sections?.[0]
    if (!sec) continue
    if (!outPortPos.has(edge.source)) outPortPos.set(edge.source, new Map())
    if (!inPortPos.has(edge.target)) inPortPos.set(edge.target, new Map())
    outPortPos.get(edge.source)!.set(edge.id, vertical ? sec.startPoint.x : sec.startPoint.y)
    inPortPos.get(edge.target)!.set(edge.id, vertical ? sec.endPoint.x : sec.endPoint.y)
  }

  const maxJog = vertical ? 34 : 20
  const minSiblingGap = vertical ? 20 : 14

  for (const edge of graph.edges) {
    const placedEdge = routed.get(`edge:${edge.id}`)
    const sec = placedEdge?.sections?.length === 1 ? placedEdge.sections[0] : undefined
    if (!sec || (sec.bendPoints?.length ?? 0) !== 2) continue

    const sCoord = vertical ? sec.startPoint.x : sec.startPoint.y
    const tCoord = vertical ? sec.endPoint.x : sec.endPoint.y
    const sMain = vertical ? sec.startPoint.y : sec.startPoint.x
    const tMain = vertical ? sec.endPoint.y : sec.endPoint.x
    const delta = Math.abs(sCoord - tCoord)
    if (tMain <= sMain + 4 || delta < 0.5 || delta > maxJog) continue

    const src = boxes.get(edge.source)!
    const tgt = boxes.get(edge.target)!
    const srcMargin = vertical ? (src.kind === 'start' || src.kind === 'end' ? 24 : 18) : 13
    const tgtMargin = vertical ? (tgt.kind === 'start' || tgt.kind === 'end' ? 24 : 18) : 13
    const srcStart = vertical ? src.x : src.y
    const srcSpan = vertical ? src.width : src.height
    const tgtStart = vertical ? tgt.x : tgt.y
    const tgtSpan = vertical ? tgt.width : tgt.height
    const low = Math.max(srcStart + srcMargin, tgtStart + tgtMargin)
    const high = Math.min(srcStart + srcSpan - srcMargin, tgtStart + tgtSpan - tgtMargin)
    if (low > high) continue

    let snap: number
    if (src.outDeg === 1 && sCoord >= low && sCoord <= high) snap = sCoord
    else if (tgt.inDeg === 1 && tCoord >= low && tCoord <= high) snap = tCoord
    else snap = Math.max(low, Math.min(high, (sCoord + tCoord) / 2))

    const siblingOutConflict = [...(outPortPos.get(edge.source)?.entries() ?? [])]
      .some(([otherId, pos]) => otherId !== edge.id && Math.abs(pos - snap) < minSiblingGap)
    const siblingInConflict = [...(inPortPos.get(edge.target)?.entries() ?? [])]
      .some(([otherId, pos]) => otherId !== edge.id && Math.abs(pos - snap) < minSiblingGap)
    if (siblingOutConflict || siblingInConflict) continue

    const nodeBlocked = [...boxes.entries()].some(([id, box]) => {
      if (id === edge.source || id === edge.target) return false
      const boxCrossMin = (vertical ? box.x : box.y) - 10
      const boxCrossMax = (vertical ? box.x + box.width : box.y + box.height) + 10
      const boxMainMin = vertical ? box.y : box.x
      const boxMainMax = vertical ? box.y + box.height : box.x + box.width
      return snap >= boxCrossMin && snap <= boxCrossMax && boxMainMax > sMain + 1 && boxMainMin < tMain - 1
    })
    if (nodeBlocked) continue

    const edgeBlocked = graph.edges.some(other => {
      if (other.id === edge.id) return false
      const otherSec = routed.get(`edge:${other.id}`)?.sections?.[0]
      if (!otherSec) return false
      const pts = [otherSec.startPoint, ...(otherSec.bendPoints ?? []), otherSec.endPoint]
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        const segCrossA = vertical ? a.x : a.y
        const segCrossB = vertical ? b.x : b.y
        if (Math.abs(segCrossA - segCrossB) > 1) continue
        const segMainMin = Math.min(vertical ? a.y : a.x, vertical ? b.y : b.x)
        const segMainMax = Math.max(vertical ? a.y : a.x, vertical ? b.y : b.x)
        if (segMainMax > sMain + 2 && segMainMin < tMain - 2 && Math.abs(segCrossA - snap) < 14) return true
      }
      return false
    })
    if (edgeBlocked) continue

    if (vertical) {
      sec.startPoint = { x: snap, y: sec.startPoint.y }
      sec.endPoint = { x: snap, y: sec.endPoint.y }
    } else {
      sec.startPoint = { x: sec.startPoint.x, y: snap }
      sec.endPoint = { x: sec.endPoint.x, y: snap }
    }
    sec.bendPoints = []
    outPortPos.get(edge.source)!.set(edge.id, snap)
    inPortPos.get(edge.target)!.set(edge.id, snap)

    const label = placedEdge?.labels?.[0]
    if (label) {
      if (vertical) {
        label.x = snap - (label.width ?? 0) / 2
        label.y = (sMain + tMain - (label.height ?? 0)) / 2
      } else {
        label.x = (sMain + tMain - (label.width ?? 0)) / 2
        label.y = snap - (label.height ?? 0) / 2
      }
    }
  }
}

async function layoutGraph(graph: SemanticGraph, direction: Direction, view: DiagramView): Promise<LaidOutGraph> {
  const hierarchy = view === 'systemDesign'
  const showModule = !hierarchy
  const { nodes: sizes, nodeStyles, labels } = measureGraph(graph, showModule)
  const vertical = direction === 'DOWN'
  const defaultPortSpacing = vertical ? '28' : '18'
  const layoutOptions = {
    'elk.algorithm': 'layered',
    'elk.direction': direction,
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.layered.nodePlacement.strategy': hierarchy ? 'NETWORK_SIMPLEX' : 'BRANDES_KOEPF',
    'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
    'elk.layered.nodePlacement.favorStraightEdges': 'true',
    'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
    'elk.layered.thoroughness': '16',
    'elk.spacing.nodeNode': vertical ? '42' : '36',
    'elk.spacing.portPort': defaultPortSpacing,
    'elk.layered.spacing.nodeNodeBetweenLayers': vertical ? '52' : '72',
    'elk.layered.spacing.edgeNodeBetweenLayers': '20',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '16',
    'elk.spacing.edgeNode': '22',
    'elk.spacing.edgeEdge': '16',
    'elk.spacing.edgeLabel': '6',
    'elk.spacing.componentComponent': '44',
    'elk.edgeLabels.inline': 'true',
    // ELK's model-order sorter can crash on disconnected nodes in a compound layout.
    ...(!hierarchy && {
      'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    }),
  }

  const incomingByNode = new Map<string, string[]>()
  const outgoingByNode = new Map<string, string[]>()
  for (const edge of graph.edges) {
    incomingByNode.set(edge.target, [...(incomingByNode.get(edge.target) ?? []), edge.id])
    outgoingByNode.set(edge.source, [...(outgoingByNode.get(edge.source) ?? []), edge.id])
  }

  const nodeInputs = new Map(graph.nodes.map((node, index): [string, ElkNode] => {
    const size = sizes[index]
    const inEdges = incomingByNode.get(node.id) ?? []
    const outEdges = outgoingByNode.get(node.id) ?? []
    const maxSidePorts = Math.max(inEdges.length, outEdges.length, 1)
    const sideLength = vertical ? size.width : size.height
    const cornerClearance = node.kind === 'start' || node.kind === 'end' ? 36 : 26
    const targetPortGap = vertical ? 28 : 18
    const portSpacing = maxSidePorts <= 1
      ? targetPortGap
      : Math.max(8, Math.min(targetPortGap, Math.floor(Math.max(12, sideLength - cornerClearance) / (maxSidePorts - 1))))

    const inPorts = (inEdges.length ? inEdges : ['default']).map(edgeKey => ({
      id: `port:${node.id}:in:${edgeKey}`,
      width: 0,
      height: 0,
      layoutOptions: { 'elk.port.side': vertical ? 'NORTH' : 'WEST' },
    }))
    const outPorts = (outEdges.length ? outEdges : ['default']).map(edgeKey => ({
      id: `port:${node.id}:out:${edgeKey}`,
      width: 0,
      height: 0,
      layoutOptions: { 'elk.port.side': vertical ? 'SOUTH' : 'EAST' },
    }))

    return [node.id, {
      id: `node:${node.id}`,
      ...size,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_SIDE',
        'elk.portAlignment.default': 'CENTER',
        'elk.spacing.individual': `elk.spacing.portPort:${portSpacing}`,
        ...(hierarchy
          ? { 'elk.partitioning.partition': String(skillLevels.indexOf(node.kind as SkillLevel)) }
          : node.kind === 'start'
            ? { 'elk.layered.layering.layerConstraint': 'FIRST_SEPARATE' }
            : node.kind === 'end'
              ? { 'elk.layered.layering.layerConstraint': 'LAST_SEPARATE' }
              : {}),
      },
      ports: [...inPorts, ...outPorts],
    }]
  }))
  const frameNames = new Map<string, string>()
  const children: ElkNode[] = hierarchy ? [] : orderWorkflowNodeIds(graph).map(id => nodeInputs.get(id)!)
  if (hierarchy) {
    for (const [name, members] of groupByModule(graph.nodes)) {
      const id = `module:${frameNames.size + 1}`
      frameNames.set(id, name)
      children.push({
        id, children: members.map(node => nodeInputs.get(node.id)!),
        layoutOptions: {
          ...layoutOptions, 'elk.partitioning.activate': 'true',
          'elk.padding': `[top=${name ? 46 : 22},left=22,bottom=22,right=22]`,
        },
      })
    }
  }
  const input: ElkNode = {
    id: 'root',
    layoutOptions: {
      ...layoutOptions,
      ...(hierarchy && {
        'elk.separateConnectedComponents': 'false', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN', 'elk.json.edgeCoords': 'ROOT',
      }),
    },
    children,
    edges: graph.edges.map((edge, index) => {
      const label = labels[index]
      return {
        id: `edge:${edge.id}`,
        sources: [`port:${edge.source}:out:${edge.id}`],
        targets: [`port:${edge.target}:in:${edge.id}`],
        ...(label ? { labels: [label] } : {}),
      }
    }),
  }
  const layout = await elk.layout(input)
  if (!layout.width || !layout.height) throw new Error('无法计算图的尺寸')
  const positioned = new Map<string, { placed: ElkNode; parentId?: string }>()
  const frames: ModuleFrame[] = []
  for (const placed of layout.children ?? []) {
    const name = frameNames.get(placed.id)
    if (name === undefined) {
      positioned.set(placed.id, { placed })
      continue
    }
    if (placed.x === undefined || placed.y === undefined || !placed.width || !placed.height) {
      throw new Error(name ? `无法定位模组 ${name}` : '无法定位无标题分组')
    }
    const frameStyle = name ? namedModuleFrameStyle : unnamedModuleFrameStyle
    frames.push({
      id: placed.id, type: 'module', position: { x: placed.x, y: placed.y },
      data: { label: name }, style: { ...frameStyle, width: placed.width, height: placed.height },
      selectable: false, focusable: false, draggable: false, connectable: false, zIndex: 0,
    })
    for (const child of placed.children ?? []) positioned.set(child.id, { placed: child, parentId: placed.id })
  }
  const routed = new Map(layout.edges?.map(edge => [edge.id, edge]))
  if (!hierarchy) straightenWorkflowMicroJogs(graph, positioned, routed, vertical)
  return {
    width: layout.width,
    height: layout.height,
    nodeStyles,
    frames,
    nodes: graph.nodes.map((node, index) => {
      const { placed, parentId } = positioned.get(`node:${node.id}`) ?? {}
      if (placed?.x === undefined || placed.y === undefined) throw new Error(`无法定位 ${node.label}`)
      return {
        id: node.id, type: 'diagram', position: { x: placed.x, y: placed.y },
        ...(parentId && { parentId }),
        ...(hierarchy && { zIndex: 2 }),
        style: sizes[index], data: {
          label: node.label, kind: node.kind, direction, restriction: node.restriction,
          capabilityGap: node.capabilityGap, module: node.module, showModule,
        },
      }
    }),
    edges: graph.edges.map(edge => {
      const placed = routed.get(`edge:${edge.id}`)
      if (!placed?.sections?.length) throw new Error(`无法计算连线 ${edge.id}`)
      const label = placed.labels?.[0]
      return {
        id: edge.id, type: 'routed', source: edge.source, target: edge.target,
        ...(hierarchy && { zIndex: 1 }),
        sourceHandle: 'out', targetHandle: 'in', label: edge.label,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: '#607a99' },
        style: { stroke: '#607a99', strokeWidth: 1.65 },
        labelStyle: { fontSize: 12, fontWeight: 500, fill: '#334155' },
        labelBgStyle: { fill: '#ffffff', stroke: '#cbd5e1', strokeWidth: 1 },
        labelBgPadding: [7, 4],
        labelBgBorderRadius: 6,
        data: {
          path: routePath(placed.sections),
          labelX: label?.x === undefined ? undefined : label.x + (label.width ?? 0) / 2,
          labelY: label?.y === undefined ? undefined : label.y + (label.height ?? 0) / 2,
        },
      }
    }),
  }
}

function portableReactFlow(graph: LaidOutGraph, source: AppDesign[DiagramView]): ReactFlowJsonObject {
  const sourceData = new Map(source.nodes.map(node => [node.id, node.data]))
  const nodes = graph.nodes.map<Node>(({ id, position, data, style, parentId, zIndex }, index) => ({
    id, position, type: 'default', data: {
      ...sourceData.get(id), ...data, label: capabilityLabel(data.label, data.capabilityGap), kindLabel: kindLabels[data.kind],
    },
    ...(parentId && { parentId }),
    ...(zIndex !== undefined && { zIndex }),
    sourcePosition: data.direction === 'DOWN' ? Position.Bottom : Position.Right,
    targetPosition: data.direction === 'DOWN' ? Position.Top : Position.Left,
    style: {
      ...graph.nodeStyles[index], ...style, boxSizing: 'border-box', display: 'flex', alignItems: 'center',
      justifyContent: 'center', whiteSpace: 'pre-line', overflowWrap: 'anywhere',
    },
  }))
  return {
    nodes: [...graph.frames.map(frame => ({ ...frame, type: frame.data.label ? 'default' : 'group' })), ...nodes],
    edges: graph.edges.map(edge => ({
      ...edge, type: 'smoothstep', sourceHandle: null, targetHandle: null, pathOptions: { borderRadius: 0 },
    })),
    viewport: { x: 0, y: 0, zoom: 1 },
  }
}

function quoteMermaidLabel(label: string): string {
  const escaped = label.replace(/\s+/g, ' ').replace(/[<>&"#|%\x5c\x60]/g, character => `#${character.charCodeAt(0)};`)
  return `"${escaped}"`
}

function mermaidSource(graph: SemanticGraph, direction: Direction, view: DiagramView): string {
  const nodeIds = new Map(graph.nodes.map(({ id }, index) => [id, `n${index + 1}`]))
  const lines = [`flowchart ${direction === 'DOWN' ? 'TB' : 'LR'}`]
  const nodeLine = (node: SemanticGraph['nodes'][number]) => {
    const caption = view === 'systemDesign' ? `${kindLabels[node.kind]} · ${node.label}` : node.label
    const label = quoteMermaidLabel(capabilityLabel(caption, node.capabilityGap))
    let shape = `[${label}]`
    if (node.kind === 'decision') shape = `{${label}}`
    if (node.kind === 'start' || node.kind === 'end') shape = `([${label}])`
    const restrictionClass = node.restriction ? `:::${node.restriction}` : ''
    return `${nodeIds.get(node.id)}${shape}${restrictionClass}`
  }
  if (view === 'systemDesign') {
    let moduleIndex = 0
    for (const [module, members] of groupByModule(graph.nodes)) {
      lines.push(`  subgraph module${++moduleIndex}[${quoteMermaidLabel(module || ' ')}]`)
      for (const node of members) lines.push(`    ${nodeLine(node)}`)
      lines.push('  end')
    }
  } else {
    for (const node of graph.nodes) lines.push(`  ${nodeLine(node)}`)
  }
  for (const { source, target, label } of graph.edges) {
    const arrow = label ? `-->|${quoteMermaidLabel(label)}|` : '-->'
    lines.push(`  ${nodeIds.get(source)} ${arrow} ${nodeIds.get(target)}`)
  }
  if (graph.nodes.some(node => node.restriction === 'missing')) {
    lines.push('  classDef missing fill:#fef2f2,stroke:#dc2626,stroke-width:2px;')
  }
  return lines.join('\n')
}

function DiagramCanvas({ spec, skillRestrictions, view, direction, showData }: DiagramData & {
  view: DiagramView; direction: Direction; showData: boolean
}) {
  const [graph, setGraph] = useState<LaidOutGraph>()
  const [error, setError] = useState('')
  const semanticGraph = useMemo(() => {
    const gaps = resolveCapabilityGaps(spec.systemDesign, skillRestrictions)
    return view === 'workflow'
      ? workflowGraph(spec.workflow, gaps)
      : systemDesignGraph(spec.systemDesign, gaps)
  }, [spec, skillRestrictions, view])
  useEffect(() => {
    let active = true
    void layoutGraph(semanticGraph, direction, view).then(result => {
      if (active) setGraph(result)
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : String(err))
    })
    return () => { active = false }
  }, [semanticGraph, view, direction])
  const flow = useMemo(() => showData && graph ? portableReactFlow(graph, spec[view]) : undefined, [graph, showData, spec, view])
  const mermaid = useMemo(
    () => showData ? mermaidSource(semanticGraph, direction, view) : '',
    [semanticGraph, direction, view, showData],
  )

  if (showData) return <DiagramDataView flow={flow} mermaid={mermaid} design={spec} layoutError={error} />
  if (error) return <p className="diagram-status" role="alert">布局失败：{error}</p>
  if (!graph) return <p className="diagram-status" role="status">正在计算布局…</p>
  return <DiagramViewport graph={graph} view={view} />
}

function DiagramViewport({ graph, view }: { graph: LaidOutGraph; view: DiagramView }) {
  const flowRef = useRef<HTMLDivElement>(null)
  return (
    <ReactFlow ref={flowRef} nodes={[...graph.frames, ...graph.nodes]} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      fitView fitViewOptions={{ padding: 0.14 }} minZoom={0.15} maxZoom={2} nodesDraggable={false} nodesConnectable={false}>
      <Background gap={22} size={1.1} color="#dbe3ec" />
      <DiagramControls graph={graph} view={view} flowRef={flowRef} />
    </ReactFlow>
  )
}

function DiagramControls({ graph, view, flowRef }: {
  graph: LaidOutGraph; view: DiagramView; flowRef: RefObject<HTMLDivElement | null>
}) {
  const [exporting, setExporting] = useState(false)
  const [feedback, setFeedback] = useState('')

  const exportPng = async () => {
    const viewport = flowRef.current?.querySelector<HTMLElement>('.react-flow__viewport')
    if (!viewport || exporting) return
    if (viewport.querySelectorAll('.diagram-node').length !== graph.nodes.length
      || viewport.querySelectorAll('.diagram-module-title').length !== graph.frames.length
      || viewport.querySelectorAll('.react-flow__edge-path').length !== graph.edges.length) {
      setFeedback('图形正在加载，请稍后再试')
      return
    }
    setExporting(true)
    setFeedback('正在导出 PNG…')
    const staging = document.createElement('div')
    staging.className = 'diagram-canvas react-flow light'
    staging.setAttribute('aria-hidden', 'true')
    staging.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;'
    try {
      const padding = 24
      const width = Math.ceil(graph.width) + padding * 2
      const height = Math.ceil(graph.height) + padding * 2
      // Keep a high-resolution image while bounding canvas memory for large graphs.
      const pixelRatio = Math.min(2, 8_192 / Math.max(width, height), Math.sqrt(16_777_216 / (width * height)))
      // Restyle the snapshot at full size before reading computed styles.
      const snapshot = viewport.cloneNode(true) as HTMLElement
      Object.assign(snapshot.style, { width: `${width}px`, height: `${height}px`, transform: 'none' })
      staging.append(snapshot)
      document.body.append(staging)
      const svg = await toSvg(snapshot, {
        width, height, skipFonts: true,
        style: { transform: `translate(${padding}px, ${padding}px)`, transformOrigin: 'top left' },
      })
      const image = new Image()
      image.src = svg
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(width * pixelRatio))
      canvas.height = Math.max(1, Math.floor(height * pixelRatio))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法生成 PNG')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('无法生成 PNG')
      const saved = await window.agentChat.saveDiagramPng(view, new Uint8Array(await blob.arrayBuffer()))
      setFeedback(saved ? 'PNG 已保存' : '')
    } catch (error) {
      setFeedback(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      staging.remove()
      setExporting(false)
    }
  }

  return (
    <>
      <Controls showInteractive={false}>
        <ControlButton title="导出 PNG" aria-label="导出 PNG" disabled={exporting} onClick={() => void exportPng()}>
          <span className="diagram-export-icon" aria-hidden="true">↓</span>
        </ControlButton>
      </Controls>
      <span className="diagram-export-feedback" role="status">{feedback}</span>
    </>
  )
}

function DiagramPanel({ spec, skillRestrictions, initialView }: DiagramData & { initialView: DiagramView }) {
  const [view, setView] = useState<DiagramView>(initialView)
  const [direction, setDirection] = useState<Direction>('DOWN')
  const [showData, setShowData] = useState(false)
  return (
    <>
      <div className="diagram-toolbar">
        <div className="diagram-switch" aria-label="图类型">
          <button aria-pressed={view === 'workflow'} onClick={() => setView('workflow')}>流程图</button>
          <button aria-pressed={view === 'systemDesign'} onClick={() => setView('systemDesign')}>系统概要设计</button>
        </div>
        <div className="diagram-switch" aria-label="布局方向">
          <button aria-pressed={direction === 'DOWN'} onClick={() => setDirection('DOWN')}>纵向布局</button>
          <button aria-pressed={direction === 'RIGHT'} onClick={() => setDirection('RIGHT')}>横向布局</button>
        </div>
        <button className="btn-secondary btn-sm" aria-expanded={showData} onClick={() => setShowData(!showData)}>
          {showData ? '返回绘图' : '查看绘图数据'}
        </button>
      </div>
      <div className="diagram-canvas" aria-label={view === 'workflow' ? '应用流程图' : '技能层级图'}>
        <DiagramCanvas key={`${view}:${direction}`} spec={spec} skillRestrictions={skillRestrictions}
          view={view} direction={direction} showData={showData} />
      </div>
    </>
  )
}

const dialog = document.querySelector<HTMLDialogElement>('#diagramDialog')!
const closeButton = document.querySelector<HTMLButtonElement>('#closeDiagramBtn')!
const dialogTitle = document.querySelector<HTMLElement>('#diagramTitle')!
const panel = document.querySelector<HTMLElement>('#diagramPanel')!
let root: ReturnType<typeof createRoot> | undefined
let openRequest = 0

function closeDiagram(): void {
  openRequest++
  if (dialog.open) dialog.close()
}

closeButton.addEventListener('click', closeDiagram)
dialog.addEventListener('close', () => {
  if (dialog.open) return
  root?.unmount()
  root = undefined
})

function openDiagram(spec: AppDesign, view: DiagramView, skillRestrictions: DiagramSkillRestrictions): void {
  dialogTitle.textContent = spec.title
  if (!dialog.open) dialog.showModal()
  root?.unmount()
  root = createRoot(panel)
  root.render(<DiagramPanel spec={spec} skillRestrictions={skillRestrictions} initialView={view} />)
}

function resultCard(
  data: unknown,
  skillRestrictions: DiagramSkillRestrictions = {},
  loadCurrent?: () => Promise<StoredDiagram>,
): HTMLElement {
  const card = document.createElement('article')
  card.className = 'card diagram-result'
  try {
    const spec = parseAppDesign(data)
    const title = document.createElement('strong')
    title.textContent = loadCurrent ? '当前账户设计' : spec.title
    const actions = document.createElement('div')
    actions.className = 'actions'
    const feedback = document.createElement('div')
    feedback.hidden = true
    feedback.setAttribute('role', 'alert')
    for (const [view, label] of [['workflow', '流程图'], ['systemDesign', '系统概要设计']] as const) {
      const button = document.createElement('button')
      button.className = 'btn-secondary btn-sm'
      button.textContent = `查看${label}`
      button.onclick = async () => {
        const request = ++openRequest
        if (!loadCurrent) {
          openDiagram(spec, view, skillRestrictions)
          return
        }
        feedback.hidden = true
        try {
          const current = await loadCurrent()
          if (request !== openRequest || !card.isConnected) return
          openDiagram(current.data, view, current.skillRestrictions ?? {})
        } catch (error) {
          if (request !== openRequest || !card.isConnected) return
          feedback.textContent = `无法打开当前账户双图：${error instanceof Error ? error.message : String(error)}`
          feedback.hidden = false
        }
      }
      actions.append(button)
    }
    card.append(title, actions)
    if (loadCurrent) card.append(feedback)
  } catch (err) {
    card.textContent = `设计结果无法绘制：${err instanceof Error ? err.message : String(err)}`
    card.setAttribute('role', 'alert')
  }
  return card
}

declare global {
  interface Window {
    appDiagram: { resultCard: typeof resultCard; close: () => void }
  }
}

window.appDiagram = { resultCard, close: closeDiagram }
