/**
 * 将同一账户的双图、有效需求、复核和用户确认作为一份正式记录发布。
 */
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { firstCapabilityGap, parseAppDesign, resolveCapabilityGaps, type AppDesign } from './app-design'
import { diagramSkillRestrictions, validateCatalogDesign, type DiagramCatalog } from './diagram-availability'
import { writePrivateJsonFile } from './settings'

const text = z.string().trim().min(1)
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
const goalSchema = z.strictObject({ id, source: text, condition: text, acceptance: text })
const afterEdgeIdsSchema = z.array(text).transform(items => (items.length ? items : undefined)).optional()
type MustVisitRule = { nodeId: string; nodeIds?: string[]; afterEdgeIds?: string[] }
const mustVisitSchema = z.strictObject({
  nodeId: id.optional(),
  nodeIds: z.array(id).min(1).optional(),
  afterEdgeIds: afterEdgeIdsSchema,
}).refine(value => Boolean(value.nodeId || value.nodeIds?.length), {
  message: 'mustVisit 须提供 nodeId 或非空 nodeIds',
}).transform(({ nodeId, nodeIds, afterEdgeIds }): MustVisitRule => {
  const uniqueIds = [...new Set([...(nodeId ? [nodeId] : []), ...(nodeIds ?? [])])]
  return {
    nodeId: uniqueIds[0],
    ...(uniqueIds.length > 1 ? { nodeIds: uniqueIds } : {}),
    ...(afterEdgeIds ? { afterEdgeIds } : {}),
  }
})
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
const proposalChangeSchema = z.strictObject({
  goalId: id,
  before: z.unknown().optional(),
  after: legacyGoalSchema.transform(requirementOnly).nullable(),
}).transform(({ goalId, after }): z.infer<typeof changeSchema> => ({ goalId, after }))
const proposalOptionSchema = z.strictObject({
  label: text,
  description: z.string().optional(),
  preview: z.string().optional(),
  changes: z.array(proposalChangeSchema),
}).transform(({ label, description, changes }) => ({ label, ...(description !== undefined ? { description } : {}), changes }))
const confirmationSchema = z.strictObject({ interactionId: text, option: text, changes: z.array(changeSchema) })
const content = {
  design: z.unknown(), goals: z.array(legacyGoalSchema).min(1), review: z.array(reviewSchema),
}
export const PROJECT_DESIGN_RESULT_KIND = 'app-design-result'
const resultSchema = z.strictObject({ kind: z.literal(PROJECT_DESIGN_RESULT_KIND), baseRevision: text.nullable(), ...content })
const projectMetadataSchema = z.strictObject({
  revision: text.regex(/^[1-9]\d*$/),
  goals: content.goals,
  review: content.review,
  confirmations: z.array(confirmationSchema),
})
const legacyVersionSchema = projectMetadataSchema.extend({ design: content.design })
export const goalProposalSchema = z.strictObject({
  baseRevision: z.union([text, z.number().int().positive().transform(String)]).nullable(),
  question: text,
  header: z.string().optional(),
  options: z.array(proposalOptionSchema).min(1).max(6),
}).transform(({ baseRevision, question, options }) => ({ baseRevision, question, options }))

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
const maxDesignJsonBytes = 2 * 1024 * 1024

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

export function legacyProjectDesignDirectory(root: string, workspace: string, userId?: string): string {
  return join(root, hash(JSON.stringify([userId ?? null, workspace])))
}

export function projectDesignStorageRoot(homeDir: string, userData: string): string {
  return join(realpathSync(homeDir), '.loom', 'agent-sdk', 'electron-demo', hash(realpathSync(userData)))
}

function within(root: string, target: string): boolean {
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32'
  const rel = caseInsensitive ? relative(root.toLowerCase(), target.toLowerCase()) : relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

type CheckedToolRoot = {
  realPath: string
  sessionPath: string
}

/** 固定已校验的真实目录，并记录 SDK 启动用的路径。 */
export function assertProjectDesignIsolation(storeRoot: string, toolRoots: string[], workspaceAncestor?: string): Map<string, CheckedToolRoot> {
  const existing = lstatSync(storeRoot, { throwIfNoEntry: false })
  if (existing && (!existing.isDirectory() || realpathSync(storeRoot) !== storeRoot)) {
    throw new Error('正式设计存储目录已变化')
  }
  const windows = process.platform === 'win32'
  return new Map(toolRoots.map(root => {
    const literal = resolve(root)
    if (windows && [root, literal].some(path => /^[\\/]{2}/.test(path.trim()))) {
      throw new Error('Windows 本机会话的工具目录须使用本地路径')
    }
    let realPath: string
    try {
      realPath = realpathSync(literal)
      if (!lstatSync(realPath).isDirectory()) throw new Error('路径必须指向目录')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`无法校验绘图工具目录 ${root}：${detail}`, { cause: error })
    }
    if ([literal, realPath].some(path => within(storeRoot, path) || (root !== workspaceAncestor && within(path, storeRoot)))) {
      throw new Error('绘图工具目录与正式设计存储重合，请选择项目专用工作区')
    }
    // Windows SDK 验证原路径，拒绝符号链接、junction 和设备路径。
    return [root, { realPath, sessionPath: windows ? root : realPath }]
  }))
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
  const priorNodes = new Map(base.design?.workflow.nodes.map(node => [node.id, node]))
  const priorEdges = new Map(base.design?.workflow.edges.map(edge => [edge.id, edge]))
  const priorIncoming = new Map<string, AppDesign['workflow']['edges']>()
  const priorOutgoing = new Map<string, string[]>()
  for (const edge of base.design?.workflow.edges ?? []) {
    if (!priorIncoming.has(edge.target)) priorIncoming.set(edge.target, [])
    priorIncoming.get(edge.target)!.push(edge)
    if (!priorOutgoing.has(edge.source)) priorOutgoing.set(edge.source, [])
    priorOutgoing.get(edge.source)!.push(edge.target)
  }
  const priorEnd = base.design?.workflow.nodes.find(node => node.data.kind === 'end')?.id
  const canPriorReachEndBypassing = (entries: readonly string[], blocked: ReadonlySet<string>): boolean => {
    if (!priorEnd) return false
    const seen = new Set<string>(blocked)
    const queue = [...entries]
    for (const node of queue) {
      if (seen.has(node)) continue
      if (node === priorEnd) return true
      seen.add(node)
      for (const target of priorOutgoing.get(node) ?? []) queue.push(target)
    }
    return false
  }
  const canReachEndBypassing = (entries: readonly string[], blocked: ReadonlySet<string>): boolean => {
    const seen = new Set<string>(blocked)
    const queue = [...entries]
    for (const node of queue) {
      if (seen.has(node)) continue
      if (node === end) return true
      seen.add(node)
      for (const target of outgoing.get(node) ?? []) queue.push(target)
    }
    return false
  }
  const resolveDirectRetainedEdge = (edgeId: string) => {
    const sameId = byEdge.get(edgeId)
    if (sameId) return sameId
    const old = priorEdges.get(edgeId)
    if (!old || !byNode.has(old.source)) return undefined
    const sameLabel = edges.filter(edge => edge.source === old.source && edge.label === old.label)
    if (sameLabel.length === 1) return sameLabel[0]
    if (byNode.get(old.source)?.data.kind !== 'decision') {
      const singleOut = edges.filter(edge => edge.source === old.source)
      if (singleOut.length === 1) return singleOut[0]
    }
    return undefined
  }
  const isBacktrackableTask = (
    nodeId: string,
    targetSet: ReadonlySet<string>,
    prevTargets: ReadonlySet<string>,
    allowLegacyPrevTarget = false,
  ): boolean =>
    (!byNode.has(nodeId)
      || (targetSet.has(nodeId) && !prevTargets.has(nodeId))
      || (allowLegacyPrevTarget && (targetSet.has(nodeId) || prevTargets.has(nodeId))))
    && priorNodes.get(nodeId)?.data.kind === 'task'
  const resolveEffectiveUpstreamEdges = (
    startNodeId: string,
    targetSet: ReadonlySet<string>,
    prevTargets: ReadonlySet<string>,
    priorOutsideScope: ReadonlySet<string>,
    allowLegacyPrevTarget = false,
  ): AppDesign['workflow']['edges'] | undefined => {
    if (!isBacktrackableTask(startNodeId, targetSet, prevTargets, allowLegacyPrevTarget)) return undefined
    const visitedTasks = new Set<string>()
    const stack = [startNodeId]
    const resolvedEntries = new Map<string, AppDesign['workflow']['edges'][number]>()
    let sawExcludedIncoming = false
    while (stack.length > 0) {
      const cursor = stack.pop()!
      if (visitedTasks.has(cursor)) continue
      visitedTasks.add(cursor)
      const inc = priorIncoming.get(cursor) ?? []
      if (inc.length === 0) return undefined
      for (const prevEdge of inc) {
        if (priorOutsideScope.has(prevEdge.id)) {
          sawExcludedIncoming = true
          continue
        }
        if (isBacktrackableTask(prevEdge.source, targetSet, prevTargets, allowLegacyPrevTarget)) {
          if (!visitedTasks.has(prevEdge.source)) stack.push(prevEdge.source)
          continue
        }
        const up = resolveDirectRetainedEdge(prevEdge.id)
        if (!up) return undefined
        resolvedEntries.set(up.id, up)
      }
    }
    if (resolvedEntries.size > 0) return [...resolvedEntries.values()]
    return sawExcludedIncoming ? [] : undefined
  }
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
      const visitIds = rule.nodeIds ?? [rule.nodeId]
      for (const targetId of visitIds) {
        if (byNode.get(targetId)?.data.kind !== 'task') {
          throw new Error(
            `${label} 的必经节点 ${targetId} 必须是任务节点（kind 为 "task"）；若该目标复核的是判断分流或循环条件（decision），请删除该目标 review 中的 mustVisit 字段，改用 workflowNodeIds 与 workflowEdgeIds 记录证据`,
          )
        }
      }
      const targetSet = new Set(visitIds)
      const prevTargets = new Set(previous?.mustVisit ? (previous.mustVisit.nodeIds ?? [previous.mustVisit.nodeId]) : [])
      const priorOutsideScope = new Set(previous?.outsideScopeEdgeIds ?? [])
      const outsideScopeSet = new Set(item.outsideScopeEdgeIds ?? [])
      // 识别历史旧存档中已落盘的合并任务出边（其 source 已在 prevTargets 内，且其 target 在上一版可不经 prevTargets 直达终点）
      const legacyMergedPriorEdgeIds = new Set<string>()
      const legacyMergedRetainedEdgeIds = new Set<string>()
      for (const prevEdgeId of previous?.mustVisit?.afterEdgeIds ?? []) {
        const old = priorEdges.get(prevEdgeId)
        if (old && prevTargets.has(old.source) && canPriorReachEndBypassing([old.target], prevTargets)) {
          legacyMergedPriorEdgeIds.add(prevEdgeId)
          const retained = resolveDirectRetainedEdge(prevEdgeId)
          if (retained) legacyMergedRetainedEdgeIds.add(retained.id)
        }
      }
      const globallyMandatory = !canReachEndBypassing([start], targetSet)
      // 1) 先将合并节点出边归一化为实际适用的上游入口（跳过上一版已明确标记在 outsideScopeEdgeIds 中的非适用分支）
      let finalAfterEdgeIds: string[] | undefined
      if (rule.afterEdgeIds) {
        const normalizedAfterEdgeIds: string[] = []
        let collapseToGlobalMandatory = false
        for (const id of rule.afterEdgeIds) {
          const edge = byEdge.get(id)
          if (!edge) throw new Error(`${label} 的必经分支 ${id} 已失效，请更新 review.mustVisit.afterEdgeIds`)
          if (outsideScopeSet.has(id)) throw new Error(`${label} 的必经分支 ${id} 不能同时被排除`)
          const mergedInPlace = Boolean(
            previous?.mustVisit && priorNodes.has(edge.source) && targetSet.has(edge.source) && !prevTargets.has(edge.source),
          )
          const legacyMergedInPlace = Boolean(
            previous?.mustVisit && targetSet.has(edge.source)
            && (legacyMergedPriorEdgeIds.has(id) || legacyMergedRetainedEdgeIds.has(id)),
          )
          if (mergedInPlace || legacyMergedInPlace) {
            const upstreamEntries = resolveEffectiveUpstreamEdges(
              edge.source,
              targetSet,
              prevTargets,
              priorOutsideScope,
              legacyMergedInPlace,
            )
            if (!upstreamEntries) {
              if (!globallyMandatory) {
                throw new Error(
                  `${label} 无法确认合并节点 ${edge.source} 的原适用分支入口，请保留原上游分支出口或在 mustVisit.afterEdgeIds 中改填上游分支出口`,
                )
              }
              collapseToGlobalMandatory = true
            } else {
              for (const up of upstreamEntries) normalizedAfterEdgeIds.push(up.id)
            }
          } else {
            normalizedAfterEdgeIds.push(id)
          }
        }
        const deduped = [...new Set(normalizedAfterEdgeIds)]
        finalAfterEdgeIds = collapseToGlobalMandatory || deduped.length === 0 ? undefined : deduped
      }
      // 2) 对归一化后的最终适用范围核对排除冲突（防止合并当轮把原本适用的上游分支新加入 outsideScopeEdgeIds 并落盘冲突规则）
      for (const id of finalAfterEdgeIds ?? []) {
        if (outsideScopeSet.has(id)) throw new Error(`${label} 的必经分支 ${id} 不能同时被排除`)
      }
      // 3) 基于归一化后的最终适用出口核对原适用范围连续性与可达必经性
      if (finalAfterEdgeIds && previous?.mustVisit?.afterEdgeIds && !globallyMandatory) {
        const included = new Set(finalAfterEdgeIds)
        const matched = new Set<string>()
        for (const id of new Set(previous.mustVisit.afterEdgeIds)) {
          if (priorOutsideScope.has(id)) continue
          const old = priorEdges.get(id)
          const direct = resolveDirectRetainedEdge(id)
          const isLegacyMergedOut = legacyMergedPriorEdgeIds.has(id)
          const upstreamEdges = (!direct || !included.has(direct.id)) && old
            ? resolveEffectiveUpstreamEdges(old.source, targetSet, prevTargets, priorOutsideScope, isLegacyMergedOut)
            : undefined
          if (direct && included.has(direct.id)) {
            if (matched.has(direct.id)) {
              throw new Error(
                `${label} 无法确认原适用出口 ${id}，请保留出口 ID 或在原节点保留唯一同条件出口（若全路径均必经该任务，可直接省略 mustVisit.afterEdgeIds）`,
              )
            }
            matched.add(direct.id)
          } else if (upstreamEdges) {
            for (const up of upstreamEdges) {
              if (!included.has(up.id)) {
                throw new Error(`${label} 的必经校验须覆盖出口 ${up.id}（请将该边加入 mustVisit.afterEdgeIds，或若全路径均必经该任务则省略 afterEdgeIds）`)
              }
            }
          } else if (direct) {
            throw new Error(`${label} 的必经校验须覆盖出口 ${direct.id}（请将该边加入 mustVisit.afterEdgeIds，或若全路径均必经该任务则省略 afterEdgeIds）`)
          } else {
            throw new Error(
              `${label} 无法确认原适用出口 ${id}，请保留出口 ID 或在原节点保留唯一同条件出口（若全路径均必经该任务，可直接省略 mustVisit.afterEdgeIds）`,
            )
          }
        }
      }
      const from = finalAfterEdgeIds ? finalAfterEdgeIds.map(id => byEdge.get(id)!.target) : [start]
      // 跳过必经任务后仍能到达终点，说明存在漏做路径。
      if (canReachEndBypassing(from, targetSet)) {
        throw new Error(
          `${label} 有路径可绕过必经任务 ${visitIds.join(' / ')}（若不同分支由不同任务节点分别完成该必做动作，可在 mustVisit 中传 nodeIds: ["节点A", "节点B"]）。请复核：${goal.acceptance}`,
        )
      }
      // 4) 保存已通过全部冲突与路径校验的最终归一化规则
      if (rule.afterEdgeIds) {
        if (finalAfterEdgeIds) {
          rule.afterEdgeIds = finalAfterEdgeIds
        } else {
          delete rule.afterEdgeIds
        }
      }
    }
    if (gaps) {
      if (item.status === 'pending') throw new Error(`${label} 请根据技能清单复核为 met 或 unmet`)
      const evidenceNodes = new Set(nodeIds)
      if (rule) {
        for (const targetId of rule.nodeIds ?? [rule.nodeId]) evidenceNodes.add(targetId)
      }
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

function checkedDesignFile(design: AppDesign, project: z.infer<typeof projectMetadataSchema>) {
  const file = { ...design, project }
  if (Buffer.byteLength(JSON.stringify(file, null, 2) + '\n') > maxDesignJsonBytes) {
    throw new Error('绘图成果超过 2 MiB')
  }
  return file
}

/** 旧文件只有经用户确认才可作为首次结构化提交的输入。 */
export function readLegacyDesignDraft(path: string): ProjectDesignVersion | undefined {
  // 旧版曾写出超过读取上限的缩进 JSON，保留原文件并限量读取用于迁移。
  const raw = readDesignJson(path, 4 * maxDesignJsonBytes)
  if (raw === undefined || raw.trim() === 'null') return
  return { revision: `legacy:${hash(raw)}`, design: parseAppDesign(JSON.parse(raw)), goals: [], review: [] }
}

export class ProjectDesignStore {
  readonly path: string
  private migrationFailure?: Error

  constructor(private readonly directory: string, private initialDraft?: ProjectDesignVersion) {
    this.path = join(directory, 'app-design.json')
  }

  /** 将旧账户正式版本迁入单文件存储。旧目录只读。 */
  migrate(legacyDirectories: string[], previousFile?: string): void {
    try {
      if (readDesignJson(this.path) === undefined && !legacyDirectories.some(directory => this.migrateSavedVersion(directory))) {
        const raw = previousFile ? readDesignJson(previousFile) : undefined
        if (raw !== undefined) {
          const { project, design } = this.parseSavedDesign(raw)
          this.save(checkedDesignFile(design, project))
        }
      }
      this.migrationFailure = undefined
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.migrationFailure = new Error(`旧账户设计无法迁移，原文件已保留。${detail}`, { cause: error })
      throw this.migrationFailure
    }
  }

  private migrateSavedVersion(legacyDirectory: string): boolean {
    const previous = lstatSync(legacyDirectory, { throwIfNoEntry: false })
    if (!previous) return false
    if (!previous.isDirectory() || realpathSync(legacyDirectory) !== legacyDirectory) {
      throw new Error('旧正式设计目录已变化')
    }
    const latest = readdirSync(legacyDirectory).reduce((max, name) => {
      const revision = versionName.exec(name)?.[1]
      return revision === undefined ? max : Math.max(max, Number(revision))
    }, 0)
    if (!latest) return false
    const raw = readDesignJson(join(legacyDirectory, `${latest}.json`))
    const { design, ...project } = legacyVersionSchema.parse(JSON.parse(raw ?? 'null'))
    if (project.revision !== String(latest)) throw new Error('正式图的版本号与存储位置不一致')
    this.save(checkedDesignFile(parseAppDesign(design), project))
    return true
  }

  readSaved(): ProjectDesignVersion | undefined {
    if (this.migrationFailure) throw this.migrationFailure
    const raw = readDesignJson(this.path)
    if (raw === undefined) return
    const { project, design } = this.parseSavedDesign(raw)
    return { revision: project.revision, design, ...normalizeGoalReview(project) }
  }

  private parseSavedDesign(raw: string) {
    const { project, ...design } = JSON.parse(raw)
    return { project: projectMetadataSchema.parse(project), design: parseAppDesign(design) }
  }

  read(): ProjectDesignVersion {
    return this.readSaved() ?? this.initialDraft ?? { revision: null, design: null, goals: [], review: [] }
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
    if (this.read().revision !== baseRevision) throw new Error('项目设计已更新，请基于最新版本重新复核')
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
    const project = { revision, goals, review, confirmations }
    checkReviewEvidence(base, { revision, design, goals, review }, catalog)
    return checkedDesignFile(design, project)
  }

  private save(file: ReturnType<typeof checkedDesignFile>): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    if (realpathSync(this.directory) !== this.directory) throw new Error('正式设计目录已变化')
    writePrivateJsonFile(this.path, file)
  }

  /** Electron 对同一 userData 持有单实例锁。校验与发布在同一个同步调用内完成。 */
  commit(base: ProjectDesignVersion, input: unknown, confirmations: GoalConfirmation[], catalog?: DiagramCatalog): ProjectDesignVersion & { design: AppDesign } {
    const file = this.prepareVersion(base, input, confirmations, catalog)
    this.save(file)
    this.initialDraft = undefined
    const { project, ...design } = file
    const { revision, goals, review } = project
    return { revision, design, goals, review }
  }
}
