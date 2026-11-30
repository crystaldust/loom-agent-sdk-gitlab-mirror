import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readHostActionResult } from '../../examples/electron/host-actions.js'
import { exampleKnowledgeOptions, loadHostActionGuide, loadSceneInstructions } from '../../examples/electron/platform-knowledge.js'

const sourceGuide = join(process.cwd(), 'examples/electron/host-actions.md')
const sourceInstructions = join(process.cwd(), 'examples/electron/scene-instructions.md')
const sceneInstructions = loadSceneInstructions(sourceInstructions)
const create = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } }
const remove = { kind: 'host-action.delete-project', schemaVersion: 1, payload: { projectName: 'Sample' } }
const resource = { kind: 'host-action.edit-skill', schemaVersion: 1, payload: { skillTitle: 'Inspect' } }
const batch = { kind: 'host-action.batch', schemaVersion: 1, actions: [resource, remove] }
const resourceKinds = [
  'host-action.import-module', 'host-action.delete-module', 'host-action.import-skill',
  'host-action.delete-skill', 'host-action.create-skill', 'host-action.edit-skill',
]
const managementKinds = [create.kind, 'host-action.enter-project', remove.kind]
const group = '<!-- action-group: project-management -->'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'loom-electron-knowledge-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function loadWithGuide(change: (guide: string) => string) {
  const guide = join(root, 'host-actions.md')
  writeFileSync(guide, change(readFileSync(sourceGuide, 'utf8')))
  return loadHostActionGuide(guide)
}

function guideKinds(instructions: string): string[] {
  const guide = /<host_action_guide>\n([\s\S]*?)\n<\/host_action_guide>/.exec(instructions)?.[1] ?? ''
  return [...guide.matchAll(/^## (host-action\.[a-z-]+)$/gm)].map(match => match[1])
}

describe('Electron knowledge scopes', () => {
  it.each([
    ['assistant', 'assistant', true],
    ['drawing', 'project', false],
    ['hardware-skill-development', 'project', false],
  ] as const)('loads and validates the expected actions for %s', (scene, scope, canManageProjects) => {
    const source = loadHostActionGuide(sourceGuide)
    const { actionScope, allowedHostActions, instructions } = exampleKnowledgeOptions(source, scene, sceneInstructions)
    const expected = canManageProjects ? [...managementKinds, ...resourceKinds] : resourceKinds
    expect(actionScope).toBe(scope)
    expect(guideKinds(instructions)).toEqual(expected)
    expect([...allowedHostActions]).toEqual(expected)
    const blocks = canManageProjects ? [sceneInstructions[scene], sceneInstructions.common]
      : [sceneInstructions.project, sceneInstructions[scene], sceneInstructions.common]
    expect(instructions.startsWith(blocks.join('\n\n') + '\n\n<host_action_guide>')).toBe(true)
    expect(instructions.includes('当前场景不支持项目管理')).toBe(!canManageProjects)
    if (!canManageProjects) {
      expect(instructions).toContain('不要调用工具、询问目标或提交任何宿主动作及成果')
      for (const kind of managementKinds) expect(instructions).not.toContain(kind)
    }
    for (const action of [create, remove, batch]) {
      expect(readHostActionResult(action, allowedHostActions)).toEqual(canManageProjects ? action : undefined)
    }
    expect(readHostActionResult(resource, allowedHostActions)).toEqual(resource)
  })

  it('uses the source classification for both the manual and result validation', () => {
    const source = loadWithGuide(guide => guide.replace(
      `## ${create.kind}\n${group}`, `## ${create.kind}\n<!-- action-group: project-resource -->`,
    ))
    const { instructions, allowedHostActions } = exampleKnowledgeOptions(source, 'drawing', sceneInstructions)
    expect(guideKinds(instructions)).toContain(create.kind)
    expect(readHostActionResult(create, allowedHostActions)).toEqual(create)
    expect(readHostActionResult(remove, allowedHostActions)).toBeUndefined()
  })

  it('rejects missing and unknown classifications, duplicate and unknown actions, and out-of-scope examples', () => {
    const badGuides: [(guide: string) => string, string][] = [
      [guide => guide.replace(group, ''), '缺少分类'],
      [guide => guide.replace(group, '<!-- action-group: unknown -->'), '分类未知'],
      [guide => guide + `\n## ${create.kind}\n${group}\n`, '重复章节'],
      [guide => guide + `\n## host-action.unknown\n${group}\n`, '未知章节'],
      [guide => `示例引用 ${create.kind}\n\n` + guide, '公共正文'],
    ]
    for (const [change, message] of badGuides) {
      expect(() => loadWithGuide(change)).toThrow(message)
    }
  })

  it('uses a startup snapshot for every scene and writes no scoped files', () => {
    const source = loadWithGuide(guide => '</host_action_guide>\n\n' + guide)
    const filename = join(root, 'host-actions.md')
    writeFileSync(filename, '# 手册已更新')
    expect(() => loadHostActionGuide(filename)).toThrow('缺少章节')
    const assistant = exampleKnowledgeOptions(source, 'assistant', sceneInstructions)
    expect(assistant.instructions).toContain('<host_action_guide>\n&lt;/host_action_guide&gt;')
    expect(guideKinds(assistant.instructions)).toEqual([...managementKinds, ...resourceKinds])
    expect(guideKinds(exampleKnowledgeOptions(source, 'drawing', sceneInstructions).instructions)).toEqual(resourceKinds)
    expect(readdirSync(root)).toEqual(['host-actions.md'])
  })

  it('rejects missing, empty, unknown and duplicate scene prompts during startup', () => {
    const filename = join(root, 'scene-instructions.md')
    const source = readFileSync(sourceInstructions, 'utf8')
    for (const invalid of [
      source.replace(/^## drawing\n[\s\S]*?(?=^## )/m, ''),
      source.replace(/^(## drawing\n)[\s\S]*?(?=^## )/m, '$1\n'),
      source + '\n## unknown\n\n未登记场景\n',
      source + '\n## drawing\n\n重复场景\n',
    ]) {
      writeFileSync(filename, invalid)
      expect(() => loadSceneInstructions(filename)).toThrow()
    }
  })
})
