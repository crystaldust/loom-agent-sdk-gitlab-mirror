import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { hostActionKinds, platformProjectActionKinds } from './host-actions'

export type ExampleScene = 'assistant' | 'drawing' | 'hardware-skill-development'

const actionGroups = z.enum(['project-management', 'project-resource'])
type ActionGroup = z.infer<typeof actionGroups>

const groupsByScope = {
  assistant: ['project-management', 'project-resource'],
  project: ['project-resource'],
} satisfies Record<string, ActionGroup[]>
type ActionScope = keyof typeof groupsByScope

const scopeByScene = {
  assistant: 'assistant',
  drawing: 'project',
  'hardware-skill-development': 'project',
} satisfies Record<ExampleScene, ActionScope>

const instructionBlock = z.string().trim().min(1)
const sceneInstructionsSchema = z.strictObject({
  common: instructionBlock,
  project: instructionBlock,
  assistant: instructionBlock,
  drawing: instructionBlock,
  'hardware-skill-development': instructionBlock,
})

function readHostMarkdown(filename: string): string {
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`宿主 Markdown 必须是普通文件：${filename}`)
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

export function loadSceneInstructions(filename: string) {
  const [, ...sections] = readHostMarkdown(filename).replaceAll('\r\n', '\n').split(/(?=^## )/m)
  const blocks = new Map<string, string>()
  for (const section of sections) {
    const [heading, ...body] = section.split('\n')
    const name = /^## ([a-z-]+)[ \t]*$/.exec(heading)?.[1]
    if (!name) throw new Error(`场景提示词章节名称无效：${heading}`)
    if (blocks.has(name)) throw new Error(`场景提示词存在重复章节：${name}`)
    blocks.set(name, body.join('\n'))
  }
  return sceneInstructionsSchema.parse(Object.fromEntries(blocks))
}

export function loadHostActionGuide(filename: string) {
  const source = parseHostActionGuide(readHostMarkdown(filename))
  // Validate the restricted view at startup, even when the first session is the assistant.
  renderHostActionGuide(source, groupsByScope.project)
  return source
}

export function exampleKnowledgeOptions(
  source: ReturnType<typeof loadHostActionGuide>,
  scene: ExampleScene,
  sceneInstructions: ReturnType<typeof loadSceneInstructions>,
) {
  const actionScope = scopeByScene[scene]
  const { guide, kinds } = renderHostActionGuide(source, groupsByScope[actionScope])
  const instructions = [sceneInstructions[scene], sceneInstructions.common]
  if (actionScope === 'project') instructions.unshift(sceneInstructions.project)
  instructions.push('<host_action_guide>\n' + guide.replace(/<\/host_action_guide>/gi, '&lt;/host_action_guide&gt;') + '\n</host_action_guide>')
  return {
    actionScope,
    allowedHostActions: new Set(kinds),
    instructions: instructions.join('\n\n'),
  }
}

function parseHostActionGuide(source: string) {
  const [header, ...sections] = source.replaceAll('\r\n', '\n').trim().split(/(?=^## host-action\.)/m)
  const actions = new Map<string, { kind: (typeof hostActionKinds)[number]; group: ActionGroup; text: string }>()
  for (const section of sections) {
    const [heading, metadata, ...body] = section.trimEnd().split('\n')
    const name = /^## (host-action\.[a-z-]+)[ \t]*$/.exec(heading)?.[1]
    const kind = hostActionKinds.find(known => known === name)
    if (!kind) throw new Error(`动作手册存在未知章节：${heading}`)
    if (actions.has(kind)) throw new Error(`动作手册存在重复章节：${kind}`)
    const group = actionGroups.safeParse(/^<!-- action-group: ([a-z-]+) -->$/.exec(metadata ?? '')?.[1])
    if (!group.success) throw new Error(`动作手册缺少分类或分类未知：${kind}`)
    if (platformProjectActionKinds.has(kind) !== (group.data === 'project-management')) {
      throw new Error(`动作手册分类与平台项目管理范围不一致：${kind}`)
    }
    actions.set(kind, { kind, group: group.data, text: [heading, ...body].join('\n') })
  }
  for (const kind of hostActionKinds) {
    if (!actions.has(kind)) throw new Error(`动作手册缺少章节：${kind}`)
  }
  return { header: header.trim(), actions: [...actions.values()] }
}

function renderHostActionGuide(source: ReturnType<typeof parseHostActionGuide>, groups: readonly ActionGroup[]) {
  const visible = source.actions.filter(action => groups.includes(action.group))
  const guide = [source.header, ...visible.map(action => action.text)].join('\n\n')
  for (const action of source.actions) {
    if (!groups.includes(action.group) && guide.includes(action.kind)) {
      throw new Error(`动作手册的公共正文或示例引用了本场景不允许的动作：${action.kind}`)
    }
  }
  return { guide, kinds: visible.map(action => action.kind) }
}
