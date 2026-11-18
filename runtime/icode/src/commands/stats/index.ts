import type { Command } from '../../commands.js'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'

const stats = {
  type: 'local-jsx',
  name: 'stats',
  description: `Show your ${LOOM_PRODUCT_NAME} usage statistics and activity`,
  load: () => import('./stats.js'),
} satisfies Command

export default stats
