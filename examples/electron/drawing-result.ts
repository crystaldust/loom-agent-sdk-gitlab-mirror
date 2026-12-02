/** 处理绘图提交的校验与正式保存，同时保留常驻助手的文件交付。 */
import type { RunResult, SubmittedResultValidationInput, SubmittedResultValidationOutcome } from '@loom/agent-sdk'
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { APP_DESIGN_SKILL, parseAppDesign, type AppDesign } from './app-design'
import { diagramSkillRestrictions, readDiagramCatalog, validateCatalogDesign, type DiagramCatalog } from './diagram-availability'
import type { DrawingRun } from './drawing-run'
import { readHostActionResult, type HostActionResult } from './host-actions'
import { PROJECT_DESIGN_RESULT_KIND, readDesignJson, type ProjectDesignStore } from './project-design'
import type { StoredDiagram } from './result-history'
import { writePrivateJsonFile } from './settings'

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

function submissionCatalog(knowledgeDir?: string) {
  const catalog = knowledgeDir ? readDiagramCatalog(knowledgeDir) : undefined
  if (!catalog) throw new Error('无法读取模组技能清单，本轮无法提交双图')
  return catalog
}

export function readWorkspaceDesign(path: string, knowledgeDir?: string, requireV2 = false): StoredDiagram | undefined {
  workspaceDesignStat(path)
  const json = readDesignJson(path)
  if (json === undefined) return
  const data = JSON.parse(json)
  if (requireV2 && data?.schemaVersion !== 2) throw new Error('本轮设计文件须使用 app-design v2')
  const design = parseAppDesign(data)
  const catalog = requireV2 ? submissionCatalog(knowledgeDir) : knowledgeDir ? readDiagramCatalog(knowledgeDir) : undefined
  if (requireV2) validateCatalogDesign(design, catalog)
  return diagramFromCatalog(design, catalog)
}

/** Runtime edits a session draft. Only a validated result updates the account design. */
export class AssistantDrawingDraft {
  readonly path: string
  private readonly directory: string
  private original?: string

  constructor(private readonly accountPath: string) {
    workspaceDesignStat(accountPath)
    this.directory = mkdtempSync(join(dirname(accountPath), '.assistant-drawing-'))
    this.path = join(this.directory, 'app-design.json')
  }

  reset(): void {
    workspaceDesignStat(this.accountPath)
    this.original = readDesignJson(this.accountPath)
    if (realpathSync(this.directory) !== this.directory) throw new Error('会话绘图目录已变化')
    rmSync(this.path, { force: true })
    if (this.original !== undefined) writeFileSync(this.path, this.original, { flag: 'wx', mode: 0o600 })
  }

  commit(design: AppDesign): void {
    workspaceDesignStat(this.accountPath)
    if (readDesignJson(this.accountPath) !== this.original) {
      throw new Error('账户设计已更新，请基于最新双图重新提交')
    }
    writePrivateJsonFile(this.accountPath, design)
  }

  dispose(): void {
    rmSync(this.directory, { recursive: true, force: true })
  }
}

function diagramFromCatalog(data: AppDesign, catalog?: DiagramCatalog): StoredDiagram {
  return { data, skillRestrictions: diagramSkillRestrictions(data.systemDesign, catalog) }
}

export function storedDiagramFromDesign(data: AppDesign, knowledgeDir?: string): StoredDiagram {
  return diagramFromCatalog(data, knowledgeDir ? readDiagramCatalog(knowledgeDir) : undefined)
}

/** 在工具调用期间检查所属轮次及成果，失败原因交还 Agent 当轮处理。 */
export function validateDrawingSubmission(project: ProjectDesignStore, context: DrawingContext | undefined,
  { runId, data, filesCount }: SubmittedResultValidationInput): SubmittedResultValidationOutcome {
  const drawing = context?.drawingRun
  if (context?.projectDesign !== project || drawing?.store !== project || drawing.runId !== runId) {
    return { ok: false, error: '当前绘图轮次没有可用的项目版本' }
  }
  if (filesCount) return { ok: false, error: '项目绘图需要把双图和复核放在 submit_result.data，省略 files' }
  if (readHostActionResult(data, context.allowedHostActions)) return { ok: true }
  try {
    drawing.verify(data)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

type CompletedDrawingOutput = { hostActions: HostActionResult } | { diagram: StoredDiagram; savedProject: boolean }

/** 成功终态分别处理宿主动作、项目正式成果及旧版交付，再返回界面所需的数据。 */
export function completeDrawingResult({ runId, result }: { runId: string; result: RunResult }, {
  projectDesign, drawingRun, assistantDraft, allowedHostActions,
}: DrawingContext & { assistantDraft?: AssistantDrawingDraft }, {
  legacySave, docker, knowledgeDir,
}: { legacySave?: { succeeded?: boolean }; docker: boolean; knowledgeDir?: string }): CompletedDrawingOutput | undefined {
  const { status, data, files, invokedSkills } = result
  if (status !== 'completed') return

  const kind = data && typeof data === 'object' && 'kind' in data ? data.kind : undefined
  const designData = kind === 'app-design'
  const projectResult = kind === PROJECT_DESIGN_RESULT_KIND
  const invokedDesign = invokedSkills.some(skill => skill.name === APP_DESIGN_SKILL)
  const submittedDraft = assistantDraft && files.some(file => file.path === assistantDraft.path)
  const fileDesign = !projectDesign
    && (submittedDraft || (invokedDesign && (files.length > 0 || legacySave || designData)))
  if (!fileDesign && !projectResult && !(projectDesign && (designData || files.length))) {
    const hostActions = readHostActionResult(data, allowedHostActions)
    if (hostActions) return { hostActions }
  }

  if (projectResult || (projectDesign && (data !== undefined || files.length > 0))) {
    if (!projectDesign || drawingRun?.store !== projectDesign || drawingRun.runId !== runId || files.length || !projectResult) {
      throw new Error('请由当前绘图会话提交正式双图及复核结果')
    }
    return { diagram: diagramFromCatalog(drawingRun.commit(data).design, drawingRun.catalog ?? undefined), savedProject: true }
  }
  if (fileDesign) {
    if (!assistantDraft) throw new Error('当前会话没有可用的绘图工作区')
    if (files.length !== 1 || files[0]?.path !== assistantDraft.path) {
      throw new Error('提交的双图文件路径与当前账户的设计路径不一致，请重新保存并提交')
    }
    if (legacySave?.succeeded === false) throw new Error('本轮保存 app-design.json 失败，请查看工具结果')
    if (!legacySave?.succeeded) throw new Error('本轮未通过 Write 或 Edit 成功保存 app-design.json')
    const diagram = readWorkspaceDesign(assistantDraft.path, knowledgeDir, true)
    if (!diagram) throw new Error('找不到已交付的 app-design.json')
    assistantDraft.commit(diagram.data)
    return { diagram, savedProject: false }
  }
  if (designData && (!docker || invokedDesign)) {
    const design = parseAppDesign(data)
    const catalog = submissionCatalog(knowledgeDir)
    validateCatalogDesign(design, catalog)
    return { diagram: diagramFromCatalog(design, catalog), savedProject: false }
  }
}
