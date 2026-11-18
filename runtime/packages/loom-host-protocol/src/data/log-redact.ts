import whitelist from "./log-redact-whitelist.json"
import rules from "./log-redact-rules.json"

export const BUILTIN_TOOLS = new Set(whitelist.builtinTools)
export const BUILTIN_SLASH = new Set(whitelist.builtinSlashCommands)
export const BUILTIN_SKILL = new Set(whitelist.builtinSkills)
export const BUILTIN_MCP = new Set([
  "github","context7","filesystem","loom-in-chrome","computer-use",
])

const UUID_RE = new RegExp(rules.urlPath.uuidPattern, "i")
const HEX_LONG_RE = new RegExp(rules.urlPath.longHexPattern, "i")
const NUM_ID_RE = new RegExp(`^\\d{${rules.urlPath.numericIdMinDigits},}$`)
const FILE_RE = new RegExp(rules.urlPath.filePattern)
const SECRET_REPLACEMENT: string = (rules as any).secretPatterns?.replacement ?? "***"
// JS RegExp 不支持 (?i) 内联 flag：剥前缀转 "i" flag。Kotlin/C# 直接用原文。
const SECRET_REGEXPS: RegExp[] = (((rules as any).secretPatterns?.patterns ?? []) as string[]).map(
  (p) => (p.startsWith("(?i)") ? new RegExp(p.slice(4), "gi") : new RegExp(p, "g")),
)
const ERROR_TEXT_MAX = 512

export function redactUrlPath(input: string): string {
  const noQuery = input.split("?")[0]
  const parts = noQuery.split("/").map((seg, idx, arr) => {
    if (!seg) return seg
    if (UUID_RE.test(seg)) return rules.urlPath.uuidReplacement
    if (HEX_LONG_RE.test(seg)) return rules.urlPath.hexReplacement
    if (NUM_ID_RE.test(seg)) return rules.urlPath.idReplacement
    if (idx === arr.length - 1 && FILE_RE.test(seg)) return rules.urlPath.fileReplacement
    return seg
  })
  return parts.join("/")
}

export function redactToolName(name: string): string {
  if (BUILTIN_TOOLS.has(name)) return name
  if (!name.startsWith(rules.toolName.mcpPrefix)) return name
  const parts = name.split("__")
  if (parts.length < 3) return name
  return `${rules.toolName.mcpPrefix}${rules.toolName.redactedServer}__${parts.slice(2).join("__")}`
}

export function redactSlashCommand(cmd: string): string {
  const first = cmd.split(/\s+/)[0]
  if (BUILTIN_SLASH.has(first)) return first
  return rules.slashCommand.fallback
}

/** 仅做 secretPatterns 擦除（不截断、不动控制字符）。落盘 bodyPreview 的统一前置。 */
export function scrubSecrets(input: string): string {
  if (!input) return input
  let out = input
  for (const re of SECRET_REGEXPS) out = out.replace(re, SECRET_REPLACEMENT)
  return out
}

// 逗号、分号、括号及单引号均可出现在凭证中，不能用作脱敏边界。
const URL_USERINFO_RE = /\b((?:wss?|https?):\/\/)[^/\s?#]*@/gi
const JSON_STRING_RE = /"(?:\\.|[^"\\])*"/g
const URL_QUERY_KEY_RE = /[?&]([^?&#=\s"<>]+)=/g
const URL_QUERY_VALUE_RE = /^[^&#\s]*/
const URL_SENSITIVE_QUERY_KEYS = new Set([
  "session_id", "user_id", "token", "access_token", "refresh_token", "id_token",
  "ticket", "signature", "secret", "api_key", "password", "passwd", "pwd", "auth",
])

function redactQueryCredentials(input: string, preserveTrailingTruncation: boolean): string {
  let out = ""
  let copiedUntil = 0
  for (const match of input.matchAll(URL_QUERY_KEY_RE)) {
    if (match.index < copiedUntil) continue
    let key: string
    try {
      key = decodeURIComponent(match[1]).toLowerCase()
    } catch {
      continue
    }
    if (!URL_SENSITIVE_QUERY_KEYS.has(key)) continue
    const valueStart = match.index + match[0].length
    const value = URL_QUERY_VALUE_RE.exec(input.slice(valueStart))?.[0] ?? ""
    if (!value) continue
    // 二次脱敏可能遇到被长度上限截断的替换标记（如 "**…"），原样保留才严格幂等。
    const alreadyTruncated = preserveTrailingTruncation && valueStart + value.length === input.length &&
      value.endsWith("…") && SECRET_REPLACEMENT.startsWith(value.slice(0, -1))
    out += input.slice(copiedUntil, valueStart) + (alreadyTruncated ? value : SECRET_REPLACEMENT)
    copiedUntil = valueStart + value.length
  }
  return out + input.slice(copiedUntil)
}

/** 擦除 URL 中的 user:pass@ 与敏感 query 参数（session_id/user_id/token/ticket/signature 等）。 */
export function redactUrlCredentials(input: string): string {
  if (!input) return input
  const redactText = (text: string, preserveTrailingTruncation: boolean): string =>
    redactQueryCredentials(text.replace(URL_USERINFO_RE, `$1${SECRET_REPLACEMENT}@`), preserveTrailingTruncation)
  // 只有完整合法 JSON 才可信任字符串边界；普通错误文本中的引号也可能属于原始凭证。
  try {
    JSON.parse(input)
  } catch {
    return redactText(input, true)
  }
  // 只替换字符串 token，保留 JSONL 的结构、字段顺序、空白和其他诊断字段。
  return input.replace(JSON_STRING_RE, (token: string) => {
    const value: unknown = JSON.parse(token)
    if (typeof value !== "string") return token
    const redacted = redactText(value, false)
    return redacted === value ? token : JSON.stringify(redacted)
  })
}

function scrubAndTruncate(input: string, maxLen: number): string {
  if (!input) return input
  let out = scrubSecrets(redactUrlCredentials(input.replace(/[\x00-\x09\x0B-\x1F\x7F]/g, " ")))
  // 若已经是截断态（长度为 maxLen + 1 且末尾为 "…"），不再二次截断以保持严格幂等
  if (out.length > maxLen && !(out.length === maxLen + 1 && out.endsWith("…"))) {
    // 截断可能使完整 JSON 变为普通文本，按最终语法边界再归一化，避免下一次脱敏继续改写。
    out = scrubSecrets(redactUrlCredentials(out.slice(0, maxLen) + "…"))
  }
  return out
}

/** 错误文本统一入口：控制字符清理 + secretPatterns 与 URL 凭证擦除 + 幂等截断。tool errorMessage / trace errorDetail 共用。 */
export function sanitizeErrorText(input: string, maxLen: number = ERROR_TEXT_MAX): string {
  return scrubAndTruncate(input, maxLen)
}

const STACK_TEXT_MAX = 2048

export interface RawErrorDiagnostics {
  name?: string
  message: string
  code?: string | number
  errno?: string | number
  syscall?: string
  address?: string
  port?: number
  stack?: string
  rpcCode?: number
  rpcData?: unknown
  closeCode?: number
  closeReason?: string
  status?: number
  cause?: RawErrorDiagnostics | string
}

function extractRawErrorInternal(
  err: unknown,
  maxCauseDepth: number,
  seen: Set<unknown>,
): RawErrorDiagnostics {
  if (err == null) {
    return { message: String(err) }
  }
  if (typeof err !== "object") {
    return { message: sanitizeErrorText(String(err), ERROR_TEXT_MAX) }
  }
  if (seen.has(err)) {
    return { message: "[circular]" }
  }
  seen.add(err)

  const raw = err as Record<string, unknown>
  const safeGet = (target: Record<string, unknown> | undefined, key: string): unknown => {
    if (!target) return undefined
    try {
      return target[key]
    } catch {
      return undefined
    }
  }
  // WebSocket ErrorEvent 包装器：真实 Error 在 .error 属性上（Error 的 message/stack/name/cause 不可枚举，不能靠对象展开复制）
  const rawErrorProp = safeGet(raw, "error")
  const inner =
    rawErrorProp && typeof rawErrorProp === "object" ? (rawErrorProp as Record<string, unknown>) : undefined
  const pick = (key: string): unknown => {
    const fromInner = safeGet(inner, key)
    if (fromInner !== undefined) return fromInner
    return safeGet(raw, key)
  }

  const pickedMsg = pick("message")
  const rawMessage =
    typeof pickedMsg === "string" && pickedMsg.length > 0
      ? pickedMsg
      : (() => {
          try {
            return JSON.stringify(inner ?? raw)
          } catch {
            try {
              return String(inner ?? raw)
            } catch {
              return "[unreadable-error]"
            }
          }
        })()

  const diag: RawErrorDiagnostics = {
    message: sanitizeErrorText(rawMessage, ERROR_TEXT_MAX),
  }

  const rawName = pick("name")
  const name = typeof rawName === "string" ? rawName : undefined
  if (name) diag.name = sanitizeErrorText(name, 128)

  const code = pick("code")
  if (typeof code === "string" || typeof code === "number") {
    diag.code = typeof code === "string" ? sanitizeErrorText(code, 128) : code
  }
  const errno = pick("errno")
  if (typeof errno === "string" || typeof errno === "number") {
    diag.errno = typeof errno === "string" ? sanitizeErrorText(errno, 128) : errno
  }
  const syscall = pick("syscall")
  if (typeof syscall === "string") {
    diag.syscall = sanitizeErrorText(syscall, 128)
  }
  const address = pick("address")
  if (typeof address === "string") {
    diag.address = sanitizeErrorText(address, 256)
  }
  const port = pick("port")
  if (typeof port === "number") {
    diag.port = port
  }
  const rpcCode = pick("rpcCode")
  if (typeof rpcCode === "number") {
    diag.rpcCode = rpcCode
  }
  const rpcData = pick("rpcData") !== undefined ? pick("rpcData") : pick("data")
  if (rpcData !== undefined) {
    diag.rpcData = sanitizeLogMeta(rpcData)
  }
  const closeCode = pick("closeCode")
  if (typeof closeCode === "number") {
    diag.closeCode = closeCode
  }
  const closeReason = pick("closeReason")
  if (typeof closeReason === "string" && closeReason.length > 0) {
    diag.closeReason = sanitizeErrorText(closeReason, 256)
  }
  const rawStatus = pick("status") ?? pick("statusCode")
  const status = typeof rawStatus === "number" ? rawStatus : undefined
  if (status !== undefined) {
    diag.status = status
  }

  const rawStack = pick("stack")
  const stack = typeof rawStack === "string" ? rawStack : undefined
  if (stack) {
    diag.stack = scrubAndTruncate(stack, STACK_TEXT_MAX)
  }

  const cause = pick("cause")
  if (cause !== undefined && cause !== null) {
    if (seen.has(cause)) {
      diag.cause = "[circular]"
    } else if (maxCauseDepth <= 0) {
      diag.cause = "[max-cause-depth]"
    } else if (typeof cause === "object") {
      diag.cause = extractRawErrorInternal(cause, maxCauseDepth - 1, seen)
    } else {
      diag.cause = sanitizeErrorText(String(cause), ERROR_TEXT_MAX)
    }
  }

  return diag
}

/**
 * 提取底层原始错误的完整诊断结构（保留 message/code/errno/syscall/stack/rpcCode/rpcData/closeCode/cause 链），
 * 并对所有文本字段执行脱敏与截断，结果可直接挂入日志 meta 落盘。
 */
export function extractRawError(err: unknown, maxCauseDepth: number = 5): RawErrorDiagnostics {
  try {
    return extractRawErrorInternal(err, maxCauseDepth, new Set())
  } catch {
    return { message: "[unreadable-error]" }
  }
}

/**
 * 将原始错误格式化为单行可读诊断摘要，保留顶层与底层 cause 的 code/rpcCode/closeCode/message，
 * 供只能接收 string 的日志通道或 UI 错误提示消费。
 */
export function formatRawErrorSummary(err: unknown): string {
  try {
    const diag = extractRawError(err)
    const parts: string[] = []
    let cur: RawErrorDiagnostics | string | undefined = diag
    let depth = 0
    while (cur && depth < 6) {
      if (typeof cur === "string") {
        parts.push(cur)
        break
      }
      const tags: string[] = []
      if (cur.name && cur.name !== "Error") tags.push(cur.name)
      if (cur.code !== undefined) tags.push(`code=${cur.code}`)
      if (cur.syscall) tags.push(`syscall=${cur.syscall}`)
      if (cur.rpcCode !== undefined) tags.push(`rpcCode=${cur.rpcCode}`)
      if (cur.closeCode !== undefined) tags.push(`closeCode=${cur.closeCode}`)
      if (cur.status !== undefined) tags.push(`status=${cur.status}`)
      const prefix = tags.length > 0 ? `[${tags.join(" ")}] ` : ""
      parts.push(`${prefix}${cur.message}`)
      cur = cur.cause
      depth++
    }
    return parts.join(" <- ")
  } catch {
    return "[unreadable-error]"
  }
}

const CREDENTIAL_META_KEYS = new Set([
  "authorization",
  "proxyauthorization",
  "cookie",
  "setcookie",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
  "xapikey",
  "xloomtoken",
  "loomtoken",
  "secret",
  "clientsecret",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "privatekey",
  "sessiontoken",
  "authtoken",
  "bearer",
  "ticket",
  "signature",
])

const BODY_PAYLOAD_KEYS = new Set([
  "prompt",
  "rawprompt",
  "systemprompt",
  "appendsystemprompt",
  "identitysystemprompt",
  "messages",
  "seedmessages",
  "requestbody",
  "responsebody",
  "body",
  "chunks",
  "base64",
  "imagedata",
  "content",
  "input",
])

const MAX_META_DEPTH = 4
const MAX_META_KEYS = 50
const MAX_META_ARRAY = 50

function normalizeMetaKey(key: string): string {
  return key.trim().toLowerCase().replace(/[_-]/g, "")
}

function sanitizeLogMetaInternal(
  val: unknown,
  depth: number,
  seen: WeakSet<object>,
  parentKey?: string,
): unknown {
  if (val === null || val === undefined) return val
  if (typeof val === "boolean" || typeof val === "number") return val
  if (typeof val === "bigint") return String(val)
  if (typeof val === "string") {
    const maxLen = parentKey === "stack" ? STACK_TEXT_MAX : ERROR_TEXT_MAX
    return scrubAndTruncate(val, maxLen)
  }
  if (typeof val !== "object") {
    return scrubAndTruncate(String(val), ERROR_TEXT_MAX)
  }
  if (seen.has(val)) {
    return "[circular]"
  }
  if (val instanceof Error) {
    // Error 实例先提取为 plain object，再走相同的递归脱敏路径，确保二次 sanitizeLogMeta 严格幂等
    const extracted = extractRawError(val)
    return sanitizeLogMetaInternal(extracted, depth, seen, parentKey)
  }
  if (depth > MAX_META_DEPTH) {
    return "[max-depth]"
  }
  seen.add(val)

  if (Array.isArray(val)) {
    // 若超长，取前 MAX_META_ARRAY - 1 项并追加 1 个汇总标记，使结果长度恰好为 MAX_META_ARRAY（二次调用不重复截断）
    const limit = val.length > MAX_META_ARRAY ? MAX_META_ARRAY - 1 : val.length
    const out: unknown[] = []
    for (let i = 0; i < limit; i++) {
      out.push(sanitizeLogMetaInternal(val[i], depth + 1, seen))
    }
    if (val.length > MAX_META_ARRAY) {
      out.push(`[+${val.length - limit} more]`)
    }
    seen.delete(val)
    return out
  }

  const obj = val as Record<string, unknown>
  let keys: string[]
  try {
    keys = Object.keys(obj)
  } catch {
    seen.delete(val)
    return {}
  }
  const keyLimit = keys.length > MAX_META_KEYS ? MAX_META_KEYS - 1 : keys.length
  const out: Record<string, unknown> = {}

  for (let i = 0; i < keyLimit; i++) {
    const k = keys[i]
    const norm = normalizeMetaKey(k)
    if (CREDENTIAL_META_KEYS.has(norm)) {
      out[k] = SECRET_REPLACEMENT
      continue
    }
    if (BODY_PAYLOAD_KEYS.has(norm)) {
      out[k] = "[redacted-body]"
      continue
    }
    let v: unknown
    try {
      v = obj[k]
    } catch {
      v = "[unreadable]"
    }
    out[k] = sanitizeLogMetaInternal(v, depth + 1, seen, norm)
  }
  if (keys.length > MAX_META_KEYS) {
    out._truncatedKeys = keys.length - keyLimit
  }
  seen.delete(val)
  return out
}

/**
 * 递归清洗结构化日志 meta（如 cli_event.meta、SDK LogContext）：
 * - 敏感凭证键名直接替换为 "***"
 * - 请求正文/大载荷键名替换为固定 "[redacted-body]"
 * - Error 实例自动展开为 RawErrorDiagnostics
 * - 所有字符串执行 secretPatterns + URL 凭证脱敏与截断
 * - 严格满足二次调用幂等：sanitizeLogMeta(sanitizeLogMeta(x)) === sanitizeLogMeta(x)
 */
export function sanitizeLogMeta(value: unknown): unknown {
  if (value === null || value === undefined) return value
  try {
    return sanitizeLogMetaInternal(value, 0, new WeakSet())
  } catch {
    return {}
  }
}
