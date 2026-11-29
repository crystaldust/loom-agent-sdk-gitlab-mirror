import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseAppDesign } from '../../examples/electron/app-design.js'
import { readDiagramSkillRestrictions } from '../../examples/electron/diagram-availability.js'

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

function readRestrictions(catalog: unknown) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'loom-diagram-catalog-'))
  try {
    writeFileSync(join(directory, 'cethik_skills_cascade.json'), JSON.stringify(catalog))
    return readDiagramSkillRestrictions(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

it('reads a module skill catalog without inferring availability from its dependencies', () => {
  expect(readRestrictions({
    schemaVersion: '2.0.0', modules: [{ id: 'uav', name: 'UAV', skills: [patrol, takeoff] }],
  })).toEqual({})
})

it('propagates declared availability across a direct dependency in a legacy catalog', () => {
  expect(readRestrictions({
    deviceModels: [], exampleDevices: [],
    platform: {
      skillsByLevel: {
        basic: [{ id: takeoff.id, availability: 'unavailable' }],
        composite: [],
        business: [{ id: patrol.id, availability: 'available', composition: { componentSkillIds: patrol.requires } }],
      },
    },
  })).toEqual({ [takeoff.id]: 'unavailable', [patrol.id]: 'blocked' })
})
