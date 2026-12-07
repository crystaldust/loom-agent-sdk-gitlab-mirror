/**
 * 保存由 Electron 主进程提交的项目版本。账户图稿只用作首个基线，
 * 正式版本把双图、有效需求、复核和用户确认作为一份记录发布。
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { firstCapabilityGap, parseAppDesign, resolveCapabilityGaps, type AppDesign } from './app-design'
import { diagramSkillRestrictions, validateCatalogDesign, type DiagramCatalog } from './diagram-availability'
import { writePrivateJsonFile } from './settings'

const text = z.string().trim().min(1)
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
const goalSchema = z.strictObject({ id, source: text, condition: text, acceptance: text })
const mustVisitSchema = z.strictObject({ nodeId: id, afterEdgeIds: z.array(text).min(1).optional() })
const legacyGoalSchema = goalSchema.extend({ mustVisit: mustVisitSchema.optional() })
const reviewSchema = z.strictObject({
  goalId: id, status: z.enum(['met', 'unmet', 'pending']), note: text,
  workflowNodeIds: z.array(id).optional(),
  workflowEdgeIds: z.array(text).optional(),
  skillIds: z.array(id).optional(),
  mustVisit: mustVisitSchema.optional(),
  outsideScopeEdgeIds: z.array(text).optional(),
})
const changeSchema = z.strictObject({ goalId: id, after: legacyGoalSchema.transform(requirementOnly).nullable() })
const confirmationSchema = z.strictObject({ interactionId: text, option: text, changes: z.array(changeSchema) })
const content = {
  design: z.unknown(), goals: z.array(legacyGoalSchema).min(1), review: z.array(reviewSchema),
}
export const PROJECT_DESIGN_RESULT_KIND = 'app-design-result'
const resultSchema = z.strictObject({ kind: z.literal(PROJECT_DESIGN_RESULT_KIND), baseRevision: text.nullable(), ...content })
const versionSchema = z.strictObject({
  revision: text, ...content, confirmations: z.array(confirmationSchema),
})
export const goalProposalSchema = z.strictObject({
  baseRevision: text.nullable(), question: text,
  options: z.array(z.strictObject({ label: text, changes: z.array(changeSchema) })).min(2).max(4),
})

export type Goal = z.infer<typeof goalSchema>
export type GoalChange = z.infer<typeof changeSchema>
export type GoalConfirmation = z.infer<typeof confirmationSchema>
type Review = z.infer<typeof reviewSchema>
export type ProjectDesignVersion = {
  revision: string | null
  design: AppDesign | null
  goals: Goal[]
  review: Review[]
}

const versionName = /^(\d+)\.json$/
export const maxDesignJsonBytes = 2 * 1024 * 1024
export const emptyAccountDesign = 'null\n'

function requirementOnly({ id, source, condition, acceptance }: Goal): Goal {
  return { id, source, condition, acceptance }
}

/** 兼容旧版本中写在 goal 的必经引用，统一迁入复核证据。 */
function normalizeGoalReview({ goals, review }: Pick<z.infer<typeof resultSchema>, 'goals' | 'review'>) {
  const legacyRules = new Map(goals.map(goal => [goal.id, goal.mustVisit]))
  return {
    goals: goals.map(requirementOnly),
    review: review.map(item => {
      const mustVisit = item.mustVisit ?? legacyRules.get(item.goalId)
      return mustVisit ? { ...item, mustVisit } : item
    }),
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function projectDesignStorageRoot(homeDir: string, userData: string): string {
  return join(realpathSync(homeDir), '.loom', 'agent-sdk', 'electron-demo', hash(realpathSync(userData)))
}

export function projectDesignDirectory(root: string, workspace: string, userId?: string): string {
  return join(root, hash(JSON.stringify([userId ?? null, workspace])))
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** 正式存储不能落在绘图 Runtime 自动放行的任何根目录内。 */
export function assertProjectDesignIsolation(storeRoot: string, toolRoots: string[]): void {
  const existing = lstatSync(storeRoot, { throwIfNoEntry: false })
  if (existing && (!existing.isDirectory() || realpathSync(storeRoot) !== storeRoot)) {
    throw new Error('正式设计存储目录已变化')
  }
  for (const root of toolRoots) {
    const real = realpathSync(root)
    if (within(real, storeRoot) || within(storeRoot, real)) {
      throw new Error('绘图工具目录与正式设计存储重合，请选择项目专用工作区')
    }
  }
}

/** 读取交互提议和项目版本时拒绝链接、特殊文件及超大输入。 */
export function readDesignJson(path: string, maxBytes = maxDesignJsonBytes): string | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.size > maxBytes || realpathSync(path) !== path) {
    throw new Error(`设计数据必须是指定位置的普通文件，且不得超过 ${maxBytes / 1024 / 1024} MiB`)
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > maxBytes) {
      throw new Error('设计文件在读取前已变化')
    }
    const buffer = Buffer.alloc(opened.size + 1)
    let length = 0
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null)
      if (count === 0) break
      length += count
    }
    if (length !== opened.size) throw new Error('设计文件大小在读取时已变化')
    return buffer.toString('utf8', 0, length)
  } finally {
    closeSync(fd)
  }
}

export function readAccountDesignJson(path: string): string | undefined {
  const raw = readDesignJson(path)
  return raw === emptyAccountDesign ? undefined : raw
}

/** 保存时只对照用户选中的目标改动，业务复核结果由 Agent 随图提交。 */
function checkGoalConfirmations(base: Goal[], goals: Goal[], confirmations: GoalConfirmation[]): void {
  const expected = new Map(base.map(goal => [goal.id, goal]))
  const controlledIds = new Set(expected.keys())
  for (const { changes } of confirmations) {
    for (const { goalId, after } of changes) {
      controlledIds.add(goalId)
      if (after) expected.set(goalId, after)
      else expected.delete(goalId)
    }
  }
  const submitted = new Map(goals.map(goal => [goal.id, goal]))
  for (const id of controlledIds) {
    if (!isDeepStrictEqual(submitted.get(id), expected.get(id))) {
      throw new Error(`需求目标 ${id} 与本轮用户确认不一致`)
    }
  }
}

/** 校验复核所声称的证据。分支范围取显式出口，避免共享判断节点引入其他分支。 */
function checkReviewEvidence(base: ProjectDesignVersion, version: ProjectDesignVersion & { design: AppDesign },
  catalog?: DiagramCatalog): void {
  const { nodes, edges } = version.design.workflow
  const byNode = new Map(nodes.map(node => [node.id, node]))
  const byEdge = new Map(edges.map(edge => [edge.id, edge]))
  const skills = new Set(version.design.systemDesign.nodes.map(node => node.id))
  const start = nodes.find(node => node.data.kind === 'start')!.id
  const end = nodes.find(node => node.data.kind === 'end')!.id
  const outgoing = new Map<string, string[]>()
  for (const edge of edges) {
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    outgoing.get(edge.source)!.push(edge.target)
  }
  const priorGoals = new Map(base.goals.map(goal => [goal.id, goal]))
  const priorReview = new Map(base.review.map(item => [item.goalId, item]))
  const priorEdges = new Map(base.design?.workflow.edges.map(edge => [edge.id, edge]))
  const reviews = new Map(version.review.map(item => [item.goalId, item]))
  const gaps = catalog && resolveCapabilityGaps(version.design.systemDesign, diagramSkillRestrictions(version.design.systemDesign, catalog))
  for (const goal of version.goals) {
    const item = reviews.get(goal.id)!
    const nodeIds = item.workflowNodeIds ?? []
    const edgeIds = item.workflowEdgeIds ?? []
    const skillIds = item.skillIds ?? []
    const rule = item.mustVisit
    const previous = isDeepStrictEqual(goal, priorGoals.get(goal.id)) ? priorReview.get(goal.id) : undefined
    const label = `目标 ${goal.id}`
    for (const [ids, known, field] of [
      [nodeIds, byNode, 'workflowNodeIds'], [edgeIds, byEdge, 'workflowEdgeIds'], [skillIds, skills, 'skillIds'],
      [item.outsideScopeEdgeIds ?? [], byEdge, 'outsideScopeEdgeIds'],
    ] as const) {
      const missing = ids.find(id => !known.has(id))
      if (missing !== undefined) throw new Error(`${label} 的 ${field} 引用了不存在的 ${missing}`)
    }
    if (previous?.mustVisit && (!rule || (!previous.mustVisit.afterEdgeIds && rule.afterEdgeIds))) {
      throw new Error(`${label} 须保留原范围的必经校验，请更新 review.mustVisit`)
    }
    if (rule) {
      if (byNode.get(rule.nodeId)?.data.kind !== 'task') throw new Error(`${label} 的必经节点 ${rule.nodeId} 必须是任务节点`)
      const from = rule.afterEdgeIds?.map(id => {
        const edge = byEdge.get(id)
        if (!edge) throw new Error(`${label} 的必经分支 ${id} 已失效，请更新 review.mustVisit.afterEdgeIds`)
        if (item.outsideScopeEdgeIds?.includes(id)) throw new Error(`${label} 的必经分支 ${id} 不能同时被排除`)
        return edge.target
      }) ?? [start]
      if (rule.afterEdgeIds && previous?.mustVisit?.afterEdgeIds) {
        const included = new Set(rule.afterEdgeIds)
        const matched = new Set<string>()
        for (const id of new Set(previous.mustVisit.afterEdgeIds)) {
          const old = priorEdges.get(id)
          let retained = byEdge.get(id)
          if (!retained && old) {
            const equivalents = edges.filter(edge => edge.source === old.source && edge.label === old.label)
            if (equivalents.length === 1) retained = equivalents[0]
          }
          if (!retained || matched.has(retained.id)) {
            throw new Error(`${label} 无法确认原适用出口 ${id}，请保留出口 ID 或在原节点保留唯一同条件出口`)
          }
          if (!included.has(retained.id)) throw new Error(`${label} 的必经校验须覆盖出口 ${retained.id}`)
          matched.add(retained.id)
        }
      }
      // 跳过必经任务后仍能到达终点，说明存在漏做路径。
      const seen = new Set([rule.nodeId])
      for (const node of from) {
        if (seen.has(node)) continue
        if (node === end) throw new Error(`${label} 有路径可绕过必经任务 ${rule.nodeId}。请复核：${goal.acceptance}`)
        seen.add(node)
        for (const target of outgoing.get(node) ?? []) from.push(target)
      }
    }
    if (gaps) {
      if (item.status === 'pending') throw new Error(`${label} 请根据技能清单复核为 met 或 unmet`)
      const evidenceNodes = new Set(nodeIds)
      if (rule) evidenceNodes.add(rule.nodeId)
      for (const id of edgeIds) {
        const { source, target } = byEdge.get(id)!
        evidenceNodes.add(source)
        evidenceNodes.add(target)
      }
      const evidence = [...skillIds, ...Array.from(evidenceNodes).flatMap(id => byNode.get(id)?.data.skillIds ?? [])]
      const reason = firstCapabilityGap(gaps, evidence)
      if (item.status === 'met' && reason) throw new Error(`${label} 依赖缺失能力，应标为 unmet：${reason}`)
    }
    if (item.status === 'met' && !nodeIds.length && !edgeIds.length && !skillIds.length && !rule) {
      throw new Error(`${label} 缺少图上复核证据`)
    }
  }
}

export class ProjectDesignStore {
  constructor(private readonly directory: string, private readonly accountPath: string) {}

  private latestVersion(): number {
    const info = lstatSync(this.directory, { throwIfNoEntry: false })
    if (info && (!info.isDirectory() || realpathSync(this.directory) !== this.directory)) {
      throw new Error('正式设计目录已变化')
    }
    return info ? readdirSync(this.directory).flatMap(name => {
      const number = versionName.exec(name)?.[1]
      return number === undefined ? [] : [Number(number)]
    }).reduce((max, value) => Math.max(max, value), 0) : 0
  }

  private currentRevision(): string | null {
    const latest = this.latestVersion()
    if (latest) return String(latest)
    const legacy = readAccountDesignJson(this.accountPath)
    return legacy === undefined ? null : `legacy:${hash(legacy)}`
  }

  read(): ProjectDesignVersion {
    const latest = this.latestVersion()
    if (latest) {
      const raw = readDesignJson(join(this.directory, `${latest}.json`))
      const version = versionSchema.parse(JSON.parse(raw ?? 'null'))
      if (version.revision !== String(latest)) throw new Error('正式图的版本号与存储位置不一致')
      return { revision: version.revision, design: parseAppDesign(version.design), ...normalizeGoalReview(version) }
    }
    const legacy = readAccountDesignJson(this.accountPath)
    return legacy === undefined ? { revision: null, design: null, goals: [], review: [] }
      : { revision: `legacy:${hash(legacy)}`, design: parseAppDesign(JSON.parse(legacy)), goals: [], review: [] }
  }

  /** 工具执行期间核对正式成果及图上证据，校验不写入正式版本。 */
  verify(base: ProjectDesignVersion, input: unknown, confirmations: GoalConfirmation[], catalog?: DiagramCatalog): void {
    this.prepareVersion(base, input, confirmations, catalog)
  }

  private prepareVersion(base: ProjectDesignVersion, input: unknown, confirmations: GoalConfirmation[], catalog?: DiagramCatalog) {
    const parsed = resultSchema.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw new Error(`${issue.path.join('.') || '绘图成果'} 格式无效：${issue.message}`)
    }
    const { baseRevision, design: inputDesign } = parsed.data
    if (baseRevision !== base.revision) throw new Error('绘图成果的基线版本与本轮读取的版本不一致')
    if (this.currentRevision() !== baseRevision) throw new Error('项目设计已更新，请基于最新版本重新复核')
    if (!inputDesign || typeof inputDesign !== 'object' || !('schemaVersion' in inputDesign)
      || inputDesign.schemaVersion !== 2) throw new Error('正式双图必须使用 app-design v2')
    const design = parseAppDesign(inputDesign)
    validateCatalogDesign(design, catalog)
    const { goals, review } = normalizeGoalReview(parsed.data)
    const goalIds = new Set(goals.map(goal => goal.id))
    const reviewIds = new Set(review.map(item => item.goalId))
    if (goalIds.size !== goals.length || reviewIds.size !== review.length || goalIds.size !== reviewIds.size
      || goals.some(goal => !reviewIds.has(goal.id))) {
      throw new Error('每个需求目标必须且只能附一条复核记录')
    }
    checkGoalConfirmations(base.goals, goals, confirmations)
    const revision = String((baseRevision && /^\d+$/.test(baseRevision) ? Number(baseRevision) : 0) + 1)
    const version = { revision, design, goals, review, confirmations }
    if (Buffer.byteLength(JSON.stringify(version, null, 2) + '\n') > maxDesignJsonBytes) {
      throw new Error('绘图成果超过 2 MiB')
    }
    checkReviewEvidence(base, version, catalog)
    return version
  }

  /** 保存时重新核对项目版本和用户授权，使用排他链接原子保存。 */
  commit(base: ProjectDesignVersion, input: unknown, confirmations: GoalConfirmation[], catalog?: DiagramCatalog): ProjectDesignVersion & { design: AppDesign } {
    const version = this.prepareVersion(base, input, confirmations, catalog)
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    if (realpathSync(this.directory) !== this.directory) throw new Error('正式设计目录已变化')
    const staged = join(this.directory, `.version-${randomUUID()}`)
    try {
      writePrivateJsonFile(staged, version)
      // 首次提交还要防止账户基线在准备落盘期间发生变化。
      if (this.currentRevision() !== base.revision) throw new Error('项目设计已更新，请基于最新版本重新复核')
      linkSync(staged, join(this.directory, `${version.revision}.json`))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('项目设计已由其他会话更新，请重新复核')
      throw error
    } finally {
      try {
        rmSync(staged, { force: true })
      } catch (error) {
        // 版本发布后，临时副本清理失败不改变提交结果。
        console.warn('ELECTRON_PROJECT_DESIGN_CLEANUP_FAILED:', (error as NodeJS.ErrnoException).code ?? 'cleanup failed')
      }
    }
    const { revision, design, goals, review } = version
    return { revision, design, goals, review }
  }
}
