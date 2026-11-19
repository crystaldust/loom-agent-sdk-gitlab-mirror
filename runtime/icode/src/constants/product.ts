// Loom fork: 产品品牌 SSOT。新增品牌字面量散点都改成引用这两个常量，
// 由 test/integration/loom-brand-ssot.test.ts 守护防退化（refactor/icode-brand-ssot）
export const LOOM_PRODUCT_NAME = 'Loom'

// User-facing local CLI command name. Keep command examples and remediation
// hints on the wrapper command that users actually install.
export const LOOM_CLI_COMMAND = 'loom'

// commit attribution + MCP client websiteUrl 都引用此常量，
// 每次 git commit 末尾会插入 [Loom](URL)，必须指向 Loom 自家域名而非 claude.com
export const PRODUCT_URL = 'https://playground.aicoda.tech'

// 文档独立部署在 loom 域名，不能由产品首页 PRODUCT_URL 推导。
// loom-docs-site 使用 /loom/docs/ base；页面主题须与文档内容核对。
const DOCUMENTATION_BASE_URL = 'https://loom.aicoda.tech/loom/docs/'
export const DOCUMENTATION_URLS = {
  home: DOCUMENTATION_BASE_URL,
  memory: `${DOCUMENTATION_BASE_URL}capabilities/memory.html`,
  hooks: `${DOCUMENTATION_BASE_URL}capabilities/hooks/`,
  mcp: `${DOCUMENTATION_BASE_URL}capabilities/mcp/`,
  mcpConfiguration: `${DOCUMENTATION_BASE_URL}capabilities/mcp/schema.html`,
  permissions: `${DOCUMENTATION_BASE_URL}capabilities/permissions/`,
  permissionModes: `${DOCUMENTATION_BASE_URL}capabilities/permissions/modes.html`,
  cli: `${DOCUMENTATION_BASE_URL}start/cli.html`,
  intellij: `${DOCUMENTATION_BASE_URL}start/intellij.html`,
} as const

// commit trailer 的 Co-Authored-By 邮箱域名，必须用织灵自家邮箱
// 而非上游厂商域名 —— 否则 loom-cli 产的 commit 表面看像上游出品
export const LOOM_PRODUCT_EMAIL = 'noreply@aicoda.tech'

// Loom Remote session URLs
export const LOOM_AI_BASE_URL = 'https://loom.aicoda.tech'
// LOOM PATCH: Gate staging origin behind USER_TYPE === 'ant' so external SDK
// binaries do not embed internal staging domains.
export const LOOM_AI_STAGING_BASE_URL =
  process.env.USER_TYPE === 'ant'
    ? 'https://loom-staging.aicoda.tech'
    : LOOM_AI_BASE_URL
export const LOOM_AI_LOCAL_BASE_URL = 'http://localhost:4000'

/**
 * Determine if we're in a staging environment for remote sessions.
 * Checks session ID format and ingress URL.
 */
export function isRemoteSessionStaging(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_staging_') === true ||
    ingressUrl?.includes('staging') === true
  )
}

/**
 * Determine if we're in a local-dev environment for remote sessions.
 * Checks session ID format (e.g. `session_local_...`) and ingress URL.
 */
export function isRemoteSessionLocal(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_local_') === true ||
    ingressUrl?.includes('localhost') === true
  )
}

/**
 * Get the base URL for Claude AI based on environment.
 */
export function getClaudeAiBaseUrl(
  sessionId?: string,
  ingressUrl?: string,
): string {
  if (isRemoteSessionLocal(sessionId, ingressUrl)) {
    return LOOM_AI_LOCAL_BASE_URL
  }
  if (isRemoteSessionStaging(sessionId, ingressUrl)) {
    return LOOM_AI_STAGING_BASE_URL
  }
  return LOOM_AI_BASE_URL
}

/**
 * Get the full session URL for a remote session.
 *
 * The cse_→session_ translation is a temporary shim gated by
 * tengu_bridge_repl_v2_cse_shim_enabled (see isCseShimEnabled). Worker
 * endpoints (/v1/code/sessions/{id}/worker/*) want `cse_*` but the loom.aicoda.tech
 * frontend currently routes on `session_*` (compat/convert.go:27 validates
 * TagSession). Same UUID body, different tag prefix. Once the server tags by
 * environment_kind and the frontend accepts `cse_*` directly, flip the gate
 * off. No-op for IDs already in `session_*` form. See toCompatSessionId in
 * src/bridge/sessionIdCompat.ts for the canonical helper (lazy-required here
 * to keep constants/ leaf-of-DAG at module-load time).
 */
export function getRemoteSessionUrl(
  sessionId: string,
  ingressUrl?: string,
): string {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { toCompatSessionId } =
    require('../bridge/sessionIdCompat.js') as typeof import('../bridge/sessionIdCompat.js')
  /* eslint-enable @typescript-eslint/no-require-imports */
  const compatId = toCompatSessionId(sessionId)
  const baseUrl = getClaudeAiBaseUrl(compatId, ingressUrl)
  return `${baseUrl}/code/${compatId}`
}
