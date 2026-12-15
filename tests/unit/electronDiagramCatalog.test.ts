import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { firstCapabilityGap, orderWorkflowNodeIds, parseAppDesign, resolveCapabilityGaps } from '../../examples/electron/app-design.js'
import { diagramSkillRestrictions, readDiagramCatalog, validateCatalogDesign } from '../../examples/electron/diagram-availability.js'

const viewport = { x: 0, y: 0, zoom: 1 }
const takeoff = { id: 'uav.takeoff', name: '起飞', requires: [] }
const patrol = { id: 'uav.patrol', name: '无人机巡逻', requires: [takeoff.id] }
const dependency = { id: 'sd-uav-patrol-takeoff', source: patrol.id, target: takeoff.id }
const design = {
  kind: 'app-design', schemaVersion: 2, title: '无人机巡检',
  workflow: {
    viewport,
    nodes: [
      { id: 'start', position: { x: 0, y: 0 }, data: { label: '开始巡检', kind: 'start' } },
      { id: 'patrol', position: { x: 0, y: 110 }, data: { label: '执行巡逻', kind: 'task', skillIds: [patrol.id] } },
      { id: 'end', position: { x: 0, y: 220 }, data: { label: '结束巡检', kind: 'end' } },
    ],
    edges: [{ id: 'begin', source: 'start', target: 'patrol' }, { id: 'finish', source: 'patrol', target: 'end' }],
  },
  systemDesign: {
    viewport,
    nodes: [
      { id: patrol.id, position: { x: 0, y: 0 }, data: { label: patrol.name, level: 'business', module: 'uav' } },
      { id: takeoff.id, position: { x: 0, y: 110 }, data: {
        label: takeoff.name, level: 'basic', module: 'uav', capabilityGap: '缺少起飞实现',
      } },
    ],
    edges: [dependency],
  },
}

it('keeps the direct patrol-to-takeoff link and propagates a basic capability gap to the workflow', () => {
  const result = parseAppDesign(design)
  expect(result.systemDesign.edges).toEqual([dependency])
  expect(result.systemDesign.nodes[0].data.label).toBe('能力缺失 · 无人机巡逻')
  expect(result.workflow.nodes[1].data.label).toBe('能力缺失 · 执行巡逻')
})

it('continues to reject upward dependencies', () => {
  expect(() => parseAppDesign({
    ...design,
    systemDesign: { ...design.systemDesign, edges: [{ ...dependency, source: takeoff.id, target: patrol.id }] },
  })).toThrow('须从上层技能指向下层依赖技能')
})

function readCatalog(catalog: unknown) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'loom-diagram-catalog-'))
  try {
    writeFileSync(join(directory, 'project_cascade.json'), JSON.stringify(catalog))
    return readDiagramCatalog(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

it('reads a module skill catalog without inferring availability from its dependencies', () => {
  expect(readCatalog({
    schemaVersion: '2.0.0', modules: [{ id: 'uav', name: 'UAV', skills: [patrol, takeoff] }],
  })?.restrictions).toEqual({})
})

it('propagates declared availability across a direct dependency in a legacy catalog', () => {
  expect(readCatalog({
    deviceModels: [], exampleDevices: [],
    platform: {
      skillsByLevel: {
        basic: [{ id: takeoff.id, availability: 'unavailable' }],
        composite: [],
        business: [{ id: patrol.id, availability: 'available', composition: { componentSkillIds: patrol.requires } }],
      },
    },
  })?.restrictions).toEqual({ [takeoff.id]: 'unavailable', [patrol.id]: 'blocked' })
})

function catalogDesign() {
  const input = structuredClone(design)
  for (const node of input.systemDesign.nodes) node.id = `uav.${node.id}`
  input.workflow.nodes[1].data.skillIds = [`uav.${patrol.id}`]
  input.systemDesign.edges = [{ ...dependency, source: `uav.${patrol.id}`, target: `uav.${takeoff.id}` }]
  delete input.systemDesign.nodes[1].data.capabilityGap
  return input
}

it('rejects unknown modules and pending placeholder skills, and accepts a gap for a listed module', () => {
  const catalog = readCatalog({ modules: [{ id: 'uav', name: 'UAV', skills: [patrol, takeoff] }] })!
  const valid = catalogDesign()
  expect(() => validateCatalogDesign(parseAppDesign(valid), catalog)).not.toThrow()

  const unknown = structuredClone(valid)
  unknown.systemDesign.nodes[1].data.module = 'robot-dog'
  expect(() => validateCatalogDesign(parseAppDesign(unknown), catalog)).toThrow('清单没有模组 robot-dog')

  const gap = structuredClone(valid)
  gap.systemDesign.nodes.push({
    id: 'pending.thermal', position: { x: 0, y: 220 }, data: { label: '红外测温', level: 'basic', module: 'uav' },
  })
  expect(() => validateCatalogDesign(parseAppDesign(gap), catalog)).toThrow('仍使用待定 ID')
  gap.systemDesign.nodes[2].id = 'gap.uav.thermal'
  gap.systemDesign.nodes[2].data.capabilityGap = '清单缺少红外测温技能'
  gap.workflow.nodes[1].data.skillIds!.push('gap.uav.thermal')
  expect(() => validateCatalogDesign(parseAppDesign(gap), catalog)).not.toThrow()
})

it.each(['absent', 'unavailable'])('propagates a required skill that is %s as a capability gap', availability => {
  const catalog = readCatalog({ modules: [{
    id: 'uav', name: 'UAV',
    skills: availability === 'absent' ? [patrol] : [patrol, { ...takeoff, availability }],
  }] })!
  const input = catalogDesign()
  if (availability === 'absent') {
    input.systemDesign.nodes.pop()
    input.systemDesign.edges = []
  }
  const result = parseAppDesign(input)
  const gaps = resolveCapabilityGaps(result.systemDesign, catalog.restrictions)
  expect(gaps.has(`uav.${patrol.id}`)).toBe(true)
  expect(firstCapabilityGap(gaps, result.workflow.nodes[1].data.skillIds)).toBeTruthy()
  expect(firstCapabilityGap(gaps, result.workflow.nodes[0].data.skillIds)).toBeUndefined()
})

it('requires the graph to bind module skill IDs and preserve the catalog dependency edges', () => {
  const catalog = readCatalog({ modules: [{ id: 'uav', name: 'UAV', skills: [patrol] }] })!
  const input = catalogDesign()
  input.systemDesign.nodes.pop()
  input.systemDesign.edges = []
  const { module: _module, ...unbound } = input.systemDesign.nodes[0].data
  const unchecked = structuredClone(input)
  Object.assign(unchecked.systemDesign.nodes[0], { data: unbound })
  expect(() => validateCatalogDesign(parseAppDesign(unchecked), catalog)).toThrow('须填写模组')
  input.systemDesign.nodes[0].data.module = 'uav'
  expect(() => validateCatalogDesign(parseAppDesign(input), catalog)).toThrow('gap.uav.uav.takeoff')
  input.systemDesign.nodes.push({
    id: 'gap.uav.uav.takeoff', position: { x: 0, y: 110 },
    data: { label: '起飞', level: 'basic', module: 'uav', capabilityGap: '清单缺少起飞技能' },
  })
  input.systemDesign.edges.push({ ...dependency, source: 'uav.uav.patrol', target: 'gap.uav.uav.takeoff' })
  expect(() => validateCatalogDesign(parseAppDesign(input), catalog)).not.toThrow()
  input.systemDesign.nodes.push({
    id: 'gap.uav.other', position: { x: 0, y: 220 },
    data: { label: '其他能力', level: 'basic', module: 'uav', capabilityGap: '清单缺少其他能力' },
  })
  input.systemDesign.edges.push({ id: 'extra', source: 'uav.uav.patrol', target: 'gap.uav.other' })
  expect(() => validateCatalogDesign(parseAppDesign(input), catalog)).toThrow('清单没有该直接依赖')
})

it('accepts the original UAV skill IDs from the Electron catalog', () => {
  const directory = fileURLToPath(new URL('../../examples/electron/domainKnowledge', import.meta.url))
  const catalog = readDiagramCatalog(directory)!
  const uav = catalog.modules!.get('uav')!
  const raw = structuredClone(design)
  const patrol = uav.get('uav.patrol')!
  raw.systemDesign.nodes = [...uav.values()].map(({ id, name }, index) => ({
    id, position: { x: 0, y: index * 110 },
    data: { label: name, level: id === patrol.id ? 'business' : 'basic', module: 'uav' },
  }))
  raw.systemDesign.edges = patrol.requires.map(target => ({ id: target, source: patrol.id, target }))
  const parsed = parseAppDesign(raw)
  expect(() => validateCatalogDesign(parsed, catalog)).not.toThrow()
  expect(diagramSkillRestrictions(parsed.systemDesign, catalog)).toEqual({})
})

it('requires a module on unqualified catalog IDs before checking dependencies', () => {
  const rawSkill = { id: 'navigation.follow_waypoints', name: '按航点行驶', requires: ['navigation.localization'] }
  const catalog = readCatalog({ modules: [{ id: 'ugv', name: 'UGV', skills: [rawSkill] }] })!
  const input = parseAppDesign(design)
  input.workflow.nodes[1].data.skillIds = [rawSkill.id]
  input.systemDesign.nodes = [{ id: rawSkill.id, position: { x: 0, y: 0 }, data: { label: rawSkill.name, level: 'business' } }]
  input.systemDesign.edges = []
  expect(() => validateCatalogDesign(parseAppDesign(input), catalog)).toThrow('须填写模组')
  input.systemDesign.nodes[0].data.module = 'ugv'
  expect(() => validateCatalogDesign(parseAppDesign(input), catalog)).toThrow('gap.ugv.navigation.localization')
})

it('resolves mixed ID forms for dependencies and applies absence under the graph node IDs', () => {
  const catalog = readCatalog({ modules: [{
    id: 'uav', name: 'UAV', skills: [patrol, { ...takeoff, availability: 'unavailable' }],
  }] })!
  const mixed = catalogDesign()
  mixed.systemDesign.nodes[0].id = patrol.id
  mixed.systemDesign.edges[0].source = patrol.id
  mixed.workflow.nodes[1].data.skillIds = [patrol.id]
  const parsed = parseAppDesign(mixed)
  expect(() => validateCatalogDesign(parsed, catalog)).not.toThrow()
  const restrictions = diagramSkillRestrictions(parsed.systemDesign, catalog)
  expect(restrictions).toEqual({ [patrol.id]: 'blocked', [`uav.${takeoff.id}`]: 'unavailable' })
  expect(firstCapabilityGap(resolveCapabilityGaps(parsed.systemDesign, restrictions), [patrol.id])).toBeTruthy()

  mixed.systemDesign.nodes.push({ ...mixed.systemDesign.nodes[0], id: `uav.${patrol.id}` })
  expect(() => validateCatalogDesign(parseAppDesign(mixed), catalog)).toThrow('只能对应一个概要节点')
})

it('deduplicates trailing capability-gap suffixes and surfaces available module skills and basic-gap guidance on errors', () => {
  const withDupSuffix = structuredClone(design)
  withDupSuffix.systemDesign.nodes[1].data.label = '声光驱离（能力缺失）'
  withDupSuffix.workflow.nodes[1].data.label = '执行声光驱离 (能力缺失)'
  const parsed = parseAppDesign(withDupSuffix)
  expect(parsed.systemDesign.nodes[1].data.label).toBe('能力缺失 · 声光驱离')
  expect(parsed.workflow.nodes[1].data.label).toBe('能力缺失 · 执行声光驱离')

  const catalog = readCatalog({ modules: [{ id: 'uav', name: 'UAV', skills: [patrol, takeoff] }] })!
  const unknownSkill = catalogDesign()
  unknownSkill.systemDesign.nodes.push({
    id: 'uav.unknown_thermal', position: { x: 0, y: 220 },
    data: { label: '红外识别', level: 'basic', module: 'uav' },
  })
  expect(() => validateCatalogDesign(parseAppDesign(unknownSkill), catalog))
    .toThrow(/模组 uav 的清单没有技能 uav\.unknown_thermal.*可用技能 ID：uav\.patrol、uav\.takeoff/)

  const invalidGap = catalogDesign()
  invalidGap.systemDesign.nodes.push({
    id: 'gap.uav.dispersal', position: { x: 0, y: 220 },
    data: { label: '声光驱离', level: 'composite', module: 'uav', capabilityGap: '缺少声光驱离技能' },
  })
  invalidGap.systemDesign.edges.push({
    id: 'bad-gap-edge', source: 'gap.uav.dispersal', target: `uav.${takeoff.id}`,
  })
  expect(() => validateCatalogDesign(parseAppDesign(invalidGap), catalog))
    .toThrow(/缺失技能 gap\.uav\.dispersal.*使用基础节点.*不能有依赖出边/)
})

it('rejects fabricated human or manual pseudo-skills in systemDesign and unbound hyphenated module IDs', () => {
  const catalog = readCatalog({ modules: [{ id: 'uav', name: 'UAV', skills: [patrol, takeoff] }] })!
  const humanById = structuredClone(design)
  humanById.workflow.nodes[1].data.skillIds = ['human-record']
  humanById.systemDesign.nodes = [
    { id: 'human-record', position: { x: 0, y: 0 }, data: { label: '结果记录与归档', level: 'basic' } },
  ]
  humanById.systemDesign.edges = []
  expect(() => parseAppDesign(humanById)).not.toThrow()
  expect(() => validateCatalogDesign(parseAppDesign(humanById), catalog)).toThrow(/人工步骤.*human-record.*不得作为概要技能节点/)

  const humanByLabel = structuredClone(design)
  humanByLabel.workflow.nodes[1].data.skillIds = ['review-step']
  humanByLabel.systemDesign.nodes = [
    { id: 'review-step', position: { x: 0, y: 0 }, data: { label: '值班员人工复核', level: 'basic' } },
  ]
  humanByLabel.systemDesign.edges = []
  expect(() => validateCatalogDesign(parseAppDesign(humanByLabel), catalog)).toThrow(/人工步骤.*review-step.*不得作为概要技能节点/)

  // 面向人员的平台自动软件技能（如推送告警给值班员、查询巡检员排班表、自动派单给值守员）不得被误判为伪人工技能
  const platformSoftware = structuredClone(design)
  platformSoftware.workflow.nodes[1].data.skillIds = ['dispatch-clerk']
  platformSoftware.systemDesign.nodes = [
    { id: 'dispatch-clerk', position: { x: 0, y: 0 }, data: { label: '自动派单至值守员', level: 'composite' } },
    { id: 'notify-operator', position: { x: -120, y: 120 }, data: { label: '推送告警给值班员', level: 'basic' } },
    { id: 'query-staff-roster', position: { x: 120, y: 120 }, data: { label: '查询巡检员排班表', level: 'basic' } },
  ]
  platformSoftware.systemDesign.edges = [
    { id: 'e1', source: 'dispatch-clerk', target: 'notify-operator' },
    { id: 'e2', source: 'dispatch-clerk', target: 'query-staff-roster' },
  ]
  expect(() => validateCatalogDesign(parseAppDesign(platformSoftware), catalog)).not.toThrow()

  const hyphenModule = structuredClone(design)
  hyphenModule.workflow.nodes[1].data.skillIds = ['uav-patrol']
  hyphenModule.systemDesign.nodes = [
    { id: 'uav-patrol', position: { x: 0, y: 0 }, data: { label: '无人机巡逻', level: 'basic' } },
  ]
  hyphenModule.systemDesign.edges = []
  expect(() => validateCatalogDesign(parseAppDesign(hyphenModule), catalog)).toThrow('技能 uav-patrol 须填写模组')

  const missingEnd = structuredClone(design)
  missingEnd.workflow.nodes = missingEnd.workflow.nodes.filter(node => node.id !== 'end')
  missingEnd.workflow.edges = [{ id: 'begin', source: 'start', target: 'patrol' }]
  expect(() => parseAppDesign(missingEnd)).toThrow(/流程需要一个开始节点和一个结束节点.*开始与结束节点不可删除/)
})

it('preserves forward edge ordering among equal-BFS-distance cycle nodes regardless of input array order', () => {
  // start -> D -> A, D -> B, and cycle A -> B -> C -> A (both A and B have BFS distance 2, A -> B is forward)
  const ordered = orderWorkflowNodeIds({
    nodes: [
      { id: 'end', kind: 'end' },
      { id: 'C', kind: 'decision' },
      { id: 'B', kind: 'task' },
      { id: 'A', kind: 'task' },
      { id: 'D', kind: 'task' },
      { id: 'start', kind: 'start' },
    ],
    edges: [
      { source: 'start', target: 'D' },
      { source: 'D', target: 'A' },
      { source: 'D', target: 'B' },
      { source: 'A', target: 'B' },
      { source: 'B', target: 'C' },
      { source: 'C', target: 'A' },
      { source: 'C', target: 'end' },
    ],
  })
  expect(ordered).toEqual(['start', 'D', 'A', 'B', 'C', 'end'])
})
