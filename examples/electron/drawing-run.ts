/**
 * 为 Agent 提供本轮开始时的当前设计，并记录需求变更授权。只有 SDK 交互完成事件能确认选项，
 * 模型对话和成果内容都不能代替用户回执。
 */
import type { InteractionResponse, PendingInteraction } from '@loom/agent-sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { goalProposalSchema, readDesignJson, type Goal, type GoalChange, type GoalConfirmation, type ProjectDesignStore } from './project-design'
import { writePrivateJsonFile } from './settings'

type Question = Extract<PendingInteraction, { kind: 'question' }>
type DrawingQuestion = Question & {
  goalChangeDetails?: Array<{ label: string; changes: Array<{ before: Goal | null; after: Goal | null }> }>
}
type BoundQuestion = { display: DrawingQuestion; options: Map<string, GoalChange[]>; responding?: GoalConfirmation | null }

export class DrawingRun {
  readonly base
  readonly currentDesignPath: string
  readonly proposalPath: string
  readonly confirmations = new Map<string, GoalConfirmation>()
  runId?: string
  private readonly directory: string
  private readonly questions = new Map<string, BoundQuestion>()
  private disposed = false

  constructor(readonly store: ProjectDesignStore, workspace: string) {
    this.base = store.read()
    this.directory = mkdtempSync(join(workspace, '.loom-drawing-'))
    this.currentDesignPath = join(this.directory, 'current-design.json')
    this.proposalPath = join(this.directory, 'goal-proposal.json')
    try {
      writePrivateJsonFile(this.currentDesignPath, this.base)
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  captureQuestion(interaction: Question): DrawingQuestion {
    let raw: string | undefined
    try {
      raw = readDesignJson(this.proposalPath)
    } catch {
      return interaction
    }
    if (raw === undefined) return interaction
    // 每份提议只能关联一次。绑定后以宿主副本为准，工作区内的副本可以继续被 Agent 编辑。
    try {
      rmSync(this.proposalPath)
      const proposal = goalProposalSchema.parse(JSON.parse(raw))
      const question = interaction.questions[0]
      if (proposal.baseRevision !== this.base.revision || interaction.questions.length !== 1 || question.multiSelect
        || question.question !== proposal.question || question.options?.length !== proposal.options.length
        || !proposal.options.every((option, index) => option.label === question.options![index].label
          && new Set(option.changes.map(change => change.goalId)).size === option.changes.length
          && option.changes.every(change => change.after === null || change.after.id === change.goalId))) return interaction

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
      if (goalChangeDetails.length === 0) return interaction
      const display: DrawingQuestion = {
        ...interaction,
        goalChangeDetails,
      }
      this.questions.set(interaction.interactionId, {
        display, options: new Map(options.map(option => [option.label, option.changes])),
      })
      return display
    } catch {
      // 普通澄清仍允许作答，缺少可验证提议时不会得到修改既有目标的授权。
      return interaction
    }
  }

  display(interaction: PendingInteraction): PendingInteraction {
    return this.questions.get(interaction.interactionId)?.display ?? interaction
  }

  /** 本轮结束时使用本轮读取的版本和已生效的用户选择保存正式成果。 */
  commit(data: unknown) {
    if (this.disposed) throw new Error('本轮绘图已结束')
    return this.store.commit(this.base, data, [...this.confirmations.values()])
  }

  async respond<T>(response: InteractionResponse, submit: () => Promise<T>): Promise<T> {
    const question = response.kind === 'question' ? this.questions.get(response.interactionId) : undefined
    if (!question || question.responding !== undefined || response.kind !== 'question') return submit()
    const answer = response.answers?.[question.display.questions[0].id]
    const changes = typeof answer === 'string' ? question.options.get(answer) : undefined
    question.responding = typeof answer === 'string' && changes?.length
      ? { interactionId: response.interactionId, option: answer, changes } : null
    try {
      return await submit()
    } finally {
      question.responding = undefined
    }
  }

  resolve(interactionId: string, resolution: 'responded' | 'cancelled'): void {
    const confirmation = this.questions.get(interactionId)?.responding
    this.questions.delete(interactionId)
    if (resolution === 'responded' && confirmation) this.confirmations.set(interactionId, confirmation)
  }

  dispose(): void {
    this.disposed = true
    // 只清理由本轮创建的临时目录。正式版本由 ProjectDesignStore 单独维护。
    rmSync(this.directory, { recursive: true, force: true })
  }
}
