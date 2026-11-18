import type { Command } from '../../commands.js'

const memory: Command = {
  type: 'local-jsx',
  name: 'memory',
  description: 'Edit memory files (LOOM.md)',
  load: () => import('./memory.js'),
}

export default memory
