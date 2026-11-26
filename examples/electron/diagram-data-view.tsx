import { useMemo, useState } from 'react'
import type { ReactFlowJsonObject } from '@xyflow/react'
import type { DiagramView } from './app-design'

const formats = {
  flow: 'React Flow JSON',
  playground: 'Playground JSX',
  mermaid: 'Mermaid',
  original: 'Agent 原始 JSON',
}
type Format = keyof typeof formats

function playgroundCode(json: string): string {
  return `import React from 'react';
import { BaseEdge, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const flow = ${json.replaceAll('<', '\\u003c')};

function ElkEdge({ id, data, label, markerEnd, style, labelStyle, labelBgStyle, labelBgPadding }) {
  return <BaseEdge id={id} path={data.path} label={label} labelX={data.labelX} labelY={data.labelY}
    markerEnd={markerEnd} style={style} labelStyle={labelStyle} labelBgStyle={labelBgStyle}
    labelBgPadding={labelBgPadding} labelShowBg />;
}

const edgeTypes = { elk: ElkEdge };
const edges = flow.edges.map(edge => ({ ...edge, type: 'elk' }));

export default function App() {
  return (
    <div style={{ width: '100%', height: '100vh' }}>
      <ReactFlow nodes={flow.nodes} edges={edges} edgeTypes={edgeTypes} fitView minZoom={0.05} nodesDraggable={false} />
    </div>
  );
}
`
}

function CopyDataButton({ text }: { text: string }) {
  const [feedback, setFeedback] = useState('')
  const copy = async () => {
    try {
      await window.agentChat.copyMessage(text)
      setFeedback('已复制')
    } catch {
      setFeedback('复制失败，可选中文本手动复制')
    }
  }
  return (
    <div className="diagram-copy-data">
      <span role="status">{feedback}</span>
      <button className="btn-secondary btn-sm" onClick={() => void copy()} disabled={!text}>复制</button>
    </div>
  )
}

export function DiagramDataView({ flow, mermaid, original, layoutError }: {
  flow?: ReactFlowJsonObject; mermaid: string; original: unknown; layoutError: string
}) {
  const [format, setFormat] = useState<Format>('flow')
  const text = useMemo(() => {
    if (format === 'original') return JSON.stringify(original, null, 2)
    if (format === 'mermaid') return mermaid
    if (!flow) return ''
    const json = JSON.stringify(flow, null, 2)
    return format === 'playground' ? playgroundCode(json) : json
  }, [format, flow, mermaid, original])

  return (
    <div className="diagram-data-view">
      <div className="diagram-data-toolbar">
        <div className="diagram-switch" aria-label="数据格式">
          {(Object.keys(formats) as Format[]).map(option => <button key={option} aria-pressed={format === option}
            onClick={() => setFormat(option)}>{formats[option]}</button>)}
        </div>
        <CopyDataButton key={format} text={text} />
      </div>
      {text ? <textarea readOnly aria-label={formats[format]} spellCheck={false} value={text} />
        : <p className="diagram-status" role={layoutError ? 'alert' : 'status'}>
          {layoutError ? `布局失败：${layoutError}` : '正在计算布局…'}</p>}
    </div>
  )
}

declare global {
  interface Window {
    agentChat: {
      copyMessage: (text: string) => Promise<void>
      saveDiagramPng: (view: DiagramView, png: Uint8Array) => Promise<boolean>
    }
  }
}
