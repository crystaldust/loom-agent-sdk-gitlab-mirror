/**
 * 为 Agent 提供本轮开始时的当前设计，并记录需求变更授权与取消。只有 SDK 交互完成事件能确认选项，
 * 模型对话和成果内容都不能代替用户回执。
 */
import type { InteractionResponse, PendingInteraction } from '@loom/agent-sdk'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { goalProposalSchema, readDesignJson, type Goal, type GoalChange, type GoalConfirmation, type ProjectDesignStore } from './project-design'
import { writePrivateFile, writePrivateJsonFile } from './settings'
import type { DiagramCatalog } from './diagram-availability'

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
const goalMismatchPattern = /^需求目标 (.+) 与本轮用户确认不一致$/

function normalizeMatchText(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/：/g, ':')
    .replace(/，/g, ',')
    .replace(/[？?！!。，,：:；;\s]+$/g, '')
}

const uiTagPattern = /\s*\((?:推荐|默认|选填|可选|建议|首选|recommended|default|optional)\)\s*$/i

function stripUiAnnotation(value: string): string {
  let current = normalizeMatchText(value)
  while (true) {
    const stripped = current.replace(uiTagPattern, '').trim()
    if (stripped === current || stripped.length < 2) break
    current = stripped
  }
  return current
}

function questionsMatch(proposalQuestion: string, askedQuestion: string): boolean {
  const p = normalizeMatchText(proposalQuestion)
  const q = normalizeMatchText(askedQuestion)
  if (p === q) return true
  if (p.length >= 6 && q.length >= 6 && (p.includes(q) || q.includes(p))) return true
  return false
}

const polarityPattern = /不保留|保留|跳过|取消|移除|删除|去掉|省略|不|免|无|非|未/g

function polaritySequence(value: string): string {
  return (value.match(polarityPattern) ?? []).join('|')
}

function splitCompactClauses(value: string): string[] {
  return stripUiAnnotation(value)
    .split(/[，,。；;：:()]+/)
    .map(clause => clause.replace(/[\s、·\-—"'“”‘’「」『』【】[\]]/g, '').toLowerCase())
    .filter(Boolean)
}

function clausesContiguousMatch(clauseA: string, clauseB: string): boolean {
  const [shorter, longer] = clauseA.length <= clauseB.length ? [clauseA, clauseB] : [clauseB, clauseA]
  if (shorter.length < 4 || shorter.length / longer.length < 0.5) return false
  return longer.includes(shorter)
}

function abbreviatedLabelsMatch(proposalLabel: string, askedLabel: string): boolean {
  const pClean = stripUiAnnotation(proposalLabel)
  const qClean = stripUiAnnotation(askedLabel)
  if (polaritySequence(pClean) !== polaritySequence(qClean)) {
    return false
  }
  const pClauses = splitCompactClauses(pClean)
  const qClauses = splitCompactClauses(qClean)
  if (pClauses.length === 0 || pClauses.length !== qClauses.length) return false
  return pClauses.every((pClause, idx) => clausesContiguousMatch(pClause, qClauses[idx]))
}

type ProposalOption = { label: string; description?: string; changes: GoalChange[] }
type AskedOption = { label: string; description?: string }

function isCancelOptionLabel(value: string): boolean {
  const norm = stripUiAnnotation(value)
  return norm === cancelOption || (norm.startsWith(`${cancelOption}(`) && norm.endsWith(')'))
}

function hasDuplicateOptionLabels(options: ReadonlyArray<{ label: string }>): boolean {
  const seenRaw = new Set<string>()
  const seenNormalized = new Set<string>()
  for (const option of options) {
    const raw = option.label.trim()
    const normalized = stripUiAnnotation(option.label)
    if (!raw || seenRaw.has(raw) || seenNormalized.has(normalized)) return true
    seenRaw.add(raw)
    seenNormalized.add(normalized)
  }
  return false
}

function alignProposalOptions(proposalOptions: ProposalOption[], askedOptions: AskedOption[]): ProposalOption[] | undefined {
  if (hasDuplicateOptionLabels(proposalOptions) || hasDuplicateOptionLabels(askedOptions)) return undefined
  let candidates = proposalOptions
  if (askedOptions.length === proposalOptions.length + 1
    && isCancelOptionLabel(askedOptions[askedOptions.length - 1].label)
    && !proposalOptions.some(option => isCancelOptionLabel(option.label))) {
    candidates = [...proposalOptions, { label: askedOptions[askedOptions.length - 1].label, changes: [] }]
  }

  const matchesStrict = (proposalOpt: ProposalOption, askedOpt: AskedOption): boolean => {
    const pClean = stripUiAnnotation(proposalOpt.label)
    const qClean = stripUiAnnotation(askedOpt.label)
    if (pClean === qClean) return true
    if (askedOpt.description && pClean === stripUiAnnotation(`${askedOpt.label}(${askedOpt.description})`)) return true
    if (proposalOpt.description && qClean === stripUiAnnotation(`${proposalOpt.label}(${proposalOpt.description})`)) return true
    return false
  }

  const matchesWithAbbreviation = (pIdx: number, qIdx: number): boolean => {
    if (matchesStrict(candidates[pIdx], askedOptions[qIdx])) return true
    if (!abbreviatedLabelsMatch(candidates[pIdx].label, askedOptions[qIdx].label)) return false
    // 缩写子序列匹配必须满足双向唯一性，防止跨选项串绑
    const otherAskedMatches = askedOptions.some((other, idx) =>
      idx !== qIdx && (matchesStrict(candidates[pIdx], other) || abbreviatedLabelsMatch(candidates[pIdx].label, other.label)))
    if (otherAskedMatches) return false
    const otherCandidateMatches = candidates.some((other, idx) =>
      idx !== pIdx && (matchesStrict(other, askedOptions[qIdx]) || abbreviatedLabelsMatch(other.label, askedOptions[qIdx].label)))
    return !otherCandidateMatches
  }

  if (candidates.length === askedOptions.length
    && candidates.every((_, index) => matchesWithAbbreviation(index, index))) {
    return candidates.map((option, index) => ({ label: askedOptions[index].label, changes: option.changes }))
  }

  const usedCandidates = new Set<number>()
  const aligned: ProposalOption[] = []
  for (let qIdx = 0; qIdx < askedOptions.length; qIdx++) {
    const askedOpt = askedOptions[qIdx]
    const matchingIndices = candidates
      .map((_, pIdx) => (matchesWithAbbreviation(pIdx, qIdx) ? pIdx : -1))
      .filter(index => index >= 0)
    if (matchingIndices.length === 1 && !usedCandidates.has(matchingIndices[0])) {
      usedCandidates.add(matchingIndices[0])
      aligned.push({ label: askedOpt.label, changes: candidates[matchingIndices[0]].changes })
    } else if (matchingIndices.length === 0 && isCancelOptionLabel(askedOpt.label)) {
      aligned.push({ label: askedOpt.label, changes: [] })
    } else {
      return undefined
    }
  }
  if (candidates.some((candidate, index) => !usedCandidates.has(index) && candidate.changes.length > 0)) {
    return undefined
  }
  return aligned
}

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

  containsPath(workspaceRoot: string, file: string): boolean {
    const target = resolve(workspaceRoot, file)
    const candidates = [target]
    try {
      candidates.push(realpathSync(target))
    } catch {
      try {
        candidates.push(join(realpathSync(dirname(target)), basename(target)))
      } catch {
        // 不存在的上级目录不可能是当前已创建的绘图会话目录。
      }
    }
    const normalize = (value: string) => process.platform === 'linux' ? value : value.toLowerCase()
    const root = normalize(this.directory)
    return candidates.some(candidate => {
      const norm = normalize(candidate)
      return norm === root || norm.startsWith(root + sep)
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
  private readonly directory: string
  private readonly questions = new Map<string, BoundQuestion>()
  private readonly proposalDiagnostics: string[] = []
  private questionsAskedCount = 0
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
      const snapshotPath = catalog && context ? join(this.directory, basename(catalog.path)) : undefined
      if (snapshotPath && catalog) writePrivateFile(snapshotPath, catalog.contents)
      this.catalog = catalog
      writePrivateJsonFile(this.currentDesignPath, this.base)
      if (context) {
        const authoringPath = join(this.directory, 'authoring.md')
        if (context.authoringSource) copyFileSync(context.authoringSource, authoringPath)
        writePrivateJsonFile(context.path, {
          currentDesignPath: this.currentDesignPath,
          proposalPath: this.proposalPath,
          baseRevision: this.base.revision,
          catalogPath: snapshotPath,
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
    this.questionsAskedCount += 1
    const [question] = interaction.questions
    const canCancel = interaction.questions.length === 1 && !question.multiSelect
      && question.options?.some(option => isCancelOptionLabel(option.label)) === true
    const proposal = this.bindGoalProposal(interaction)
    const display = proposal?.display ?? interaction
    if (canCancel || proposal) {
      this.questions.set(interaction.interactionId, { display, options: proposal?.options, canCancel })
    }
    return display
  }

  private readAndConsumeProposalRaw(): { raw?: string; readError?: string } {
    try {
      const direct = readDesignJson(this.proposalPath)
      if (direct !== undefined) {
        rmSync(this.proposalPath, { force: true })
        return { raw: direct }
      }
    } catch (error) {
      rmSync(this.proposalPath, { force: true })
      return { readError: error instanceof Error ? error.message : String(error) }
    }
    if (!this.context) return {}
    const parent = dirname(this.directory)
    if (!basename(parent).startsWith('.loom-drawing-session-')) return {}
    let strayProposalCount = 0
    try {
      const currentName = basename(this.directory)
      for (const name of readdirSync(parent)) {
        if (name === currentName || !name.startsWith('.loom-drawing-')) continue
        const strayDir = join(parent, name)
        try {
          if (existsSync(join(strayDir, 'goal-proposal.json'))) strayProposalCount += 1
        } finally {
          rmSync(strayDir, { recursive: true, force: true })
        }
      }
    } catch {
      return {}
    }
    if (strayProposalCount > 1) {
      return { readError: `检测到多个历史残留目录中的 goal-proposal.json，已全部清理，请重新写入本轮 proposalPath (${this.proposalPath})` }
    }
    if (strayProposalCount === 1) {
      return { readError: `检测到 goal-proposal.json 写到了上一轮已失效的旧目录（已清理），请重新写入本轮 proposalPath (${this.proposalPath})` }
    }
    return {}
  }

  private bindGoalProposal(interaction: Question): Pick<BoundQuestion, 'display' | 'options'> | undefined {
    const tag = `第 ${this.questionsAskedCount} 次提问`
    const { raw, readError } = this.readAndConsumeProposalRaw()
    if (readError) {
      this.proposalDiagnostics.push(`${tag}读取 goal-proposal.json 失败：${readError}`)
      return
    }
    if (raw === undefined) {
      this.proposalDiagnostics.push(`${tag}时未找到 ${this.proposalPath}（若需变更既有目标，必须在调用 AskUserQuestion 之前写入本轮 proposalPath）`)
      return
    }
    // 每份提议只能关联一次。绑定后以宿主副本为准，工作区内的副本可以继续被 Agent 编辑。
    try {
      const proposal = goalProposalSchema.parse(JSON.parse(raw))
      const question = interaction.questions[0]
      if (proposal.baseRevision !== this.base.revision) {
        this.proposalDiagnostics.push(
          `${tag}时 goal-proposal.json 的 baseRevision (${JSON.stringify(proposal.baseRevision)}) 与本轮基线 (${JSON.stringify(this.base.revision)}) 不一致`,
        )
        return
      }
      if (interaction.questions.length !== 1 || question.multiSelect || !question.options?.length) {
        this.proposalDiagnostics.push(`${tag}时目标变更卡必须为单个单选问题（multiSelect: false）并提供选项`)
        return
      }
      if (hasDuplicateOptionLabels(proposal.options) || hasDuplicateOptionLabels(question.options)) {
        this.proposalDiagnostics.push(`${tag}时目标变更卡的选项存在重复 label，各选项 label 必须互不相同`)
        return
      }
      if (!questionsMatch(proposal.question, question.question)) {
        this.proposalDiagnostics.push(`${tag}时 goal-proposal.json 的 question 与 AskUserQuestion 的 question 不一致`)
        return
      }
      const validChanges = proposal.options.every(option =>
        new Set(option.changes.map(change => change.goalId)).size === option.changes.length
        && option.changes.every(change => change.after === null || change.after.id === change.goalId))
      if (!validChanges) {
        this.proposalDiagnostics.push(`${tag}时 goal-proposal.json 中存在重复的 goalId 或 after.id 与 goalId 不一致`)
        return
      }
      const alignedOptions = alignProposalOptions(proposal.options, question.options)
      if (!alignedOptions) {
        this.proposalDiagnostics.push(
          `${tag}时 goal-proposal.json 的选项 (${proposal.options.map(o => JSON.stringify(o.label)).join(', ')}) 与 AskUserQuestion 的选项 (${question.options.map(o => JSON.stringify(o.label)).join(', ')}) 无法对应`,
        )
        return
      }

      // 详情使用真正绑定的前后值，原问句保留给卡片正文。
      const current = new Map(this.base.goals.map(goal => [goal.id, goal]))
      for (const confirmation of this.confirmations.values()) {
        for (const change of confirmation.changes) {
          if (change.after) current.set(change.goalId, change.after)
          else current.delete(change.goalId)
        }
      }
      // 旧格式可能把改边放进提议。归一化后只有真正的需求差异才进入授权回执。
      const options = alignedOptions.map(option => ({
        ...option,
        changes: option.changes.filter(({ goalId, after }) => !isDeepStrictEqual(current.get(goalId) ?? null, after)),
      }))
      const goalChangeDetails = options.filter(option => option.changes.length > 0).map(({ label, changes }) => ({
        label, changes: changes.map(({ goalId, after }) => ({ before: current.get(goalId) ?? null, after })),
      }))
      if (goalChangeDetails.length === 0) {
        this.proposalDiagnostics.push(`${tag}时 goal-proposal.json 中的 changes 与当前生效目标相同，未产生目标变更授权`)
        return
      }
      return {
        display: { ...interaction, goalChangeDetails },
        options: new Map(options.map(option => [option.label, option.changes])),
      }
    } catch (error) {
      // 普通澄清仍允许作答，缺少可验证提议时不会得到修改既有目标的授权。
      const detail = error instanceof Error ? error.message : String(error)
      this.proposalDiagnostics.push(`${tag}时 goal-proposal.json 解析失败：${detail}`)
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
    try {
      this.store.verify(this.base, data, [...this.confirmations.values()], this.catalog ?? undefined)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const matchedGoalId = goalMismatchPattern.exec(message)?.[1]
      if (!matchedGoalId) throw error
      throw new Error(this.describeGoalMismatch(message, matchedGoalId), { cause: error })
    }
  }

  private describeGoalMismatch(baseMessage: string, goalId: string): string {
    const expected = new Map(this.base.goals.map(goal => [goal.id, goal]))
    const confirmedGoalIds = new Set<string>()
    for (const confirmation of this.confirmations.values()) {
      for (const change of confirmation.changes) {
        confirmedGoalIds.add(change.goalId)
        if (change.after) expected.set(change.goalId, change.after)
        else expected.delete(change.goalId)
      }
    }
    const expectedGoal = expected.get(goalId) ?? null
    if (confirmedGoalIds.has(goalId)) {
      return expectedGoal
        ? `${baseMessage}。用户已确认该目标变更，请勿重复提问，直接将 goals 中 ${goalId} 设为已确认对象后重新调用 submit_result：${JSON.stringify(expectedGoal)}`
        : `${baseMessage}。用户已确认移除目标 ${goalId}，请勿重复提问，直接从 goals 和 review 中移除 ${goalId} 后重新调用 submit_result。`
    }
    const details = [...this.proposalDiagnostics]
    if (existsSync(this.proposalPath)) {
      details.push(`检测到 ${this.proposalPath} 在 AskUserQuestion 之后写入（或写入后尚未调用 AskUserQuestion），未完成绑定`)
    }
    const reason = details.length > 0 ? `原因：${details.join('；')}。` : '本轮尚未通过绑定 goal-proposal.json 的提问卡取得该目标的变更授权。'
    const restoreHint = expectedGoal
      ? `（1）若本次改图（如合并步骤、重命名节点、替换设备或局部调整连线）仍满足原目标业务语义，请勿向用户提问，直接将 goals 中 ${goalId} 恢复为本轮基线值 ${JSON.stringify(expectedGoal)}，仅更新 review 中的节点/边/mustVisit 引用后重新提交；`
      : ''
    const proposeHint = `（2）若用户确实要求缩小、修改或删除该既有目标，请先将 { "baseRevision": ${JSON.stringify(this.base.revision)}, "question": "...", "options": [{ "label": "...", "changes": [{ "goalId": ${JSON.stringify(goalId)}, "after": ... }] }, { "label": "取消本次变更", "changes": [] }] } 写入本轮 ${this.proposalPath}，再调用一次单选 AskUserQuestion。`
    return `${baseMessage}。${reason}处理方式：${restoreHint}${proposeHint}`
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
    if (question.canCancel && typeof answer === 'string' && isCancelOptionLabel(answer)) {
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
