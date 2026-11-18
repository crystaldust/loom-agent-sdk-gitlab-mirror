import type { Command } from '../../commands.js'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'

const ade: Command = {
  type: 'local-jsx',
  name: 'ade',
  description: `切换当前 ${LOOM_PRODUCT_NAME} ADE（上/下键选择，Enter 确认）`,
  load: () => import('./ade.js'),
}

export default ade
