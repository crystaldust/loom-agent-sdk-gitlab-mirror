import type { Command } from '../../commands.js'
import { shouldInferenceConfigCommandBeImmediate } from '../../utils/immediateCommand.js'

export default {
  type: 'local-jsx',
  name: 'model',
  description: 'Switch underlying model',
  // LOOM PATCH: ADE 模型由服务端路由管理，本地模型覆盖不能完成 ADE 模型切换。
  // 从可执行命令池移除；终端快捷键也使用此门控，避免绕过禁用状态。
  isEnabled: () => false,
  isHidden: true,
  argumentHint: '[model]',
  get immediate() {
    return shouldInferenceConfigCommandBeImmediate()
  },
  load: () => import('./model.js'),
} satisfies Command
