import type { DialogAction, ProjectLocator } from './host-actions'

interface DemoProject {
  id: string
  name: string
  area: string
}

const projects: readonly (DemoProject & { ownerAccount?: string })[] = [
  { id: 'local-project-lake', name: '湖区巡检', area: '湖区' },
  { id: 'local-project-river-east', name: '河道巡检', area: '东区' },
  { id: 'local-project-river-west', name: '河道巡检', area: '西区' },
  { id: 'local-project-private', name: '内部巡检', area: '内部', ownerAccount: 'demo-project-owner' },
]

type TargetResolution<T> =
  | { status: 'resolved'; target: T }
  | { status: 'ambiguous'; targets: T[] }
  | { status: 'missing' | 'conflict' }

function resolveTarget<T extends { id: string; name: string }>(visible: readonly T[], id?: string, name?: string): TargetResolution<T> {
  if (id) {
    const target = visible.find(item => item.id === id)
    if (!target) return { status: 'missing' }
    if (name && name !== target.name) return { status: 'conflict' }
    return { status: 'resolved', target }
  }

  const matches = visible.filter(item => item.name === name)
  if (matches.length === 0) return { status: 'missing' }
  if (matches.length === 1) return { status: 'resolved', target: matches[0] }
  return { status: 'ambiguous', targets: matches }
}

export type ProjectResolution = TargetResolution<DemoProject>

// A real host would query the catalog visible to the current authenticated account.
export function resolveDemoProject({ projectId, projectName }: ProjectLocator, userId?: string): ProjectResolution {
  const visible = projects.filter(project => !project.ownerAccount || project.ownerAccount === userId)
    .map(({ id, name, area }) => ({ id, name, area }))
  return resolveTarget(visible, projectId, projectName)
}

const modules = [
  { id: 'module-inspection', name: '巡检主模组', packageName: '巡检模组包', hasWorkspace: true },
  { id: 'module-inspection-extra', name: '巡检扩展模组', packageName: '巡检模组包', hasWorkspace: true },
  { id: 'module-not-downloaded', name: '待下载模组', packageName: '远程示例包', hasWorkspace: false },
]

const skills = [
  { id: 'skill-inspection-log', name: '巡检记录', moduleName: '巡检主模组', synced: true },
  { id: 'skill-extra-log', name: '巡检记录', moduleName: '巡检扩展模组', synced: false },
  { id: 'skill-review', name: '异常复核', moduleName: '巡检主模组', synced: true },
]

export type HostActionPreview =
  | { status: 'ready'; details: [string, string][]; destructive?: true }
  | { status: 'choose'; choices: { label: string; action: DialogAction }[] }
  | { status: 'blocked'; message: string }

function previewTarget<T extends { id: string; name: string }>(
  result: TargetResolution<T>, choose: (target: T) => DialogAction, describe: (target: T) => HostActionPreview,
): HostActionPreview {
  switch (result.status) {
    case 'resolved': return describe(result.target)
    case 'ambiguous': return { status: 'choose', choices: result.targets.map(target => ({
      label: `${target.name} · ${target.id}`, action: choose(target),
    })) }
    case 'conflict': return { status: 'blocked', message: '目标编号与名称不一致，请核对后重试。' }
    case 'missing': return { status: 'blocked', message: '当前账号未找到该目标。' }
  }
}

export function previewDemoAction(action: DialogAction, userId?: string): HostActionPreview {
  switch (action.kind) {
    case 'host-action.delete-project':
      return previewTarget(resolveDemoProject(action.payload, userId),
        ({ id, name }) => ({ ...action, payload: { projectId: id, projectName: name } }),
        ({ id, name }) => ({ status: 'ready', destructive: true, details: [
          ['平台项目', name], ['项目编号', id], ['正式操作影响', '删除本地项目目录和分析缓存。'],
        ] }))
    case 'host-action.import-module': {
      const { preferredProductId, hint } = action.payload
      const details: [string, string][] = [['正式宿主入口', '由用户选择智图包文件夹或 ZIP。']]
      if (preferredProductId) details.push(['期望型号', preferredProductId])
      if (hint) details.push(['导入提示', hint])
      return { status: 'ready', details }
    }
    case 'host-action.delete-module':
      return previewTarget(resolveTarget(modules, action.payload.moduleId, action.payload.moduleName),
        ({ id, name }) => ({ ...action, payload: { moduleId: id, moduleName: name } }),
        ({ id, name, packageName }) => {
          const related = modules.filter(module => module.id !== id && module.packageName === packageName).map(module => module.name)
          const details: [string, string][] = [['模组', name], ['模组编号', id], ['正式操作影响', '删除模组及下属技能。']]
          if (related.length) details.push(['同包可能受影响的模组', related.join('、')])
          return { status: 'ready', destructive: true, details }
        })
    case 'host-action.import-skill':
      return previewTarget(resolveTarget(modules, action.payload.moduleId, action.payload.moduleName),
        ({ id, name }) => ({ ...action, payload: { ...action.payload, moduleId: id, moduleName: name } }),
        ({ name, hasWorkspace }) => {
          if (!hasWorkspace) return { status: 'blocked', message: `${name}没有本地工作区，请先下载或导入模组。` }
          const details: [string, string][] = [['目标模组', name], ['正式宿主入口', '由用户选择技能目录或 ZIP。']]
          if (action.payload.hint) details.push(['导入提示', action.payload.hint])
          return { status: 'ready', details }
        })
    case 'host-action.create-skill': {
      const { title, description, device } = action.payload
      return previewTarget(resolveTarget(modules, undefined, device),
        ({ name }) => ({ ...action, payload: { ...action.payload, device: name } }),
        ({ name }) => ({ status: 'ready', details: [
          ['技能名称', title], ['目标模组', name], ['描述', description || '待填写'],
        ] }))
    }
    case 'host-action.delete-skill': {
      const { skillId, skillTitle, moduleName } = action.payload
      const visible = moduleName ? skills.filter(skill => skill.moduleName === moduleName) : skills
      return previewTarget(resolveTarget(visible, skillId, skillTitle),
        ({ id, name, moduleName }) => ({ ...action, payload: { skillId: id, skillTitle: name, moduleName } }),
        ({ id, name, moduleName, synced }) => ({ status: 'ready', destructive: true, details: [
          ['技能', name], ['技能编号', id], ['所属模组', moduleName],
          ['正式操作影响', synced ? '本地软删除，云端同步记录进入删除队列。' : '本地软删除。'],
        ] }))
    }
    case 'host-action.edit-skill':
      return previewTarget(resolveTarget(skills, action.payload.skillId, action.payload.skillTitle),
        ({ id, name }) => ({ ...action, payload: { skillId: id, skillTitle: name } }),
        ({ id, name, moduleName }) => ({ status: 'ready', details: [
          ['技能', name], ['技能编号', id], ['所属模组', moduleName], ['正式宿主入口', '打开技能编辑页。'],
        ] }))
  }
}
