import type { Command } from '../../commands.js'
import { shouldInferenceConfigCommandBeImmediate } from '../../utils/immediateCommand.js'

export default {
  type: 'local-jsx',
  name: 'effort',
  description: 'Set effort level for model usage',
  // LOOM PATCH: 暂时禁用上游 effort 命令，避免暴露未适配 Loom 的模型说明。
  // 从可执行命令池移除，同时阻止 CLI / GUI 手动输入绕过菜单隐藏。
  isEnabled: () => false,
  isHidden: true,
  argumentHint: '[low|medium|high|max|auto]',
  get immediate() {
    return shouldInferenceConfigCommandBeImmediate()
  },
  load: () => import('./effort.js'),
} satisfies Command
