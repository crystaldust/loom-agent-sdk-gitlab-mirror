/**
 * 为 Agent 提供本轮开始时的当前设计，并记录需求变更授权与取消。只有 SDK 交互完成事件能确认选项，
 * 模型对话和成果内容都不能代替用户回执。
 */
import type { InteractionResponse, PendingInteraction } from '@loom/agent-sdk'
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { goalProposalSchema, readDesignJson, type Goal, type GoalChange, type GoalConfirmation, type ProjectDesignStore } from './project-design'
import { writePrivateJsonFile } from './settings'
import { readDiagramCatalog, type DiagramCatalog } from './diagram-availability'

type Question = Extract<PendingInteraction, { kind: 'question' }>
type DrawingQuestion = Question & {
  goalChangeDetails?: Array<{ label: string; changes: Array<{ before: Goal | null; after: Goal | null }> }>
}
type BoundQuestion = {
  display: DrawingQuestion
  options?: Map<string, GoalChange[]>
  canCancel: boolean
  responding?: GoalConfirmation | 'cancel' | null
}
const cancelOption = '取消本次变更'

/** 会话绑定固定入口，每轮提供独立的图稿基线和提议文件。 */
export class DrawingSessionWorkspace {
  readonly contextPath: string
  readonly directory: string

  constructor(workspace: string, private readonly authoringSource: string) {
    this.directory = mkdtempSync(join(realpathSync(workspace), '.loom-drawing-session-'))
    this.contextPath = join(this.directory, 'drawing-context.json')
  }

  start(store: ProjectDesignStore, catalog: DiagramCatalog | null, previousSaveError?: string): DrawingRun {
    if (realpathSync(this.directory) !== this.directory) throw new Error('绘图会话目录已变化')
    return new DrawingRun(store, this.directory, catalog, {
      path: this.contextPath, authoringSource: this.authoringSource, previousSaveError,
    })
  }

  dispose(): void {
    rmSync(this.directory, { recursive: true, force: true })
  }
}

export class DrawingRun {
  readonly base
  readonly currentDesignPath: string
  readonly proposalPath: string
  readonly confirmations = new Map<string, GoalConfirmation>()
  runId?: string
  skillInvoked = false
  private readonly directory: string
  private readonly questions = new Map<string, BoundQuestion>()
  private cancelled = false
  private disposed = false

  readonly catalog?: DiagramCatalog | null

  constructor(readonly store: ProjectDesignStore, workspace: string, catalog?: DiagramCatalog | null,
    private readonly context?: { path: string; authoringSource?: string; previousSaveError?: string }) {
    this.base = store.read()
    this.directory = mkdtempSync(join(workspace, '.loom-drawing-'))
    this.currentDesignPath = join(this.directory, 'current-design.json')
    this.proposalPath = join(this.directory, 'goal-proposal.json')
    try {
      this.catalog = catalog
      if (context && catalog) {
        copyFileSync(catalog.path, join(this.directory, basename(catalog.path)))
        this.catalog = readDiagramCatalog(this.directory) ?? null
      }
      writePrivateJsonFile(this.currentDesignPath, this.base)
      if (context) {
        const authoringPath = join(this.directory, 'authoring.md')
        if (context.authoringSource) copyFileSync(context.authoringSource, authoringPath)
        writePrivateJsonFile(context.path, {
          currentDesignPath: this.currentDesignPath,
          proposalPath: this.proposalPath,
          baseRevision: this.base.revision,
          catalogPath: this.catalog?.path,
          authoringPath: context.authoringSource ? authoringPath : undefined,
          previousSaveError: context.previousSaveError,
        })
      }
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  captureQuestion(interaction: Question): DrawingQuestion {
    const [question] = interaction.questions
    const canCancel = interaction.questions.length === 1 && !question.multiSelect
      && question.options?.some(option => option.label === cancelOption) === true
    const proposal = this.bindGoalProposal(interaction)
    const display = proposal?.display ?? interaction
    if (canCancel || proposal) {
      this.questions.set(interaction.interactionId, { display, options: proposal?.options, canCancel })
    }
    return display
  }

  private bindGoalProposal(interaction: Question): Pick<BoundQuestion, 'display' | 'options'> | undefined {
    let raw: string | undefined
    try {
      raw = readDesignJson(this.proposalPath)
    } catch {
      return
    }
    if (raw === undefined) return
    // 每份提议只能关联一次。绑定后以宿主副本为准，工作区内的副本可以继续被 Agent 编辑。
    try {
      rmSync(this.proposalPath)
      const proposal = goalProposalSchema.parse(JSON.parse(raw))
      const question = interaction.questions[0]
      if (proposal.baseRevision !== this.base.revision || interaction.questions.length !== 1 || question.multiSelect
        || question.question !== proposal.question || question.options?.length !== proposal.options.length
        || !proposal.options.every((option, index) => option.label === question.options![index].label
          && new Set(option.changes.map(change => change.goalId)).size === option.changes.length
          && option.changes.every(change => change.after === null || change.after.id === change.goalId))) return

      // 详情使用真正绑定的前后值，原问句保留给卡片正文。
      const current = new Map(this.base.goals.map(goal => [goal.id, goal]))
      for (const confirmation of this.confirmations.values()) {
        for (const change of confirmation.changes) {
          if (change.after) current.set(change.goalId, change.after)
          else current.delete(change.goalId)
        }
      }
      // 旧格式可能把改边放进提议。归一化后只有真正的需求差异才进入授权回执。
      const options = proposal.options.map(option => ({
        ...option,
        changes: option.changes.filter(({ goalId, after }) => !isDeepStrictEqual(current.get(goalId) ?? null, after)),
      }))
      const goalChangeDetails = options.filter(option => option.changes.length > 0).map(({ label, changes }) => ({
        label, changes: changes.map(({ goalId, after }) => ({ before: current.get(goalId) ?? null, after })),
      }))
      if (goalChangeDetails.length === 0) return
      return {
        display: { ...interaction, goalChangeDetails },
        options: new Map(options.map(option => [option.label, option.changes])),
      }
    } catch {
      // 普通澄清仍允许作答，缺少可验证提议时不会得到修改既有目标的授权。
      return
    }
  }

  display(interaction: PendingInteraction): PendingInteraction {
    return this.questions.get(interaction.interactionId)?.display ?? interaction
  }

  private assertAcceptingSubmission(): void {
    if (this.disposed) throw new Error('本轮绘图已结束')
    if (this.cancelled) throw new Error('用户已取消本轮改图，请直接回复取消结果')
    if (this.catalog === null) throw new Error('无法读取模组技能清单，本轮无法提交双图')
  }

  verify(data: unknown): void {
    this.assertAcceptingSubmission()
    this.store.verify(this.base, data, [...this.confirmations.values()], this.catalog ?? undefined)
  }

  /** 本轮结束时使用本轮读取的版本和已生效的用户选择保存正式成果。 */
  commit(data: unknown) {
    this.assertAcceptingSubmission()
    return this.store.commit(this.base, data, [...this.confirmations.values()], this.catalog ?? undefined)
  }

  async respond<T>(response: InteractionResponse, submit: () => Promise<T>): Promise<T> {
    const question = response.kind === 'question' ? this.questions.get(response.interactionId) : undefined
    if (!question || question.responding !== undefined || response.kind !== 'question') return submit()
    const answer = response.answers?.[question.display.questions[0].id]
    const changes = typeof answer === 'string' ? question.options?.get(answer) : undefined
    if (question.canCancel && answer === cancelOption) {
      question.responding = 'cancel'
    } else {
      question.responding = typeof answer === 'string' && changes?.length
        ? { interactionId: response.interactionId, option: answer, changes } : null
    }
    try {
      return await submit()
    } finally {
      question.responding = undefined
    }
  }

  resolve(interactionId: string, resolution: 'responded' | 'cancelled'): void {
    const selection = this.questions.get(interactionId)?.responding
    this.questions.delete(interactionId)
    if (resolution !== 'responded') return
    if (selection === 'cancel') this.cancelled = true
    else if (selection) this.confirmations.set(interactionId, selection)
  }

  dispose(): void {
    this.disposed = true
    // 收回本轮入口和临时文件。正式版本由 ProjectDesignStore 单独维护。
    try {
      if (this.context) rmSync(this.context.path, { force: true })
    } finally {
      rmSync(this.directory, { recursive: true, force: true })
    }
  }
}
