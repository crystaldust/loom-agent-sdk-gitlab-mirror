import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'

const MAX_CACHE_BYTES = 1024 * 1024
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_GIT_CONFIG_COUNT = 10_000

type StringMap = Record<string, string>

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function credentialProtocolValue(value: unknown): string | undefined {
  const text = nonEmptyString(value)
  return text && !/[\0\r\n]/.test(text) ? text : undefined
}

function normalizeHttpUrl(value: unknown): URL | undefined {
  const raw = nonEmptyString(value)
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password || url.search || url.hash) return undefined
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url
}

function normalizedUrlText(value: unknown): string | undefined {
  const url = normalizeHttpUrl(value)
  if (!url) return undefined
  const pathname = url.pathname === '/' ? '' : url.pathname
  return `${url.origin}${pathname}`
}

function parseCredentialRequest(input: string): StringMap | undefined {
  if (Buffer.byteLength(input, 'utf8') > MAX_REQUEST_BYTES) return undefined
  const result: StringMap = {}
  for (const line of input.split(/\r?\n/)) {
    if (line === '') continue
    const separator = line.indexOf('=')
    if (separator <= 0) return undefined
    const key = line.slice(0, separator)
    if (Object.prototype.hasOwnProperty.call(result, key)) return undefined
    result[key] = line.slice(separator + 1)
  }
  return result
}

function requestMatchesSystemUrl(request: StringMap, systemUrl: URL): boolean {
  const protocol = request.protocol
  const host = request.host
  const path = request.path
  if ((protocol !== 'http' && protocol !== 'https') || !host || !path) return false

  let requested: URL
  try {
    requested = new URL(`${protocol}://${host}/${path.replace(/^\/+/, '')}`)
  } catch {
    return false
  }
  if (requested.username || requested.password || requested.search || requested.hash) return false
  if (requested.protocol !== systemUrl.protocol || requested.host !== systemUrl.host) return false

  const basePath = systemUrl.pathname.replace(/\/+$/, '')
  if (!basePath || basePath === '/') return true
  return requested.pathname === basePath || requested.pathname.startsWith(`${basePath}/`)
}

async function readCache(path: string): Promise<unknown> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CACHE_BYTES) return undefined
    const text = await readFile(path, 'utf8')
    if (Buffer.byteLength(text, 'utf8') > MAX_CACHE_BYTES) return undefined
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function readCacheSync(path: string): unknown {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CACHE_BYTES) return undefined
    const text = readFileSync(path, 'utf8')
    if (Buffer.byteLength(text, 'utf8') > MAX_CACHE_BYTES) return undefined
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

type GitLabCredentialEntry = {
  systemUrl: URL
  username: string
  password: string
}

function selectGitLabCredentialEntry(
  raw: unknown,
  env: NodeJS.ProcessEnv,
): GitLabCredentialEntry | undefined {
  const expectedServerUrl = normalizedUrlText(env.LOOM_SERVER_URL)
  const expectedUserId = nonEmptyString(env.ICODE_USER_ID)
  const expectedAdeId = nonEmptyString(env.ICODE_ADE_ID)
  if (!expectedServerUrl || !expectedUserId || !expectedAdeId) return undefined

  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.ades)) return undefined
  if (!nonEmptyString(raw.updatedAt) || normalizedUrlText(raw.serverUrl) !== expectedServerUrl) return undefined

  const matchingAdes = raw.ades.filter((candidate): candidate is Record<string, unknown> => (
    isRecord(candidate) &&
    typeof candidate.adeId === 'number' &&
    Number.isSafeInteger(candidate.adeId) &&
    String(candidate.adeId) === expectedAdeId &&
    nonEmptyString(candidate.userId) === expectedUserId
  ))
  if (matchingAdes.length !== 1) return undefined

  const integrations = matchingAdes[0]!.integrations
  if (!Array.isArray(integrations)) return undefined
  const gitLabEntries = integrations.filter((candidate): candidate is Record<string, unknown> => (
    isRecord(candidate) && (
      nonEmptyString(candidate.name)?.toLowerCase() === 'gitlab' ||
      nonEmptyString(candidate.systemType)?.toLowerCase() === 'gitlab'
    )
  ))
  if (gitLabEntries.length !== 1) return undefined

  const entry = gitLabEntries[0]!
  const systemUrl = normalizeHttpUrl(entry.systemUrl)
  const password = credentialProtocolValue(entry.secret)
  if (!systemUrl || !password) return undefined

  if (entry.username !== undefined && typeof entry.username !== 'string') return undefined
  const rawUsername = nonEmptyString(entry.username)
  if (rawUsername && !credentialProtocolValue(rawUsername)) return undefined
  return {
    systemUrl,
    username: rawUsername ?? 'oauth2',
    password,
  }
}

async function resolveGitLabCredential(
  request: StringMap,
  env: NodeJS.ProcessEnv,
): Promise<{ username: string; password: string } | undefined> {
  const cachePath = nonEmptyString(env.LOOM_INTEGRATION_CREDENTIALS_PATH)
  if (!cachePath) return undefined

  const raw = await readCache(cachePath)
  const entry = selectGitLabCredentialEntry(raw, env)
  if (!entry || !requestMatchesSystemUrl(request, entry.systemUrl)) return undefined
  return {
    username: entry.username,
    password: entry.password,
  }
}

/**
 * Git credential helper 协议入口。任何读取或校验失败都按“没有凭证”处理，且不得记录缓存内容。
 */
export async function handleGitCredentialRequest(
  operation: string,
  input: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (operation !== 'get') return ''
  const request = parseCredentialRequest(input)
  if (!request) return ''
  const credential = await resolveGitLabCredential(request, env)
  if (!credential) return ''
  return `username=${credential.username}\npassword=${credential.password}\n\n`
}

function shellQuoteExecutable(executablePath: string): string {
  const normalized = process.platform === 'win32'
    ? executablePath.replace(/\\/g, '/')
    : executablePath
  return `'${normalized.replace(/'/g, `'\\''`)}'`
}

/**
 * 只修改传入的子进程 env 副本；不触碰用户仓库或全局 Git 配置。
 */
export function appendIntegrationGitConfig(
  env: NodeJS.ProcessEnv,
  executablePath: string = process.execPath,
): NodeJS.ProcessEnv {
  const cachePath = nonEmptyString(env.LOOM_INTEGRATION_CREDENTIALS_PATH)
  if (!cachePath) return env
  const executable = nonEmptyString(executablePath)
  if (!executable) return env
  const entry = selectGitLabCredentialEntry(readCacheSync(cachePath), env)
  if (!entry) return env

  const rawCount = env.GIT_CONFIG_COUNT
  if (rawCount !== undefined && !/^(?:0|[1-9]\d*)$/.test(rawCount)) return env
  const count = rawCount === undefined ? 0 : Number(rawCount)
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_GIT_CONFIG_COUNT - 3) return env

  const scope = normalizedUrlText(entry.systemUrl.toString())
  if (!scope) return env
  const helperKey = `credential.${scope}.helper`
  env[`GIT_CONFIG_KEY_${count}`] = helperKey
  env[`GIT_CONFIG_VALUE_${count}`] = ''
  env[`GIT_CONFIG_KEY_${count + 1}`] = helperKey
  env[`GIT_CONFIG_VALUE_${count + 1}`] = `!${shellQuoteExecutable(executable)} --git-credential-helper`
  env[`GIT_CONFIG_KEY_${count + 2}`] = `credential.${scope}.useHttpPath`
  env[`GIT_CONFIG_VALUE_${count + 2}`] = 'true'
  env.GIT_CONFIG_COUNT = String(count + 3)
  return env
}

export async function readGitCredentialStdin(
  stdin: AsyncIterable<Uint8Array | string> = process.stdin,
): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stdin) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_REQUEST_BYTES) return ''
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
