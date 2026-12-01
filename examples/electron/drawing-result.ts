/** 处理绘图提交的校验与正式保存，同时保留常驻助手的文件交付。 */
import type { RunResult, SubmittedResultValidationInput, SubmittedResultValidationOutcome } from '@loom/agent-sdk'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { APP_DESIGN_SKILL, parseAppDesign, type AppDesign } from './app-design'
import { readDiagramSkillRestrictions } from './diagram-availability'
import type { DrawingRun } from './drawing-run'
import { readHostActionResult, type HostActionResult } from './host-actions'
import { PROJECT_DESIGN_RESULT_KIND, type ProjectDesignStore } from './project-design'
import type { StoredDiagram } from './result-history'

type DrawingContext = {
  projectDesign?: ProjectDesignStore
  drawingRun?: DrawingRun
  allowedHostActions: ReadonlySet<string>
}

export function workspaceDesignStat(path: string) {
  if (realpathSync(dirname(path)) !== dirname(path)) throw new Error('设计工作区路径已变化')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isFile() || realpathSync(path) !== path)) {
    throw new Error('app-design.json 必须是当前工作区内的普通文件')
  }
  return info
}

export function readWorkspaceDesign(path: string, knowledgeDir?: string, requireV2 = false): StoredDiagram | undefined {
  const info = workspaceDesignStat(path)
  if (!info) return
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error('app-design.json 在读取前已变化')
    }
    const data = JSON.parse(readFileSync(fd, 'utf8'))
    if (requireV2 && data?.schemaVersion !== 2) throw new Error('本轮设计文件须使用 app-design v2')
    return storedDiagramFromDesign(parseAppDesign(data), knowledgeDir)
  } finally {
    closeSync(fd)
  }
}

export function storedDiagramFromDesign(data: AppDesign, knowledgeDir?: string): StoredDiagram {
  return { data, skillRestrictions: knowledgeDir ? readDiagramSkillRestrictions(knowledgeDir) : undefined }
}

/** 在工具调用期间检查所属轮次及成果，失败原因交还 Agent 当轮处理。 */
export function validateDrawingSubmission(project: ProjectDesignStore, context: DrawingContext | undefined,
  { runId, data, filesCount }: SubmittedResultValidationInput): SubmittedResultValidationOutcome {
  const drawing = context?.drawingRun
  if (context?.projectDesign !== project || !drawing || drawing.runId !== runId) {
    return { ok: false, error: '当前绘图轮次没有可用的项目版本' }
  }
  if (filesCount) return { ok: false, error: '项目绘图需要把双图和复核放在 submit_result.data，省略 files' }
  if (readHostActionResult(data, context.allowedHostActions)) return { ok: true }
  try {
    project.verify(drawing.base, data, [...drawing.confirmations.values()])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

type CompletedDrawingOutput = { hostActions: HostActionResult } | { diagram: StoredDiagram; savedProject: boolean }

/** 成功终态分别处理宿主动作、项目正式成果及旧版交付，再返回界面所需的数据。 */
export function completeDrawingResult({ runId, result }: { runId: string; result: RunResult }, {
  projectDesign, drawingRun, designPath, allowedHostActions,
}: DrawingContext & { designPath?: string }, {
  legacySave, docker, knowledgeDir,
}: { legacySave?: { succeeded?: boolean }; docker: boolean; knowledgeDir?: string }): CompletedDrawingOutput | undefined {
  const { status, data, files, invokedSkills } = result
  if (status !== 'completed') return

  const kind = data && typeof data === 'object' && 'kind' in data ? data.kind : undefined
  const designData = kind === 'app-design'
  const projectResult = kind === PROJECT_DESIGN_RESULT_KIND
  const invokedDesign = invokedSkills.some(skill => skill.name === APP_DESIGN_SKILL)
  const fileDesign = !projectDesign && designPath !== undefined && invokedDesign && (files.length > 0 || legacySave || designData)
  if (!fileDesign && !projectResult && !(projectDesign && (designData || files.length))) {
    const hostActions = readHostActionResult(data, allowedHostActions)
    if (hostActions) return { hostActions }
  }

  if (projectResult || (projectDesign && (data !== undefined || files.length > 0))) {
    if (!projectDesign || drawingRun?.runId !== runId || !invokedDesign || files.length || !projectResult) {
      throw new Error('请由当前绘图会话提交正式双图及复核结果')
    }
    return { diagram: storedDiagramFromDesign(drawingRun.commit(data).design, knowledgeDir), savedProject: true }
  }
  if (fileDesign) {
    if (files.length !== 1 || files[0]?.path !== designPath) {
      throw new Error('本轮未交付当前工作区的 app-design.json')
    }
    if (legacySave?.succeeded === false) throw new Error('本轮保存 app-design.json 失败，请查看工具结果')
    if (!legacySave?.succeeded) throw new Error('本轮未通过 Write 或 Edit 成功保存 app-design.json')
    const diagram = readWorkspaceDesign(designPath, knowledgeDir, true)
    if (!diagram) throw new Error('找不到已交付的 app-design.json')
    return { diagram, savedProject: false }
  }
  if (designData && (!docker || invokedDesign)) {
    return { diagram: storedDiagramFromDesign(parseAppDesign(data), knowledgeDir), savedProject: false }
  }
}
