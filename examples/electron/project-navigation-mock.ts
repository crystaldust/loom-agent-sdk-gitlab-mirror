import type { DialogAction, HostActionInput, HostActionResult, ProjectLocator } from './host-actions'

export const projectNavigationPrompt = '帮我创建一个项目。'
export const projectDescriptionPrompt = '我想做湖区多机巡检，发现异常后人工复核，由张三负责，先在本地试用。'
export const projectPrefillPrompt = '根据刚才讨论的内容帮我创建项目。'
export const projectByIdPrompt = '进入项目 local-project-lake。'
export const projectByNamePrompt = '进入湖区巡检项目。'
export const duplicateProjectPrompt = '进入河道巡检项目。'
export const staleProjectPrompt = '进入项目 local-project-missing，项目名是湖区巡检。'
export const conflictingProjectPrompt = '进入项目 local-project-lake，项目名是河道巡检。'
export const batchProjectPrompt = '帮我创建一个项目，并打开已有的湖区巡检项目。'
export const unknownActionPrompt = '测试未注册的页面入口'
export const extraActionFieldsPrompt = '测试包含额外字段的页面入口'
export const invalidBatchPrompt = '测试部分动作无效的批次'
export const mockProjectToolIdPrefix = 'mock_project_navigation_'
export const dialogBatchPrompt = '帮我导入巡检模组，并编辑异常复核技能。'

const importModule = {
  kind: 'host-action.import-module', schemaVersion: 1,
  payload: { hint: '请选择包含产品配置的模组包。', preferredProductId: 'INSPECTION' },
} as const

const editSkill = {
  kind: 'host-action.edit-skill', schemaVersion: 1, payload: { skillId: 'skill-review' },
} as const

export const dialogActionCases = [
  { prompt: '帮我删除湖区巡检项目。', button: '删除平台项目', detail: '删除本地项目目录和分析缓存', action: {
    kind: 'host-action.delete-project', schemaVersion: 1, payload: { projectName: '湖区巡检' },
  } },
  { prompt: '帮我导入巡检模组。', button: '导入模组', detail: 'INSPECTION', action: importModule },
  { prompt: '帮我删除巡检主模组。', button: '删除模组', detail: '巡检扩展模组', action: {
    kind: 'host-action.delete-module', schemaVersion: 1, payload: { moduleName: '巡检主模组' },
  } },
  { prompt: '帮我向巡检主模组导入技能。', button: '导入技能', detail: '技能目录或 ZIP', action: {
    kind: 'host-action.import-skill', schemaVersion: 1, payload: { moduleName: '巡检主模组' },
  } },
  { prompt: '帮我删除巡检主模组的巡检记录技能。', button: '删除技能', detail: '云端同步记录进入删除队列', action: {
    kind: 'host-action.delete-skill', schemaVersion: 1, payload: { skillTitle: '巡检记录', moduleName: '巡检主模组' },
  } },
  { prompt: '在巡检主模组创建一个叫巡检摘要的技能，描述是整理当日巡检记录。', button: '创建技能', detail: '整理当日巡检记录', action: {
    kind: 'host-action.create-skill', schemaVersion: 1,
    payload: { title: '巡检摘要', description: '整理当日巡检记录', device: '巡检主模组' },
  } },
  { prompt: '帮我编辑异常复核技能。', button: '编辑技能', detail: 'skill-review', action: editSkill },
  { prompt: '帮我向待下载模组导入技能。', button: '导入技能', detail: '没有本地工作区', blocked: true, action: {
    kind: 'host-action.import-skill', schemaVersion: 1, payload: { moduleName: '待下载模组' },
  } },
  { prompt: '帮我编辑巡检记录技能。', button: '编辑技能', detail: 'skill-extra-log', choice: true, action: {
    kind: 'host-action.edit-skill', schemaVersion: 1, payload: { skillTitle: '巡检记录' },
  } },
] as const satisfies readonly { prompt: string; button: string; detail: string; action: DialogAction; blocked?: boolean; choice?: boolean }[]

type ProjectAction = Exclude<HostActionResult, { kind: 'host-action.batch' }>

const blankProject = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } } as const
const enterProject = (payload: ProjectLocator) => ({ kind: 'host-action.enter-project', schemaVersion: 1, payload } as const)

const suggestions = new Map<string, { text: string; data: HostActionInput }>([
  [projectNavigationPrompt, { text: '可以，请在新建平台项目表单填写名称。', data: blankProject }],
  ['帮我创建一个项目', { text: '可以，请在新建平台项目表单填写名称。', data: blankProject }],
  ['我想做一个项目，用你们的平台应该怎么做？请告诉我步骤。', {
    text: '先明确项目目标，然后在新建平台项目表单填写名称和描述，再核对信息。', data: blankProject,
  }],
  [batchProjectPrompt, {
    text: '可以分别新建平台项目和进入平台上已有的湖区巡检项目。',
    data: { kind: 'host-action.batch', schemaVersion: 1, actions: [blankProject, enterProject({ projectName: '湖区巡检' })] },
  }],
  [dialogBatchPrompt, {
    text: '可以分别打开模组导入和技能编辑入口。',
    // Reproduce the model response that previously hid both buttons.
    data: { kind: 'host-action.batch', schemaVersion: 1, actions: [
      { ...importModule, payload: { hint: '巡检' } },
      { ...editSkill, payload: { skillTitle: '异常复核', moduleName: '巡检模组' } },
    ] },
  }],
])

const existingProjects = new Map<string, ProjectLocator>([
  [projectByIdPrompt, { projectId: 'local-project-lake' }],
  [projectByNamePrompt, { projectName: '湖区巡检' }],
  [duplicateProjectPrompt, { projectName: '河道巡检' }],
  ['进入不存在的项目。', { projectName: '不存在的项目' }],
  ['进入内部巡检项目。', { projectName: '内部巡检' }],
  [staleProjectPrompt, { projectId: 'local-project-missing', projectName: '湖区巡检' }],
  [conflictingProjectPrompt, { projectId: 'local-project-lake', projectName: '河道巡检' }],
])

const prefilledProject: ProjectAction = {
  kind: 'host-action.create-project', schemaVersion: 1,
  payload: { name: '湖区多机巡检', description: '多机协同巡检，发现异常后人工复核', type: 'local', owner: '张三' },
}

const unknownAction = { kind: 'host-action.unknown', schemaVersion: 1, payload: {} }

function hasProjectDescription(messages: readonly { role: string; content: unknown }[]): boolean {
  return messages.some(({ role, content }) => role === 'user' && (
    typeof content === 'string' ? content.includes(projectDescriptionPrompt)
      : Array.isArray(content) && content.some(block => block?.type === 'text'
        && typeof block.text === 'string' && block.text.includes(projectDescriptionPrompt))
  ))
}

export function mockProjectNavigation(
  prompt: string, messages: readonly { role: string; content: unknown }[], smokeMode: boolean,
) {
  const text = prompt.trim()
  const suggestion = suggestions.get(text)
  if (suggestion) return suggestion

  const locator = existingProjects.get(text)
  if (locator) return { text: '点击进入平台项目，客户端会查找对应记录。', data: enterProject(locator) }
  const dialog = dialogActionCases.find(candidate => candidate.prompt === text)
  if (dialog) return { text: `可以点击「${dialog.button}」查看操作。`, data: dialog.action }
  if (text === projectPrefillPrompt && hasProjectDescription(messages)) {
    return { text: '已根据刚才讨论整理项目名称和说明，请打开表单核对。', data: prefilledProject }
  }
  if (!smokeMode) return undefined
  if (text === unknownActionPrompt) return { invalidFixture: true, text: '未知动作测试。', data: unknownAction }
  if (text === extraActionFieldsPrompt) return {
    invalidFixture: true, text: '动作参数校验测试。', data: { ...blankProject, payload: { name: '', path: '/unexpected' } },
  }
  if (text === invalidBatchPrompt) return {
    invalidFixture: true, text: '批次校验测试。', data: { kind: 'host-action.batch', schemaVersion: 1, actions: [blankProject, unknownAction] },
  }
  return undefined
}
