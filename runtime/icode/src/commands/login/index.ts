import type { Command } from '../../commands.js'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { isEnvTruthy } from '../../utils/envUtils.js'

export default () =>
  ({
    type: 'local',
    name: 'login',
    description: `Show current ${LOOM_PRODUCT_NAME} account & ADE`,
    isEnabled: () => !isEnvTruthy(process.env.DISABLE_LOGIN_COMMAND),
    supportsNonInteractive: true,
    load: () => import('./login.js'),
  }) satisfies Command
