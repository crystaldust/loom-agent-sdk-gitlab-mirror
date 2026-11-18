import type { Command } from '../../commands.js'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { isEnvTruthy } from '../../utils/envUtils.js'

// `/logout` 是 local-jsx 命令：不向模型发起请求（避免半失效态：token 已清但本轮仍在跑），
// 而是触发 REPL 优雅退出 + wrapper 接管清凭证。退出码 75（REPL_LOGOUT_REQUEST）与
// packages/loom-cli/src/exitCodes.ts EXIT.REPL_LOGOUT_REQUEST 双端约定（SSOT 注释 cross-ref）。
// 历史：原来是 type:'local' 仅返回文本"请退出 REPL 后执行 loom logout"，用户期望"真做 logout"，
// 看到只是一段文字误判"卡死"。改为 local-jsx + gracefulShutdown 让 wrapper 自动接管。
const logout = {
  type: 'local-jsx',
  name: 'logout',
  description: `Sign out from ${LOOM_PRODUCT_NAME} (clears credentials via wrapper, exits REPL)`,
  isEnabled: () => !isEnvTruthy(process.env.DISABLE_LOGOUT_COMMAND),
  load: () => import('./logout.js'),
} satisfies Command

export default logout
