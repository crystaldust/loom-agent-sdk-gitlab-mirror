import type { LocalJSXCommandCall } from '../../types/command.js'
import { gracefulShutdown } from '../../utils/gracefulShutdown.js'

/**
 * REPL_LOGOUT_REQUEST = 75 与 packages/loom-cli/src/exitCodes.ts EXIT.REPL_LOGOUT_REQUEST 双端约定。
 * wrapper spawnAndWait 看到此 code → 调 clearCredentials → 报"已退出登录" → 用 EXIT.OK 出。
 * 内核不直接清凭证：凭证文件由 wrapper 写盘管理（@loom/config credentials.json），跨进程边界。
 * 数值 75 选自 sysexits.h EX_TEMPFAIL 邻域中 wrapper 未占用的私有码（与 EXIT.OK/AUTH/USAGE 等不重叠）。
 */
const REPL_LOGOUT_REQUEST_CODE = 75

export const call: LocalJSXCommandCall = async onDone => {
  // 本地展示一句话告知用户接下来发生什么（避免"突然退出无解释"）。
  // shouldQuery:false 避免给模型发请求；gracefulShutdown 触发 React 优雅退出 + 终端复位 +
  // session_end hook 等已有清理链路（与 /exit 同入口），失败时由 failsafe timer 强退（5s+）。
  onDone('正在退出登录…', { shouldQuery: false })
  await gracefulShutdown(REPL_LOGOUT_REQUEST_CODE, 'other')
  return null
}

// 兼容 stub：src/cli/handlers/auth.ts 处理 Anthropic OAuth 流程时 import 了这两个函数。
// loom 场景走 LBS proxy + wrapper 层 credentials，OAuth flow 永远不会触发，
// stub 不做事即可避免 build 失败（bun compile 不允许 dangling import）。
export async function performLogout(_opts: {
  clearOnboarding?: boolean
}): Promise<void> {}

export async function clearAuthRelatedCaches(): Promise<void> {}
