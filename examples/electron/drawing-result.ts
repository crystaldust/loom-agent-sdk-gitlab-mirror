/** 校验并保存宿主收到的结构化绘图成果。 */
import type { AgentEvent, RunResult, SubmittedResultValidationInput, SubmittedResultValidationOutcome } from '@loom/agent-sdk'
import { APP_DESIGN_SKILL, parseAppDesign, type AppDesign } from './app-design'
import { diagramSkillRestrictions, readDiagramCatalog, validateCatalogDesign, type DiagramCatalog } from './diagram-availability'
import type { DrawingRun, DrawingSessionWorkspace } from './drawing-run'
import { readHostActionResult, type HostActionResult } from './host-actions'
import type { ExampleScene } from './platform-knowledge'
import { PROJECT_DESIGN_RESULT_KIND, type ProjectDesignStore } from './project-design'
import type { StoredDiagram } from './result-history'

type DrawingContext = {
  scene?: ExampleScene
  projectDesign?: ProjectDesignStore
  drawingRun?: DrawingRun
  drawingRequested?: boolean
  allowedHostActions: ReadonlySet<string>
}

function resultKind(data: unknown): unknown {
  return data && typeof data === 'object' && 'kind' in data ? data.kind : undefined
}

export function activatesDrawingRequest(
  event: AgentEvent,
  workspaceRoot: string,
  workspace?: DrawingSessionWorkspace,
): boolean {
  if (event.type === 'context.skill_invoked' && event.skill.name === APP_DESIGN_SKILL) return true
  if (event.type === 'tool.started'
    && (event.toolName === 'Read' || event.toolName === 'Write' || event.toolName === 'Edit')
    && typeof event.input.file_path === 'string'
    && workspace?.containsPath(workspaceRoot, event.input.file_path)) {
    return true
  }
  return false
}

function looksLikeIncompleteDrawingPayload(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const record = data as Record<string, unknown>
  if ('kind' in record && typeof record.kind === 'string' && record.kind.trim() !== '') return false
  if ('baseRevision' in record || ('workflow' in record && 'systemDesign' in record) || ('goals' in record && 'review' in record)) {
    return true
  }
  if ('design' in record && typeof record.design === 'object' && record.design !== null) {
    const inner = record.design as Record<string, unknown>
    return inner.kind === 'app-design' || 'workflow' in inner || 'systemDesign' in inner
  }
  return false
}

function diagramFromCatalog(data: AppDesign, catalog?: DiagramCatalog): StoredDiagram {
  return { data, skillRestrictions: diagramSkillRestrictions(data.systemDesign, catalog) }
}

export function storedDiagramFromDesign(data: AppDesign, knowledgeDir?: string): StoredDiagram {
  return diagramFromCatalog(data, knowledgeDir ? readDiagramCatalog(knowledgeDir) : undefined)
}

/** 在工具调用期间复核当前轮的成果，错误返回给 Agent 当轮修正。 */
export function validateDrawingSubmission(project: ProjectDesignStore, context: DrawingContext | undefined,
  { runId, data, filesCount }: SubmittedResultValidationInput): SubmittedResultValidationOutcome {
  const drawing = context?.drawingRun
  if (context?.projectDesign !== project) return { ok: false, error: '当前会话没有可用的项目版本' }
  if (!filesCount && readHostActionResult(data, context.allowedHostActions)) return { ok: true }
  const kind = resultKind(data)
  if (context.scene === 'assistant' && !context.drawingRequested
    && kind !== PROJECT_DESIGN_RESULT_KIND && kind !== 'app-design' && !looksLikeIncompleteDrawingPayload(data)) {
    return { ok: true }
  }
  if (drawing?.store !== project || drawing.runId !== runId) {
    return { ok: false, error: '当前绘图轮次没有可用的项目版本' }
  }
  if (filesCount || kind !== PROJECT_DESIGN_RESULT_KIND) {
    return {
      ok: false,
      error: '项目绘图需要把完整双图和复核放在 submit_result.data，省略 files（调用形式：submit_result({"data": {"kind": "app-design-result", "baseRevision": ..., "design": ..., "goals": [...], "review": [...]}})，切勿传入空对象 {}）',
    }
  }
  try {
    drawing.verify(data)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

type CompletedDrawingOutput = { hostActions: HostActionResult } | { diagram: StoredDiagram; savedProject: boolean }

export function completeDrawingResult({ runId, result }: { runId: string; result: RunResult }, {
  projectDesign, drawingRun, drawingRequested, allowedHostActions,
}: DrawingContext, { docker, knowledgeDir }: {
  docker: boolean; knowledgeDir?: string
}): CompletedDrawingOutput | undefined {
  const { status, data, files, invokedSkills } = result
  if (status !== 'completed') return
  const hostActions = readHostActionResult(data, allowedHostActions)
  if (hostActions && !files.length) return { hostActions }

  const kind = resultKind(data)
  if (kind === PROJECT_DESIGN_RESULT_KIND) {
    if (!projectDesign || drawingRun?.store !== projectDesign || drawingRun.runId !== runId || files.length) {
      throw new Error('请由当前绘图轮次提交正式双图及复核结果')
    }
    return { diagram: diagramFromCatalog(drawingRun.commit(data).design, drawingRun.catalog ?? undefined), savedProject: true }
  }
  const invokedDesign = Boolean(drawingRequested) || invokedSkills.some(skill => skill.name === APP_DESIGN_SKILL)
  if ((!docker && kind === 'app-design') || (projectDesign && invokedDesign && files.length)) {
    throw new Error('项目绘图需要把完整双图和复核放在 submit_result.data，省略 files')
  }
  if (kind === 'app-design' && docker && invokedDesign) {
    const design = parseAppDesign(data)
    const catalog = knowledgeDir ? readDiagramCatalog(knowledgeDir) : undefined
    if (!catalog) throw new Error('无法读取模组技能清单，本轮无法提交双图')
    validateCatalogDesign(design, catalog)
    return { diagram: diagramFromCatalog(design, catalog), savedProject: false }
  }
}
