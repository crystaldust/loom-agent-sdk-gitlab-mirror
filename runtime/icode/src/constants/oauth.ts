import { isEnvTruthy } from 'src/utils/envUtils.js'

// Default to prod config, override with test/staging if enabled
type OauthConfigType = 'prod' | 'staging' | 'local'

function getOauthConfigType(): OauthConfigType {
  if (process.env.USER_TYPE === 'ant') {
    if (isEnvTruthy(process.env.USE_LOCAL_OAUTH)) {
      return 'local'
    }
    if (isEnvTruthy(process.env.USE_STAGING_OAUTH)) {
      return 'staging'
    }
  }
  return 'prod'
}

export function fileSuffixForOauthConfig(): string {
  if (process.env.LOOM_CUSTOM_OAUTH_URL) {
    return '-custom-oauth'
  }
  switch (getOauthConfigType()) {
    case 'local':
      return '-local-oauth'
    case 'staging':
      return '-staging-oauth'
    case 'prod':
      // No suffix for production config
      return ''
  }
}

export const LOOM_AI_INFERENCE_SCOPE = 'user:inference' as const
export const LOOM_AI_PROFILE_SCOPE = 'user:profile' as const
const CONSOLE_SCOPE = 'org:create_api_key' as const
export const OAUTH_BETA_HEADER = 'oauth-2025-04-20' as const

// Console OAuth scopes - for API key creation via Console
export const CONSOLE_OAUTH_SCOPES = [
  CONSOLE_SCOPE,
  LOOM_AI_PROFILE_SCOPE,
] as const

// Loom OAuth scopes - for Loom subscribers (Pro/Max/Team/Enterprise)
export const LOOM_AI_OAUTH_SCOPES = [
  LOOM_AI_PROFILE_SCOPE,
  LOOM_AI_INFERENCE_SCOPE,
  'user:sessions:loom',
  'user:mcp_servers',
  'user:file_upload',
] as const

// All OAuth scopes - union of all scopes used in Claude CLI
// When logging in, request all scopes in order to handle both Console -> Loom redirect
// Ensure that `OAuthConsentPage` in apps repo is kept in sync with this list.
export const ALL_OAUTH_SCOPES = Array.from(
  new Set([...CONSOLE_OAUTH_SCOPES, ...LOOM_AI_OAUTH_SCOPES]),
)

type OauthConfig = {
  BASE_API_URL: string
  CONSOLE_AUTHORIZE_URL: string
  LOOM_AI_AUTHORIZE_URL: string
  /**
   * The loom.aicoda.tech web origin. Separate from LOOM_AI_AUTHORIZE_URL because
   * that now routes through claude.com/cai/* for attribution — deriving
   * .origin from it would give claude.com, breaking links to /code,
   * /settings/connectors, and other loom.aicoda.tech web pages.
   */
  LOOM_AI_ORIGIN: string
  TOKEN_URL: string
  API_KEY_URL: string
  ROLES_URL: string
  CONSOLE_SUCCESS_URL: string
  LOOM_AI_SUCCESS_URL: string
  MANUAL_REDIRECT_URL: string
  CLIENT_ID: string
  OAUTH_FILE_SUFFIX: string
  MCP_PROXY_URL: string
  MCP_PROXY_PATH: string
}

// LOOM PATCH: Disable hardcoded upstream OAuth / MCP proxy endpoints in SDK builds.
// All model endpoints are explicitly configured via ModelConfig.baseUrl; personal
// OAuth flows are not used by the local Agent SDK.
const PROD_OAUTH_CONFIG = {
  BASE_API_URL: '',
  CONSOLE_AUTHORIZE_URL: '',
  LOOM_AI_AUTHORIZE_URL: '',
  LOOM_AI_ORIGIN: 'https://loom.aicoda.tech',
  TOKEN_URL: '',
  API_KEY_URL: '',
  ROLES_URL: '',
  CONSOLE_SUCCESS_URL: '',
  LOOM_AI_SUCCESS_URL: '',
  MANUAL_REDIRECT_URL: '',
  CLIENT_ID: '',
  OAUTH_FILE_SUFFIX: '',
  MCP_PROXY_URL: '',
  MCP_PROXY_PATH: '/v1/mcp/{server_id}',
} as const

/**
 * Client ID Metadata Document URL for MCP OAuth (CIMD / SEP-991).
 */
export const MCP_CLIENT_METADATA_URL =
  'https://loom.aicoda.tech/oauth/loom-client-metadata'

// LOOM PATCH: Staging OAuth configuration removed from SDK builds.
const STAGING_OAUTH_CONFIG: OauthConfig | undefined = undefined

// Three local dev servers: :8000 api-proxy (`api dev start -g ccr`),
// :4000 apps frontend, :3000 Console frontend.
// LOOM PATCH: Gate local OAuth dev config behind USER_TYPE === 'ant' so external
// SDK builds dead-code-eliminate legacy /api/oauth/claude_cli/* and app=claude-code paths.
function getLocalOauthConfig(): OauthConfig {
  if (process.env.USER_TYPE !== 'ant') {
    return PROD_OAUTH_CONFIG
  }
  const api =
    process.env.LOOM_LOCAL_OAUTH_API_BASE?.replace(/\/$/, '') ??
    'http://localhost:8000'
  const apps =
    process.env.LOOM_LOCAL_OAUTH_APPS_BASE?.replace(/\/$/, '') ??
    'http://localhost:4000'
  const consoleBase =
    process.env.LOOM_LOCAL_OAUTH_CONSOLE_BASE?.replace(/\/$/, '') ??
    'http://localhost:3000'
  return {
    BASE_API_URL: api,
    CONSOLE_AUTHORIZE_URL: `${consoleBase}/oauth/authorize`,
    LOOM_AI_AUTHORIZE_URL: `${apps}/oauth/authorize`,
    LOOM_AI_ORIGIN: apps,
    TOKEN_URL: `${api}/v1/oauth/token`,
    API_KEY_URL: `${api}/api/oauth/claude_cli/create_api_key`,
    ROLES_URL: `${api}/api/oauth/claude_cli/roles`,
    CONSOLE_SUCCESS_URL: `${consoleBase}/buy_credits?returnUrl=/oauth/code/success%3Fapp%3Dclaude-code`,
    LOOM_AI_SUCCESS_URL: `${consoleBase}/oauth/code/success?app=claude-code`,
    MANUAL_REDIRECT_URL: `${consoleBase}/oauth/code/callback`,
    CLIENT_ID: '22422756-60c9-4084-8eb7-27705fd5cf9a',
    OAUTH_FILE_SUFFIX: '-local-oauth',
    MCP_PROXY_URL: 'http://localhost:8205',
    MCP_PROXY_PATH: '/v1/toolbox/shttp/mcp/{server_id}',
  }
}

// LOOM PATCH: Gate staging/FedStart custom OAuth allowlist behind USER_TYPE === 'ant'
// so external SDK builds dead-code-eliminate internal domains and fail closed on overrides.
const ALLOWED_OAUTH_BASE_URLS: readonly string[] =
  process.env.USER_TYPE === 'ant'
    ? [
        'https://beacon.loom-staging.aicoda.tech',
        'https://claude.fedstart.com',
        'https://claude-staging.fedstart.com',
      ]
    : []

// Default to prod config, override with test/staging if enabled
export function getOauthConfig(): OauthConfig {
  let config: OauthConfig = (() => {
    switch (getOauthConfigType()) {
      case 'local':
        return getLocalOauthConfig()
      case 'staging':
        return STAGING_OAUTH_CONFIG ?? PROD_OAUTH_CONFIG
      case 'prod':
        return PROD_OAUTH_CONFIG
    }
  })()

  // Allow overriding all OAuth URLs to point to an approved FedStart deployment.
  // Only allowlisted base URLs are accepted to prevent credential leakage.
  const oauthBaseUrl = process.env.LOOM_CUSTOM_OAUTH_URL
  if (oauthBaseUrl) {
    const base = oauthBaseUrl.replace(/\/$/, '')
    if (process.env.USER_TYPE !== 'ant' || !ALLOWED_OAUTH_BASE_URLS.includes(base)) {
      throw new Error(
        'LOOM_CUSTOM_OAUTH_URL is not an approved endpoint.',
      )
    }
    config = {
      ...config,
      BASE_API_URL: base,
      CONSOLE_AUTHORIZE_URL: `${base}/oauth/authorize`,
      LOOM_AI_AUTHORIZE_URL: `${base}/oauth/authorize`,
      LOOM_AI_ORIGIN: base,
      TOKEN_URL: `${base}/v1/oauth/token`,
      API_KEY_URL: `${base}/api/oauth/claude_cli/create_api_key`,
      ROLES_URL: `${base}/api/oauth/claude_cli/roles`,
      CONSOLE_SUCCESS_URL: `${base}/oauth/code/success?app=claude-code`,
      LOOM_AI_SUCCESS_URL: `${base}/oauth/code/success?app=claude-code`,
      MANUAL_REDIRECT_URL: `${base}/oauth/code/callback`,
      OAUTH_FILE_SUFFIX: '-custom-oauth',
    }
  }

  // Allow CLIENT_ID override via environment variable (e.g., for Xcode integration)
  const clientIdOverride = process.env.LOOM_OAUTH_CLIENT_ID
  if (clientIdOverride) {
    config = {
      ...config,
      CLIENT_ID: clientIdOverride,
    }
  }

  return config
}
