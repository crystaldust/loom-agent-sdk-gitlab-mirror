import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import type { AppDesign } from './app-design'

// Keep the stored snapshot codes for compatibility. Both display as capability gaps.
export type SkillRestriction = 'unavailable' | 'blocked'
export type DiagramSkillRestrictions = Record<string, SkillRestriction>

const maxCatalogBytes = 1024 * 1024
const skill = z.object({
  id: z.string(),
  availability: z.enum(['available', 'unavailable']),
  composition: z.object({ componentSkillIds: z.array(z.string()).nullable() }).nullish(),
})
const skillsByLevel = z.object({ basic: z.array(skill), composite: z.array(skill), business: z.array(skill) })
const legacyCatalog = z.object({
  deviceModels: z.array(z.object({ id: z.string(), skillsByLevel })),
  exampleDevices: z.array(z.object({ id: z.string(), modelId: z.string() })),
  platform: z.object({ skillsByLevel }).optional(),
})
const moduleCatalog = z.object({
  modules: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    skills: z.array(z.object({
      id: z.string().min(1), name: z.string().min(1), requires: z.array(z.string().min(1)),
      availability: z.enum(['available', 'unavailable']).optional(),
    })),
  })),
})

function restrictionsForGroup(levels: z.infer<typeof skillsByLevel>): Map<string, SkillRestriction> {
  const restrictions = new Map<string, SkillRestriction>()
  const known = new Set(Object.values(levels).flatMap(entries => entries.map(entry => entry.id)))
  for (const level of ['basic', 'composite', 'business'] as const) {
    const restrictedAtLevel = new Map<string, SkillRestriction>()
    for (const entry of levels[level]) {
      const unavailable = entry.availability === 'unavailable'
      const blocked = entry.composition?.componentSkillIds?.some(id => !known.has(id) || restrictions.has(id))
      if (unavailable || blocked) {
        restrictedAtLevel.set(entry.id, unavailable ? 'unavailable' : 'blocked')
      }
    }
    for (const [id, status] of restrictedAtLevel) restrictions.set(id, status)
  }
  return restrictions
}

type ModuleSkill = z.infer<typeof moduleCatalog>['modules'][number]['skills'][number]
export type DiagramCatalog = {
  path: string
  contents: string
  moduleIds: ReadonlySet<string>
  modules?: ReadonlyMap<string, ReadonlyMap<string, ModuleSkill>>
  restrictions: DiagramSkillRestrictions
}

function indexModuleCatalog(modules: z.infer<typeof moduleCatalog>['modules']): NonNullable<DiagramCatalog['modules']> {
  const index = new Map<string, ReadonlyMap<string, ModuleSkill>>()
  for (const { id, skills } of modules) {
    const byId = new Map(skills.map(skill => [skill.id, skill]))
    if (index.has(id) || byId.size !== skills.length) throw new Error('Duplicate catalog ID')
    index.set(id, byId)
  }
  return index
}

function moduleRestrictions(modules: NonNullable<DiagramCatalog['modules']>): DiagramSkillRestrictions {
  const restrictions = new Map<string, SkillRestriction>()
  for (const [moduleId, skills] of modules) {
    const parents = new Map<string, string[]>()
    const missing = new Map<string, SkillRestriction>()
    for (const { id, availability, requires } of skills.values()) {
      if (availability === 'unavailable') missing.set(id, 'unavailable')
      for (const dependency of requires) {
        if (!skills.has(dependency)) {
          if (!missing.has(id)) missing.set(id, 'blocked')
          continue
        }
        const dependents = parents.get(dependency)
        if (dependents) dependents.push(id)
        else parents.set(dependency, [id])
      }
    }
    // Map iteration also visits entries added while propagating missing dependencies.
    for (const [id, status] of missing) {
      restrictions.set(`${moduleId}.${id}`, status)
      for (const parent of parents.get(id) ?? []) {
        if (!missing.has(parent)) missing.set(parent, 'blocked')
      }
    }
  }
  return Object.fromEntries(restrictions)
}

const humanRoleSource = '值班员|值守员|操作员|巡检员|班组长|安全员|工作人员'
const manualWordSource = '人工|手工作业|手动'
const humanActorSource = `${manualWordSource}|${humanRoleSource}`
const outputObjectNounSource =
  '结果|结论|记录|数据|状态|意见|报告|报表|台账|工单|信息|反馈|表单|清单|日志|回执|通知|告警|超时|耗时|指标|详情|摘要|参数|档案|排班(?:表)?|名录|方案|文档|文件|材料|资料|图片|照片|图像|视频|截图|消息|指令|任务|请求|邮件|短信|申请|凭证'

const leadingManualIdPattern = /^(?:human|manual)(?:$|[._-])/i
const anyManualIdTokenPattern = /(?:^|[._-])(?:human|manual)(?:$|[._-])/i
const leadingHumanSubjectPattern = new RegExp(`^(?:由)?(?:${humanActorSource})`)
const leadingSequentialHumanPattern = new RegExp(`^[，,；;\\s]*(?:[并且后再转]|交由|进入|然后|随后)(?:由)?(?:${humanActorSource})`)
const sequentialHumanClausePattern = new RegExp(`(?:[，,；;]|并|且|后|再|转|交由|进入|然后|随后)(?:由)?(?:${humanActorSource})`)
const automatedSystemActionPattern = /(?:自动|系统|平台|推送|通知|发送|派单|分派|告警|提醒|查询|检索|读取|匹配|同步)/
const automatedVerbLeadPattern = /^(?:(?:自动|系统|平台|后台|接口)(?:自动)?\s*)?(?:同步(?!进行|开展|执行|完成)|推送|通知|发送|派单|分派|告警|提醒|查询|检索|读取|获取|拉取|匹配|汇总|归档|导出|上传|写入|入库|更新|校验|解析|订阅|监听|触发)/
const byActorPattern = new RegExp(`由(?:${humanActorSource})`)
const explicitManualPattern = new RegExp(`(?:${manualWordSource})`)
const completedPriorObjectPattern = new RegExp(`(?:${outputObjectNounSource})$`)
const temporalEventTriggerLeadPattern = /^(?:收到|接到|发现|发生|触发|出现|产生|遇到|检测到|识别到)/
const connectorBeforeHouPattern = /(?:[，,；;并且再转]|交由|进入|然后|随后)$/
const connectorBeforeDirectRelativePattern = /(?:[，,；;并且后再转]|交由|进入|然后|随后)$/
const relativeClauseCandidatePattern = new RegExp(
  `(后)?(?:由)?(?:${humanActorSource})[^，,。；;并且]{1,10}的[\\u4e00-\\u9fa5A-Za-z0-9_-]{0,6}(?:${outputObjectNounSource})`,
  'g',
)
const directCompoundObjectModifierPattern = new RegExp(
  `(?<![，,；;并且后再转由])(?:${humanActorSource})[^，,。；;并且]{0,12}(?:${outputObjectNounSource})`,
  'g',
)

function maskValidObjectModifiers(rest: string): string {
  const withoutRelativeModifiers = rest.replace(
    relativeClauseCandidatePattern,
    (match, leadingHou: string | undefined, offset: number, fullRest: string) => {
      const prefix = fullRest.slice(0, offset).trimEnd()
      if (leadingHou) {
        // 「后」前必须是非空的事件/时间词（如「设备故障后」「收到告警后」），不能已是前一个自动动词完成的直接产出物宾语（如「自动推送告警后...」「自动生成工单后...」）
        if (
          !prefix
          || connectorBeforeHouPattern.test(prefix)
          || (!temporalEventTriggerLeadPattern.test(prefix) && completedPriorObjectPattern.test(prefix))
        ) {
          return match
        }
        return '<OBJ>'
      }
      if (connectorBeforeDirectRelativePattern.test(prefix)) {
        return match
      }
      return '<OBJ>'
    },
  )
  return withoutRelativeModifiers.replace(directCompoundObjectModifierPattern, '<OBJ>')
}

function isFabricatedManualSkill(id: string, label: string): boolean {
  const clean = label.trim().replace(/^能力缺失\s*·\s*/, '').trim()
  if (leadingManualIdPattern.test(id) || leadingHumanSubjectPattern.test(clean)) {
    return true
  }
  const verbMatch = automatedVerbLeadPattern.exec(clean)
  if (verbMatch) {
    const rest = clean.slice(verbMatch[0].length).trim()
    if (leadingSequentialHumanPattern.test(rest)) return true
    const maskedRest = maskValidObjectModifiers(rest)
    if (
      byActorPattern.test(maskedRest)
      || explicitManualPattern.test(maskedRest)
      || sequentialHumanClausePattern.test(maskedRest)
    ) {
      return true
    }
    return false
  }
  if (sequentialHumanClausePattern.test(clean) || byActorPattern.test(clean) || explicitManualPattern.test(clean)) {
    return true
  }
  if (anyManualIdTokenPattern.test(id)) return true
  if (automatedSystemActionPattern.test(clean)) return false
  return false
}

export function validateCatalogDesign(design: AppDesign, catalog?: DiagramCatalog): void {
  const { workflow, systemDesign } = design
  const moduleIdList = catalog?.modules ? [...catalog.moduleIds] : []
  const hasModulePrefix = (nodeId: string) => moduleIdList.some(
    mod => nodeId === mod || nodeId.startsWith(`${mod}.`) || nodeId.startsWith(`${mod}-`) || nodeId.startsWith(`${mod}_`),
  )
  const rawSkillIds = new Set<string>()
  for (const skills of catalog?.modules?.values() ?? []) {
    for (const id of skills.keys()) rawSkillIds.add(id)
  }
  for (const { data: { module } } of [...workflow.nodes, ...systemDesign.nodes]) {
    if (!module) continue
    if (!catalog) throw new Error('无法读取模组技能清单，无法绘制包含指定模组的双图')
    if (!catalog.moduleIds.has(module)) throw new Error(`清单没有模组 ${module}，无法绘制包含该模组的双图`)
  }
  for (const { id, data: { module, label, level, capabilityGap } } of systemDesign.nodes) {
    if (id.startsWith('pending.')) throw new Error(`技能 ${id} 仍使用待定 ID，请按清单核对并标注能力缺失`)
    if (!module && isFabricatedManualSkill(id, label)) {
      throw new Error(
        `概要图仅记录设备或系统自动技能，人工步骤 ${id}（${label}）不得作为概要技能节点或关联 skillIds；流程图中人工步骤请省略 skillIds，若移除设备后全部步骤均由人工完成且无任何设备或系统自动技能，请勿调用 submit_result 保存双图，直接用正文说明并给出纯人工流程草案`,
      )
    }
    if (id.startsWith('gap.')) {
      if (!module || level !== 'basic' || !capabilityGap) {
        throw new Error(`缺失技能 ${id} 须填写模组及缺失原因，并使用基础节点（level 须为 "basic" 且不能有依赖出边；若流程任务同时使用已有技能，在流程节点 skillIds 中并列引用即可）`)
      }
      const skills = catalog?.modules?.get(module)
      if (skills && findModuleSkill(id.slice('gap.'.length), module, skills)) {
        throw new Error(`模组 ${module} 的清单已列出技能 ${id.slice('gap.'.length)}，请使用真实技能 ID`)
      }
    }
    if (!module && (rawSkillIds.has(id) || hasModulePrefix(id))) {
      throw new Error(`技能 ${id} 须填写模组，使用清单中的模组 ID`)
    }
  }
  if (catalog?.modules) validateModuleDependencies(systemDesign, catalog.modules)
}

function findModuleSkill(id: string, module: string, skills: ReadonlyMap<string, ModuleSkill>): ModuleSkill | undefined {
  const prefix = `${module}.`
  const qualified = id.startsWith(prefix) ? skills.get(id.slice(prefix.length)) : undefined
  return qualified ?? skills.get(id)
}

function validateModuleDependencies({ nodes, edges }: AppDesign['systemDesign'],
  modules: NonNullable<DiagramCatalog['modules']>): void {
  const modulesByNodeId = new Map<string, string | undefined>(nodes.map(({ id, data }) => [id, data.module]))
  const nodeIdsBySkill = new Map<string, string>()
  const entries = new Map<string, { module: string; skill: ModuleSkill }>()
  for (const { id, data: { module } } of nodes) {
    if (!module || id.startsWith('gap.')) continue
    const moduleSkills = modules.get(module)!
    const skill = findModuleSkill(id, module, moduleSkills)
    if (!skill) {
      const keys = [...moduleSkills.keys()]
      const available = keys.join('、')
      const prefixed = keys.map(key => (key.startsWith(`${module}.`) ? key : `${module}.${key}`)).join('、')
      throw new Error(
        `模组 ${module} 的清单没有技能 ${id}（该模组可用技能 ID：${available || '无'}；多模组同名技能须用英文点号前缀：${prefixed || '无'}，勿用连字符自定义 ID），请改用清单真实技能 ID，或使用 gap.${module}.<短ID> 基础节点并填写缺失原因`,
      )
    }
    const skillKey = `${module}.${skill.id}`
    if (nodeIdsBySkill.has(skillKey)) throw new Error(`模组 ${module} 的技能 ${skill.id} 只能对应一个概要节点`)
    nodeIdsBySkill.set(skillKey, id)
    entries.set(id, { module, skill })
  }

  const relations = new Map<string, Set<string>>()
  for (const { source, target } of edges) {
    if (!relations.has(source)) relations.set(source, new Set())
    relations.get(source)!.add(target)
  }
  for (const [id, { module, skill }] of entries) {
    const moduleSkills = modules.get(module)!
    const expected = new Set(skill.requires.map(required => {
      const key: string = `${module}.${required}`
      return moduleSkills.has(required) ? nodeIdsBySkill.get(key) ?? key : 'gap.' + key
    }))
    const targets = relations.get(id)
    for (const target of expected) {
      if (!targets?.has(target) || modulesByNodeId.get(target) !== module) {
        throw new Error(`技能 ${id} 缺少清单要求的同模组依赖 ${target}`)
      }
    }
    for (const target of targets ?? []) {
      if (!expected.has(target)) throw new Error(`技能 ${id} 的清单没有该直接依赖 ${target}`)
    }
  }
}

/** Use graph node IDs for status maps so both catalog ID forms share the same availability. */
export function diagramSkillRestrictions({ nodes }: AppDesign['systemDesign'],
  catalog?: DiagramCatalog): DiagramSkillRestrictions | undefined {
  if (!catalog?.modules) return catalog?.restrictions
  const restrictions = new Map<string, SkillRestriction>()
  for (const { id, data: { module } } of nodes) {
    const skills = module ? catalog.modules.get(module) : undefined
    if (!module || !skills) continue
    const entry = findModuleSkill(id, module, skills)
    if (!entry) continue
    const key = `${module}.${entry.id}`
    if (Object.hasOwn(catalog.restrictions, key)) restrictions.set(id, catalog.restrictions[key])
  }
  return Object.fromEntries(restrictions)
}

export function readDiagramCatalog(directory: string): DiagramCatalog | undefined {
  try {
    // Keep catalog reads inside the session knowledge directory.
    const root = realpathSync(directory)
    const filenames = readdirSync(root).filter(name => name.endsWith('_cascade.json'))
    if (!filenames.length) return undefined
    if (filenames.length !== 1) throw new Error('Multiple cascade catalogs')
    const file = realpathSync(join(root, filenames[0]))
    const rel = relative(root, file)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error('Catalog is outside domainKnowledgeDir')
    }
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > maxCatalogBytes) throw new Error('Invalid catalog file')
      const buffer = Buffer.alloc(stat.size + 1)
      let length = 0
      while (length < buffer.length) {
        const read = readSync(fd, buffer, length, buffer.length - length, null)
        if (read === 0) break
        length += read
      }
      if (length !== stat.size) throw new Error('Catalog changed while reading')
      const contents = buffer.toString('utf8', 0, length)
      const data: unknown = JSON.parse(contents)
      if (data && typeof data === 'object' && 'modules' in data) {
        const modules = indexModuleCatalog(moduleCatalog.parse(data).modules)
        return { path: file, contents, moduleIds: new Set(modules.keys()), modules, restrictions: moduleRestrictions(modules) }
      }
      const { deviceModels, exampleDevices, platform } = legacyCatalog.parse(data)
      const models = new Map(deviceModels.map(model => [model.id, restrictionsForGroup(model.skillsByLevel)]))
      const restrictions = platform ? restrictionsForGroup(platform.skillsByLevel) : new Map<string, SkillRestriction>()
      for (const model of models.values()) {
        for (const [id, status] of model) restrictions.set(id, status)
      }
      for (const device of exampleDevices) {
        for (const [id, status] of models.get(device.modelId) ?? []) restrictions.set(`${device.id}.${id}`, status)
      }
      return {
        path: file,
        contents,
        moduleIds: new Set([...models.keys(), ...exampleDevices.map(device => device.id)]),
        restrictions: Object.fromEntries(restrictions),
      }
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('ELECTRON_DIAGRAM_CATALOG_UNAVAILABLE: cannot read skill availability from the configured domain knowledge directory')
    }
    return undefined
  }
}

export function readDiagramSkillRestrictions(directory: string): DiagramSkillRestrictions | undefined {
  return readDiagramCatalog(directory)?.restrictions
}
