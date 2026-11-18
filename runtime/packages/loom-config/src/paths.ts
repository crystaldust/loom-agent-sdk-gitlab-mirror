import { existsSync } from "fs"
import { homedir } from "os"
import { join } from "path"

export function loomHomeDir(): string {
  return join(homedir(), ".loom")
}

/**
 * 全局配置文件名的 oauth 后缀，必须与内核 `fileSuffixForOauthConfig()` 逐分支等价
 * （resources/icode/src/constants/oauth.ts）。宿主与 CLI 算出不同后缀 = 面板读写的
 * 文件和 CLI 实际读的不是同一个，用户在面板加的 MCP server 静默不生效。
 *
 * 注意 local / staging 两支还要求 USER_TYPE === "ant"，缺这个前提会把普通用户的
 * 配置误判到 -local-oauth 上。
 */
export function globalConfigSuffix(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LOOM_CUSTOM_OAUTH_URL) return "-custom-oauth"
  if (env.USER_TYPE === "ant") {
    if (isEnvTruthy(env.USE_LOCAL_OAUTH)) return "-local-oauth"
    if (isEnvTruthy(env.USE_STAGING_OAUTH)) return "-staging-oauth"
  }
  return ""
}

/**
 * 与内核 isEnvTruthy 逐值对齐（resources/icode/src/utils/envUtils.ts:32）：
 * 认 1 / true / yes / on，大小写不敏感、去空白。少认一个值就会让该环境下宿主与
 * CLI 解析到不同后缀、读写不同文件。
 */
const TRUTHY_ENV_VALUES = ["1", "true", "yes", "on"]

function isEnvTruthy(value: string | undefined): boolean {
  if (!value) return false
  return TRUTHY_ENV_VALUES.includes(value.toLowerCase().trim())
}

/**
 * 全局配置文件路径（含登录 token + MCP 配置 + 项目信任状态）。
 *
 * 解析顺序与内核 `getGlobalClaudeFile()` 必须一致（spec 2026-07-30 §5）：
 *   1. `.config.json`（上游更早一次改名的 legacy）存在 → 用它
 *   2. `.loom{suffix}.json` 存在 → 用它
 *   3. `.claude{suffix}.json`（legacy）存在 → 继续用它，**不搬家**
 *   4. 都不存在（全新安装）→ 新建 `.loom{suffix}.json`
 *
 * 「既有者优先、绝不搬家」是硬约束：这个文件存着登录 token，任何 move / copy-delete
 * 迁移失败都会让用户掉登录，收益远不及风险。存量用户因此永久停留在 legacy 名上，
 * 这是设计接受的 trade-off，不是缺陷。
 *
 * ⚠️ 不做 memoize：调用点（MCP 读写、onboarding 判断）频率低，而缓存会让「另一个
 * 宿主刚创建新文件」这种情况在本进程内永久看不到。内核侧因为 watchFile 绑定需要
 * 稳定性才 memoize，宿主侧没有这个约束。
 */
export function globalConfigPath(
  configDir: string = loomHomeDir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  // ⚠️ .config.json 必须排在最前，与内核 getGlobalClaudeFile 的 legacy fallback 同序。
  // 漏掉它会造成真实分裂：老 loom-cli 用户机器上存在 .config.json 时内核用它，而宿主
  // 若跳到 .loom.json，面板写的 MCP server 对 CLI 完全不可见。
  const legacyConfigJson = join(configDir, ".config.json")
  if (existsSync(legacyConfigJson)) return legacyConfigJson

  const suffix = globalConfigSuffix(env)
  const preferred = join(configDir, `.loom${suffix}.json`)
  if (existsSync(preferred)) return preferred
  const legacy = join(configDir, `.claude${suffix}.json`)
  if (existsSync(legacy)) return legacy
  return preferred
}

export function credentialsPath(): string {
  return join(loomHomeDir(), "credentials.json")
}

export function loomProjectsDir(): string {
  return join(loomHomeDir(), "projects")
}
