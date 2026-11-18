import type { Command } from '../../commands.js'

const rename = {
  type: 'local-jsx',
  name: 'rename',
  description: 'Rename the current session',
  immediate: true,
  argumentHint: '<title>',
  load: () => import('./rename.js'),
} satisfies Command

export default rename
