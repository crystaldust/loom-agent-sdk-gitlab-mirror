import type { ModelConfig } from './types.js'

const NEUTRALIZED_PREFIXES = ['ANTHROPIC_', 'CLAUDE_', 'LOOM_', 'ICODE_', 'DEEPSEEK_', 'OPENAI_']

const NEUTRALIZED_EXACT_KEYS = [
  'CLAUDECODE',
  'DEBUG',
  'DEBUG_SDK',
  'API_TIMEOUT_MS',
  'API_STREAM_TTFB_TIMEOUT_MS',
  'BASH_DEFAULT_TIMEOUT_MS',
  'BASH_MAX_TIMEOUT_MS',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'CURL_CA_BUNDLE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'TAVILY_API_KEY',
  'MAX_THINKING_TOKENS',
]

export function isNeutralizedRuntimeEnvKey(key: string): boolean {
  const upper = key.toUpperCase()
  return (
    NEUTRALIZED_PREFIXES.some((prefix) => upper.startsWith(prefix)) ||
    NEUTRALIZED_EXACT_KEYS.includes(key) ||
    NEUTRALIZED_EXACT_KEYS.includes(upper)
  )
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Invalid model.baseUrl')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('model.baseUrl must use http or https')
  }
  if (parsed.username || parsed.password || trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('model.baseUrl must not contain credentials, query parameters, or a fragment')
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  if (normalizedPath.endsWith('/v1/messages')) {
    throw new Error('model.baseUrl must be the API root without /v1/messages')
  }
  parsed.pathname = normalizedPath
  return parsed.toString().replace(/\/+$/, '')
}

function buildSanitizedBaseEnv(options: {
  runtimeConfigDir: string
  sdkHomeDir?: string
  accountKey?: string
  redactApiKey?: string
  baseEnv?: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  const sourceEnv = options.baseEnv ?? process.env
  const env: NodeJS.ProcessEnv = {}
  const isWindows = process.platform === 'win32'

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (options.redactApiKey && containsModelCredential(value, options.redactApiKey)) continue
    const comparisonKey = isWindows ? key.toUpperCase() : key
    if (NEUTRALIZED_PREFIXES.some((prefix) => comparisonKey.startsWith(prefix))) continue
    if (NEUTRALIZED_EXACT_KEYS.includes(comparisonKey)) continue
    env[key] = value
  }

  // Isolated Loom runtime configuration (zero CLAUDE_* / ANTHROPIC_* keys emitted)
  env.LOOM_CONFIG_DIR = options.runtimeConfigDir
  if (options.sdkHomeDir) {
    env.LOOM_AGENT_SDK_HOME = options.sdkHomeDir
  }
  if (options.accountKey) {
    env.LOOM_AGENT_SDK_ACCOUNT_KEY = options.accountKey
  }
  env.LOOM_APP_SERVER = '1'
  env.LOOM_DIRECT_PROVIDER = '1'
  if (!isWindows) env.LOOM_INTERNAL_HOST_LIVENESS_FD = '3'

  // Disable ACP / Loom tunnel / cloud providers / background side-effects
  env.LOOM_LLM_TUNNEL_DISABLE = '1'
  env.LOOM_LLM_TUNNEL_REQUIRED = ''
  env.LOOM_LLM_TUNNEL_FALLBACK = '0'
  env.LOOM_LLM_TUNNEL_ENDPOINT = ''
  env.LOOM_USE_BEDROCK = ''
  env.LOOM_USE_VERTEX = ''
  env.LOOM_USE_FOUNDRY = ''
  env.LOOM_OAUTH_TOKEN = ''
  env.LOOM_API_AUTH_TOKEN = ''
  env.LOOM_API_CUSTOM_HEADERS = ''
  env.LOOM_EXTRA_BODY = ''
  env.LOOM_DISABLE_THINKING = '1'
  env.DISABLE_INTERLEAVED_THINKING = '1'
  env.MAX_THINKING_TOKENS = '0'
  env.LOOM_DISABLE_EXPERIMENTAL_BETAS = '1'
  env.LOOM_DISABLE_NONSTREAMING_FALLBACK = '1'
  env.LOOM_DISABLE_BACKGROUND_TASKS = '1'
  env.LOOM_DISABLE_AUTO_MEMORY = '1'
  env.LOOM_DISABLE_CONTEXT_MDS = '1'
  env.LOOM_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  env.LOOM_LOG_CAPTURE_PAYLOAD = 'off'
  env.DISABLE_AUTOUPDATER = '1'
  env.LOOM_PROVIDER_MANAGED_BY_HOST = '1'
  return env
}

export function buildIsolatedRuntimeEnv(options: {
  runtimeConfigDir: string
  sdkHomeDir?: string
  accountKey?: string
  ripgrepPath?: string
  model: ModelConfig
  baseEnv?: NodeJS.ProcessEnv
  streamBashOutput?: boolean
}): NodeJS.ProcessEnv {
  const env = buildSanitizedBaseEnv({
    runtimeConfigDir: options.runtimeConfigDir,
    sdkHomeDir: options.sdkHomeDir,
    accountKey: options.accountKey,
    redactApiKey: options.model.apiKey,
    baseEnv: options.baseEnv,
  })
  env.LOOM_MAX_RETRIES = '2'
  if (options.streamBashOutput) env.LOOM_SDK_DOCKER_BASH_PROGRESS = '1'

  // Pin all model slots (including small/fast/subagent fallback) to configured model name;
  // apiKey is NOT passed via env (it is injected in-memory via thread/start RPC).
  env.LOOM_API_BASE_URL = normalizeBaseUrl(options.model.baseUrl)
  env.LOOM_API_MODEL = options.model.model
  env.LOOM_API_SMALL_FAST_MODEL = options.model.model
  env.LOOM_API_DEFAULT_OPUS_MODEL = options.model.model
  env.LOOM_API_DEFAULT_SONNET_MODEL = options.model.model
  env.LOOM_API_DEFAULT_HAIKU_MODEL = options.model.model
  env.LOOM_SUBAGENT_MODEL = options.model.model
  env.LOOM_MAX_CONTEXT_TOKENS = String(options.model.maxContextTokens)
  env.LOOM_MAX_OUTPUT_TOKENS = String(options.model.maxOutputTokens)

  if (options.model.requestTimeoutMs !== undefined) {
    env.API_TIMEOUT_MS = String(options.model.requestTimeoutMs)
    env.LOOM_STREAM_IDLE_TIMEOUT_MS = String(options.model.requestTimeoutMs)
  }

  if (options.ripgrepPath) {
    env.LOOM_RIPGREP_PATH = options.ripgrepPath
  }

  return env
}

export function buildMaintenanceRuntimeEnv(options: {
  runtimeConfigDir: string
  sdkHomeDir?: string
  accountKey?: string
  baseEnv?: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  return buildSanitizedBaseEnv({
    runtimeConfigDir: options.runtimeConfigDir,
    sdkHomeDir: options.sdkHomeDir,
    accountKey: options.accountKey,
    baseEnv: options.baseEnv,
  })
}

function containsModelCredential(value: string, apiKey: string): boolean {
  if (!apiKey) return false
  if (apiKey.length >= 8) return value.includes(apiKey)
  // Short fixture keys must not remove unrelated PATH components (POSIX `/` or Windows `\`).
  // Match them as tokens, while still removing wrappers such as Bearer headers or escaped JSON.
  const tokenChar = /[A-Za-z0-9_./+\-]/
  const windowsPathPrefixChar = /[A-Za-z0-9_.:)\\-]/
  for (let at = value.indexOf(apiKey); at !== -1; at = value.indexOf(apiKey, at + apiKey.length)) {
    const prev = value[at - 1] ?? ''
    const next = value[at + apiKey.length] ?? ''
    const prevIsWindowsPathSep = prev === '\\' && at >= 2 && windowsPathPrefixChar.test(value[at - 2] ?? '')
    const prevIsToken = tokenChar.test(prev) || prevIsWindowsPathSep
    const nextIsToken = tokenChar.test(next)
    if (!prevIsToken && !nextIsToken) return true
  }
  return false
}
