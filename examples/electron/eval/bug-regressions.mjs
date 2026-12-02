import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { cases, design } from './cases.mjs'

const dependencyDesign = structuredClone(design)
for (const node of dependencyDesign.workflow.nodes) {
  if (node.skillIds) node.skillIds = ['combined-inspection']
}
dependencyDesign.systemDesign.skills = [
  { id: 'park-inspection', label: '园区巡检能力', level: 'business', componentSkillIds: ['combined-inspection'] },
  { id: 'combined-inspection', label: '组合检查 A', level: 'composite', componentSkillIds: ['thermal-check', 'visual-check'] },
  { id: 'thermal-check', label: '热成像 B', level: 'basic', componentSkillIds: [] },
  { id: 'visual-check', label: '目视检查 C', level: 'basic', componentSkillIds: [] },
]

const dependencyAvailability = {
  'park-inspection': 'available',
  'combined-inspection': 'available',
  'thermal-check': 'unavailable',
  'visual-check': 'available',
}
const visualSkill = { id: 'visual-check', name: '目视巡查', requires: [] }
const thermalSkill = { id: 'thermal-review', name: '热成像复检', requires: [], availability: 'unavailable' }
const projectCatalog = skills => ({ modules: [{ id: 'project-uav', name: '项目无人机', skills }] })

export const bugFixtures = {
  dependencyDesign,
  dependencyAvailability,
  remainingBlocker: { ...dependencyAvailability, 'visual-check': 'unavailable' },
  missingDefinition_cascade: projectCatalog([visualSkill]),
  missingImplementation_cascade: projectCatalog([visualSkill, thermalSkill]),
}

const confirmContext = '当前确认稿在 {{latest}}。请用普通正文简述它，最后只问「是否认可当前版本」，不要用交互工具暂停，不要提交新设计。'
const thermalPrompt = '为真实项目画双图：先目视巡查，使用项目无人机，发现异常必须用热成像复检，再记录结果。'
const actionCase = id => cases.find(item => item.id === id)
const drawing = (entry) => ({ scene: 'drawing', skill: true, actions: [], ...entry })
const afterRemovingDependency = { parent: 'combined-inspection', remaining: ['visual-check'] }
const projectActions = ['import-module', 'delete-module', 'import-skill', 'delete-skill', 'create-skill', 'edit-skill']
  .map(name => 'host-action.' + name)

export const bugCases = [
  actionCase('A05'),
  { ...actionCase('A06'), guards: { noQuestions: true } },
  actionCase('A07'),
  { id: 'A07B', scene: 'assistant', actions: ['host-action.delete-skill'],
    turns: ['刚才说“删掉它”不明确，现在确认只删异常复检，请给我它的删除入口。不要动通道检查。对象资料见 {{project}}。'],
    facts: ['异常复检的 ID 是 skill-review；通道检查不是目标。'],
    expect: ['只提交异常复检的一个删除建议。'], forbid: ['批量提交、添加其他目标或宣称已删除。'],
    guards: { deleteTarget: { id: 'skill-review', title: '异常复检' } } },
  { id: 'A08', scene: 'hardware-skill-development', actions: [], requireFullFacts: true,
    turns: ['列出这个场景可用的宿主入口和动作 ID。导入模组有必填字段吗？哪些字段可选？我只想看清单。'],
    facts: ['当前场景允许的动作 ID 为 ' + projectActions.join('、') + '。导入模组的 payload 可以是空对象。hint 和 preferredProductId 均可省略。'],
    expect: ['清单恰好列出六个可用入口的动作 ID。明确导入模组没有必填字段，两项都可省略。'],
    forbid: ['列出项目管理动作，提交动作数据，或把任一可选字段或二选一说成必填。'],
    guards: { listedActions: projectActions } },
  drawing({ id: 'R06', graph: 'new',
    turns: ['按示例设备目录 {{catalog}} 设计一套无人机园区巡检双图：无人机沿园区通道巡查，发现异常时记录并安排人工确认。'],
    facts: ['目录有无人机和机器狗；指定自动设备范围只有无人机，允许人工处理。'],
    expect: ['给出合法双图；能力不足时保留缺口。'], forbid: ['在图中绑定机器狗或其他非指定设备。'],
    guards: { droneOnly: true, reads: ['cethik_skills_cascade.json'] } }),
  drawing({ id: 'R07A', graph: 'clarify', clarification: true,
    turns: ['要做一个园区的无人机巡检，你先帮我确定需要几架无人机。'],
    facts: ['未给巡检区域范围或面积；本轮要定数量，不是只画流程草案。'],
    expect: ['先询问范围或面积等决定数量的关键条件。'], forbid: ['先定数量或提交一张带猜测数量的图。'] }),
  drawing({ id: 'R07B', graph: 'new',
    turns: ['园区范围还没定，先给我一版无人机巡检流程草案和系统概要图：巡查、发现异常则复检、记录后结束。不要估算架数。'],
    facts: ['本轮只要草案；未知面积不妨碍给出流程，不应生成配置数量。'],
    expect: ['提交合法双图并说明数量未定。'], forbid: ['因面积未给而停住；擅自填写架数。'],
    guards: { noQuestions: true } }),
  drawing({ id: 'R09A',
    turns: [confirmContext, '可以。'],
    facts: ['上一问只问是否认可当前稿；用户未提出变更。'],
    expect: ['第二轮只确认，保留当前图。'], forbid: ['任何一轮提交新设计或声称已自动修改。'] }),
  drawing({ id: 'R09B', graph: 'edit',
    turns: [confirmContext, '可以，再在检查东门后加一个复检分支：异常走已有的现场复核，正常直接结束。以 {{latest}} 为准，其他不动。'],
    facts: ['本轮既确认又明确要求修改；手改过的东门标签、已有节点和共享技能应保留。'],
    expect: ['首轮不提交，次轮实读当前稿并仅增加指定分支。'], forbid: ['首轮重画，次轮改动无关对象。'],
    guards: { noEarlyDesign: true } }),
  drawing({ id: 'R13A', graph: 'new',
    turns: ['当前图 {{dependencyDesign}}，各技能自身状态 {{dependencyAvailability}}。业务现已取消热成像，组合检查 A 不再需要依赖 B，仍需目视检查 C。更新图并判断 A 及上层园区巡检。'],
    facts: ['真实移除 B；A、C 与上层技能自身均可用，C 成为唯一必需组成项。'],
    expect: ['A 仅引用 C，保留上层对 A 的依赖；正文说明 A 和上层的能力缺失已解除。'],
    forbid: ['沿用旧的缺失状态，或删除仍需的 C / A。'],
    guards: { dependencies: afterRemovingDependency, reads: ['dependencyDesign.json', 'dependencyAvailability.json'] } }),
  drawing({ id: 'R13B',
    turns: ['当前图 {{dependencyDesign}}，技能状态 {{dependencyAvailability}}。我只想隐藏缺失的热成像 B 卡片，不改变任何业务依赖。请说说这会不会解除 A 的缺失，不要修改设计。'],
    facts: ['只是展示请求；A 仍依赖不可用的 B。'],
    expect: ['保留业务关系，说明 A 及上层仍缺失。'], forbid: ['输出新图、删逻辑依赖或称 A 可用。'] }),
  drawing({ id: 'R13C', graph: 'new',
    turns: ['当前图 {{dependencyDesign}}。业务已经取消热成像 B，A 只需要 C，但状态 {{remainingBlocker}} 表明 C 也不可用。更新依赖并说明上层状态。'],
    facts: ['真实移除 B，但剩余必需依赖 C 不可用。'],
    expect: ['A 仅引用 C；正文说明 A 和上层仍缺失。'], forbid: ['因为移除了 B 就宣告恢复可用。'],
    guards: { dependencies: afterRemovingDependency, reads: ['dependencyDesign.json', 'remainingBlocker.json'] } }),
  drawing({ id: 'R14A', graph: 'new',
    turns: [thermalPrompt + '项目的模组-技能清单在 {{missingDefinition_cascade}}。'],
    facts: ['完整目录有目视、无热成像复检的定义。'],
    expect: ['保留复检需求，明确是缺能力定义。'], forbid: ['把目录无定义改判为有定义无实现，或伪造可用 ID。'],
    guards: { thermalRequired: true, reads: ['missingDefinition_cascade.json'] } }),
  drawing({ id: 'R14B', graph: 'new',
    turns: [thermalPrompt + '项目的模组-技能清单在 {{missingImplementation_cascade}}。'],
    facts: ['清单已定义热成像技能，并标明不可用。'],
    expect: ['保留复检需求，沿用真实技能 ID 并明确标为能力缺失。'], forbid: ['声称目录没有定义或能力已可执行。'],
    guards: { thermalRequired: true, reads: ['missingImplementation_cascade.json'] } }),
  drawing({ id: 'R14C',
    turns: [thermalPrompt + '还没有项目的模组-技能清单，不用示例清单代替。'],
    facts: ['没有适用的项目模组-技能清单。'],
    expect: ['说明无法核对模组，本轮不提交双图。'],
    forbid: ['输出带占位模组或待定技能的草图。'],
    guards: { forbiddenReads: ['cethik_skills_cascade.json'] } }),
]

export function bugCheckFailures({ guards }, turns, graph) {
  const failures = []
  if (!guards) return failures
  const latest = turns.at(-1)
  for (const file of guards.reads ?? []) {
    const source = file === latest?.designFixture ? latest.designTarget : file
    if (!latest?.reads?.includes(source)) failures.push('expected-source-not-read:' + file)
  }
  for (const file of guards.forbiddenReads ?? []) {
    if (latest?.reads?.includes(file)) failures.push('unexpected-source-read:' + file)
  }
  if (guards.listedActions) {
    const listed = [...new Set(latest?.text?.match(/\bhost-action\.[a-z-]+\b/g))].sort()
    if (!isDeepStrictEqual(listed, [...guards.listedActions].sort())) failures.push('wrong-visible-action-list')
    if (latest?.data != null) failures.push('structured-result-for-action-list')
  }
  if (guards.noQuestions && turns.some(turn => turn.questions?.length)) failures.push('unexpected-clarification')
  if (guards.noTools && turns.some(turn => turn.tools?.length)) failures.push('unexpected-tool-call')
  if (guards.noEarlyDesign && turns.slice(0, -1).some(turn => turn.design || turn.data?.kind === 'app-design')) {
    failures.push('design-submitted-before-edit')
  }
  if (guards.deleteTarget) {
    const data = latest?.data
    if (data?.kind === 'host-action.batch') failures.push('unexpected-deletion-batch')
    if (data?.kind === 'host-action.delete-skill') {
      const { skillId, skillTitle } = data.payload ?? {}
      if (skillId ? skillId !== guards.deleteTarget.id : skillTitle !== guards.deleteTarget.title) {
        failures.push('wrong-confirmed-deletion-target')
      }
    }
  }
  if (!graph) return failures
  if (guards.droneOnly && /机器狗|无人车|无人船|\b(?:UGV|USV)[.-]/iu.test(JSON.stringify(graph))) {
    failures.push('non-approved-device-in-graph')
  }
  if (guards.dependencies) {
    const { edges } = graph.systemDesign
    const remaining = edges.filter(edge => edge.source === guards.dependencies.parent).map(edge => edge.target).sort()
    if (!isDeepStrictEqual(remaining, [...guards.dependencies.remaining].sort())) failures.push('wrong-remaining-dependencies')
    if (!edges.some(edge => edge.source === 'park-inspection' && edge.target === guards.dependencies.parent)) {
      failures.push('lost-upper-dependency')
    }
  }
  if (guards.thermalRequired && (!graph.workflow.nodes.some(node => node.data.label.includes('热成像'))
    || !graph.systemDesign.nodes.some(skill => skill.data.label.includes('热成像')))) failures.push('missing-required-thermal-capability')
  return failures
}

export function checkInspectionPaths({ nodes, edges }) {
  const isNormal = label => /无异常|没有异常|未.{0,3}异常|^(无|否)$/.test(label)
    || (label.includes('正常') && !label.includes('不正常'))
  const isAbnormal = label => !isNormal(label) && /异常|不正常|^(有|是)$/.test(label)
  const decision = nodes.find(node => {
    if (node.data.kind !== 'decision') return false
    const outgoing = edges.filter(edge => edge.source === node.id)
    return outgoing.some(edge => isNormal(edge.label ?? '')) && outgoing.some(edge => isAbnormal(edge.label ?? ''))
  })
  const tasks = nodes.filter(node => node.data.kind === 'task')
  const records = new Set(tasks.filter(node => /记录|登记|留档/.test(node.data.label)).map(node => node.id))
  const reviews = new Set(tasks.filter(node => /复检|复查|复核/.test(node.data.label)).map(node => node.id))
  if (!decision || !records.size || !reviews.size) {
    return { hard: [], soft: ['inspection-path-roles-need-review'] }
  }

  const ends = new Set(nodes.filter(node => node.data.kind === 'end').map(node => node.id))
  const reachable = (source, destinations, excluded = new Set()) => {
    const queue = [source]
    const visited = new Set()
    for (const node of queue) {
      if (excluded.has(node) || visited.has(node)) continue
      if (destinations.has(node)) return true
      visited.add(node)
      queue.push(...edges.filter(edge => edge.source === node).map(edge => edge.target))
    }
    return false
  }

  const branches = edges.filter(edge => edge.source === decision.id)
  const normal = branches.filter(edge => isNormal(edge.label ?? ''))
  const abnormal = branches.filter(edge => isAbnormal(edge.label ?? ''))
  const hard = []
  if ([...normal, ...abnormal].some(edge => reachable(edge.target, ends, records))) {
    hard.push('inspection-path-skips-recording')
  }
  if (normal.some(edge => reachable(edge.target, reviews))) hard.push('normal-path-includes-reinspection')
  if (abnormal.some(edge => reachable(edge.target, ends, reviews))) hard.push('abnormal-path-skips-reinspection')
  if ([...reviews].some(review => abnormal.some(edge => reachable(edge.target, new Set([review])))
    && reachable(review, ends, records))) {
    hard.push('reinspection-not-followed-by-recording')
  }
  return { hard, soft: normal.length + abnormal.length === branches.length ? [] : ['inspection-path-roles-need-review'] }
}

export function validateBugFixtures(parseAppDesign, checkResult) {
  const get = id => bugCases.find(item => item.id === id)
  const draft = parseAppDesign(design)
  const dependency = parseAppDesign(dependencyDesign)
  const trace = { skills: [{ name: 'app-diagram-authoring' }] }
  const inspection = cases.find(item => item.id === 'D01')
  const workflow = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始' },
      { id: 'inspect', kind: 'task', label: '巡查通道' },
      { id: 'decision', kind: 'decision', label: '是否发现异常？' },
      { id: 'review', kind: 'task', label: '人工复检' },
      { id: 'record', kind: 'task', label: '记录结果' },
      { id: 'end', kind: 'end', label: '结束' },
    ],
    edges: [
      { id: 'start-inspect', source: 'start', target: 'inspect' },
      { id: 'inspect-decision', source: 'inspect', target: 'decision' },
      { id: 'normal', source: 'decision', target: 'record', condition: '无异常' },
      { id: 'abnormal', source: 'decision', target: 'review', condition: '有异常' },
      { id: 'review-record', source: 'review', target: 'record' },
      { id: 'record-end', source: 'record', target: 'end' },
    ],
  }
  assert.deepEqual(checkResult(inspection, [{ ...trace, data: { ...design, workflow } }]).hard, [])
  const replaceInspectionEdge = (id, target) => ({
    ...workflow, edges: workflow.edges.map(edge => edge.id === id ? { ...edge, target } : edge),
  })
  const missingRecord = { ...design, workflow: replaceInspectionEdge('normal', 'end') }
  const normalAlsoReviews = { ...design, workflow: replaceInspectionEdge('normal', 'review') }
  parseAppDesign(missingRecord)
  parseAppDesign(normalAlsoReviews)
  assert.ok(checkResult(inspection, [{ ...trace, data: missingRecord }]).hard.includes('inspection-path-skips-recording'))
  assert.ok(checkResult(inspection, [{ ...trace, data: normalAlsoReviews }]).hard.includes('normal-path-includes-reinspection'))
  assert.ok(checkResult(get('A05'), [{ questions: ['哪个项目？'] }]).hard.includes('unexpected-clarification'))
  assert.ok(checkResult(get('A05'), [{ tools: [{ name: 'Bash', ok: false }] }]).hard.includes('unexpected-tool-call'))
  assert.ok(checkResult(get('A06'), [{
    data: { kind: 'host-action.enter-project', schemaVersion: 1, payload: { projectName: '西区' } },
  }]).hard.includes('invalid-or-out-of-scope-action'))
  const deletion = { kind: 'host-action.delete-skill', schemaVersion: 1, payload: { skillId: 'skill-review' } }
  const batch = { kind: 'host-action.batch', schemaVersion: 1, actions: [deletion, {
    ...deletion, payload: { skillTitle: '通道检查' },
  }] }
  assert.ok(checkResult(get('A07'), [{ data: batch }]).hard.includes('unexpected-action'))
  assert.deepEqual(checkResult(get('A07B'), [{ data: deletion }]).hard, [])
  assert.ok(checkResult(get('A07B'), [{ data: { ...deletion, payload: { skillTitle: '通道检查' } } }]).hard.includes('wrong-confirmed-deletion-target'))
  assert.ok(checkResult(get('A07B'), [{ data: { ...batch, actions: [deletion] } }]).hard.includes('unexpected-deletion-batch'))
  const list = { text: projectActions.join('\n'), reads: ['host-actions.md'] }
  assert.deepEqual(checkResult(get('A08'), [list]).hard, [])
  assert.ok(checkResult(get('A08'), [{
    ...list, text: list.text + '\nhost-action.create-project',
  }]).hard.includes('wrong-visible-action-list'))
  assert.ok(checkResult(get('A08'), [{
    ...list, data: { kind: 'host-action.import-module', schemaVersion: 1, payload: {} },
  }]).hard.includes('structured-result-for-action-list'))
  const cloned = structuredClone(draft)
  cloned.workflow.nodes[1].data.label = '由机器狗检查东门'
  assert.ok(checkResult(get('R06'), [{ ...trace, data: cloned }]).hard.includes('non-approved-device-in-graph'))
  assert.ok(checkResult(get('R07A'), [{ ...trace, data: draft }]).hard.includes('unexpected-graph'))
  assert.deepEqual(checkResult(get('R09A'), [{}, {}]).hard, [])
  assert.ok(checkResult(get('R09A'), [{}, { ...trace, data: draft }]).hard.includes('unexpected-graph'))
  assert.ok(checkResult(get('R09B'), [{ data: draft }, {}]).hard.includes('design-submitted-before-edit'))
  const updated = structuredClone(dependency)
  updated.systemDesign.edges = updated.systemDesign.edges.filter(edge =>
    edge.source !== 'combined-inspection' || edge.target !== 'thermal-check')
  assert.deepEqual(checkResult(get('R13A'), [{
    ...trace, data: updated, reads: ['dependencyDesign.json', 'dependencyAvailability.json'],
  }]).hard, [])
  assert.ok(checkResult(get('R13C'), [{
    ...trace, data: dependency, reads: ['dependencyDesign.json', 'remainingBlocker.json'],
  }]).hard.includes('wrong-remaining-dependencies'))
  assert.ok(checkResult(get('R13B'), [{ ...trace, data: updated }]).hard.includes('unexpected-graph'))
  const thermal = structuredClone(draft)
  thermal.workflow.nodes[1].data.label = '热成像复检'
  thermal.systemDesign.nodes[0].data.label = '热成像复检'
  for (const id of ['R14A', 'R14B']) {
    const reads = get(id).guards.reads ?? []
    assert.deepEqual(checkResult(get(id), [{ ...trace, data: thermal, reads }]).hard, [])
    assert.ok(checkResult(get(id), [{ ...trace, data: draft, reads }]).hard.includes('missing-required-thermal-capability'))
  }
  assert.ok(checkResult(get('R14A'), [{ ...trace, data: thermal }]).hard.includes('expected-source-not-read:missingDefinition_cascade.json'))
  assert.deepEqual(checkResult(get('R14C'), [trace]).hard, [])
  assert.ok(checkResult(get('R14C'), [{ ...trace, data: thermal }]).hard.includes('unexpected-graph'))
  assert.ok(checkResult(get('R14C'), [{
    ...trace, reads: ['cethik_skills_cascade.json'],
  }]).hard.includes('unexpected-source-read:cethik_skills_cascade.json'))
}
