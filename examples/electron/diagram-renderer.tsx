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
import type { DiagramSkillRestrictions, SkillRestriction } from './diagram-availability'
import { DiagramDataView } from './diagram-data-view'
import type { StoredDiagram } from './result-history'

type Direction = 'DOWN' | 'RIGHT'
type DiagramKind = WorkflowNodeKind | SkillLevel
type DiagramRestriction = SkillRestriction | 'missing'
type SemanticNodeData = {
  label: string; kind: DiagramKind; restriction?: DiagramRestriction; capabilityGap?: string; module?: string
}
type SemanticGraph = {
  nodes: (SemanticNodeData & { id: string })[]
  edges: AppDesign['workflow']['edges']
}
type DiagramNode = Node<SemanticNodeData & { direction: Direction }, 'diagram'>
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
const restrictionLabels: Record<DiagramRestriction, string> = {
  unavailable: '技能直接不可用',
  blocked: '因依赖技能不可用而受阻',
  missing: '能力缺失',
}
const moduleFrameStyle: CSSProperties = {
  boxSizing: 'border-box', border: '1px solid #a9bdd2', borderRadius: 12, background: '#edf4fb',
  color: '#243d57', font: '650 14px/20px system-ui, sans-serif', padding: '9px 14px',
  textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none',
}

function kindCaption(data: SemanticNodeData): string {
  return data.capabilityGap ? `${kindLabels[data.kind]} · 能力缺失` : kindLabels[data.kind]
}

function DiagramNodeView({ data }: NodeProps<DiagramNode>) {
  const vertical = data.direction === 'DOWN'
  return (
    <div className="diagram-node" data-kind={data.kind} data-status={data.restriction}
      title={data.capabilityGap ?? (data.restriction && restrictionLabels[data.restriction])}>
      <Handle id="in" type="target" position={vertical ? Position.Top : Position.Left} />
      <div className="diagram-node-kind">{kindCaption(data)}</div>
      <div>{data.label}</div>
      <Handle id="out" type="source" position={vertical ? Position.Bottom : Position.Right} />
    </div>
  )
}

function RoutedEdgeView({ id, data, label, markerEnd, style, labelStyle, labelBgStyle, labelBgPadding }: EdgeProps<RoutedEdge>) {
  if (!data) return null
  return (
    <BaseEdge id={id} path={data.path} label={label} markerEnd={markerEnd}
      labelX={data.labelX} labelY={data.labelY} labelShowBg style={style}
      labelStyle={labelStyle} labelBgStyle={labelBgStyle} labelBgPadding={labelBgPadding}
    />
  )
}

function ModuleFrameView({ data }: NodeProps<ModuleFrame>) {
  return <div className="diagram-module-title" data-module={data.label} title={data.label || undefined}>{data.label}</div>
}

const nodeTypes = { diagram: DiagramNodeView, module: ModuleFrameView }
const edgeTypes = { routed: RoutedEdgeView }

function workflowGraph(
  workflow: AppDesign['workflow'], skillRestrictions: DiagramSkillRestrictions, gaps: ReadonlyMap<string, string>,
): SemanticGraph {
  return {
    nodes: workflow.nodes.map(({ id, data: { label, kind, skillIds } }) => {
      const capabilityGap = firstCapabilityGap(gaps, skillIds)
      if (capabilityGap) return { id, label: capabilityLabel(label), kind, restriction: 'missing', capabilityGap }
      let restriction: SkillRestriction | undefined
      for (const skillId of skillIds ?? []) {
        if (!Object.hasOwn(skillRestrictions, skillId)) continue
        restriction = skillRestrictions[skillId]
        if (restriction === 'unavailable') break
      }
      return { id, label, kind, restriction }
    }),
    edges: workflow.edges,
  }
}

function systemDesignGraph(
  design: AppDesign['systemDesign'], skillRestrictions: DiagramSkillRestrictions, gaps: ReadonlyMap<string, string>,
): SemanticGraph {
  return {
    nodes: design.nodes.map(({ id, data: { label, level, module } }) => {
      const capabilityGap = gaps.get(id)
      const restriction = capabilityGap ? 'missing' : Object.hasOwn(skillRestrictions, id) ? skillRestrictions[id] : undefined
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

// Measure with the same DOM classes used in the graph, including label wrapping.
function measureGraph(graph: SemanticGraph) {
  const measure = document.createElement('div')
  measure.className = 'diagram-measure'
  const nodeElements = graph.nodes.map(node => {
    const element = document.createElement('div')
    element.className = 'diagram-node'
    element.dataset.kind = node.kind
    if (node.restriction) element.dataset.status = node.restriction
    const kind = document.createElement('div')
    kind.className = 'diagram-node-kind'
    kind.textContent = kindCaption(node)
    const label = document.createElement('div')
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
        text: element.textContent ?? '', width: element.offsetWidth + 12, height: element.offsetHeight + 6,
      }),
    }
  } finally {
    measure.remove()
  }
}

function routePath(sections: NonNullable<ElkExtendedEdge['sections']>): string {
  return sections.map(({ startPoint, bendPoints, endPoint }) =>
    [startPoint, ...(bendPoints ?? []), endPoint].map(({ x, y }, index) =>
      `${index === 0 ? 'M' : 'L'}${x},${y}`).join(' ')).join(' ')
}

async function layoutGraph(graph: SemanticGraph, direction: Direction, view: DiagramView): Promise<LaidOutGraph> {
  const { nodes: sizes, nodeStyles, labels } = measureGraph(graph)
  const vertical = direction === 'DOWN'
  const hierarchy = view === 'systemDesign'
  const layoutOptions = {
    'elk.algorithm': 'layered', 'elk.direction': direction, 'elk.edgeRouting': 'ORTHOGONAL',
    'elk.spacing.nodeNode': '44', 'elk.layered.spacing.nodeNodeBetweenLayers': '72',
    // ELK's model-order sorter can crash on disconnected nodes in a compound layout.
    ...(!hierarchy && { 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES' }),
  }
  const nodeInputs = new Map(graph.nodes.map((node, index): [string, ElkNode] => [node.id, {
    id: `node:${node.id}`,
    ...sizes[index],
    layoutOptions: {
      'elk.portConstraints': 'FIXED_SIDE',
      ...(hierarchy ? { 'elk.partitioning.partition': String(skillLevels.indexOf(node.kind as SkillLevel)) } : {}),
    },
    ports: [
      { id: `port:${node.id}:in`, width: 0, height: 0, layoutOptions: { 'elk.port.side': vertical ? 'NORTH' : 'WEST' } },
      { id: `port:${node.id}:out`, width: 0, height: 0, layoutOptions: { 'elk.port.side': vertical ? 'SOUTH' : 'EAST' } },
    ],
  }]))
  const frameNames = new Map<string, string>()
  const children: ElkNode[] = hierarchy ? [] : [...nodeInputs.values()]
  if (hierarchy) {
    for (const [name, members] of groupByModule(graph.nodes)) {
      const id = `module:${frameNames.size + 1}`
      frameNames.set(id, name)
      children.push({
        id, children: members.map(node => nodeInputs.get(node.id)!),
        layoutOptions: {
          ...layoutOptions, 'elk.partitioning.activate': 'true',
          'elk.padding': `[top=${name ? 40 : 20},left=20,bottom=20,right=20]`,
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
        sources: [`port:${edge.source}:out`],
        targets: [`port:${edge.target}:in`],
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
    frames.push({
      id: placed.id, type: 'module', position: { x: placed.x, y: placed.y },
      data: { label: name }, style: { ...moduleFrameStyle, width: placed.width, height: placed.height },
      selectable: false, focusable: false, draggable: false, connectable: false, zIndex: 0,
    })
    for (const child of placed.children ?? []) positioned.set(child.id, { placed: child, parentId: placed.id })
  }
  const routed = new Map(layout.edges?.map(edge => [edge.id, edge]))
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
          label: node.label, kind: node.kind, direction, restriction: node.restriction, capabilityGap: node.capabilityGap,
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
        markerEnd: { type: MarkerType.ArrowClosed, color: '#607a99' },
        style: { stroke: '#607a99', strokeWidth: 1.5 },
        labelStyle: { fontSize: 13, fill: '#26384a' },
        labelBgStyle: { fill: '#fff' }, labelBgPadding: [6, 3],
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
  if (graph.nodes.some(node => node.restriction)) {
    lines.push('  classDef unavailable stroke:#dc2626,stroke-width:2px;')
    lines.push('  classDef blocked stroke:#dc2626,stroke-width:2px,stroke-dasharray:5 3;')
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
    const gaps = resolveCapabilityGaps(spec.systemDesign)
    return view === 'workflow'
      ? workflowGraph(spec.workflow, skillRestrictions, gaps)
      : systemDesignGraph(spec.systemDesign, skillRestrictions, gaps)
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
      fitView minZoom={0.15} maxZoom={2} nodesDraggable={false} nodesConnectable={false}>
      <Background gap={20} color="#d6e0e9" />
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
