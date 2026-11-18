import type { Command } from '../../commands.js'

const exportCommand = {
  type: 'local-jsx',
  name: 'export',
  description: 'Export the current conversation or raw session log',
  argumentHint: '[raw | filename]',
  load: () => import('./export.js'),
} satisfies Command

export default exportCommand
