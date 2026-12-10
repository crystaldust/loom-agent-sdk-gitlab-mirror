import type { AgentErrorCode, RuntimeTimeoutDetails } from './types.js'

const SDK_ERROR_CODES: Record<AgentErrorCode, true> = {
  invalid_config: true,
  runtime_unavailable: true,
  protocol_mismatch: true,
  domain_knowledge_unavailable: true,
  skills_unavailable: true,
  session_busy: true,
  session_closed: true,
  session_not_found: true,
  session_recovery_failed: true,
  session_persistence_failed: true,
  model_auth_error: true,
  model_rate_limited: true,
  model_timeout: true,
  model_request_error: true,
  context_length_exceeded: true,
  content_filtered: true,
  max_output_tokens_exceeded: true,
  stream_repetition_detected: true,
  stream_interrupted: true,
  tool_execution_error: true,
  invalid_result_submission: true,
  runtime_crashed: true,
}

const RETRYABLE_ERROR_CODES: ReadonlySet<AgentErrorCode> = new Set([
  'model_rate_limited',
  'model_timeout',
  'stream_interrupted',
  'stream_repetition_detected',
])

export function isRetryableErrorCode(code: AgentErrorCode): boolean {
  return RETRYABLE_ERROR_CODES.has(code)
}

export class AgentSdkError extends Error {
  readonly code: AgentErrorCode
  readonly retryable: boolean
  override readonly cause?: unknown
  readonly timeout?: RuntimeTimeoutDetails

  constructor(code: AgentErrorCode, message: string, cause?: unknown, timeout?: RuntimeTimeoutDetails) {
    super(message)
    this.name = 'AgentSdkError'
    this.code = code
    this.retryable = isRetryableErrorCode(code)
    if (cause !== undefined) {
      this.cause = cause
    }
    if (timeout !== undefined) this.timeout = timeout
  }
}

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

const CREDENTIAL_FORMATS = [
  /sk-[A-Za-z0-9_-]{8,}/gi,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /"?x-api-key"?\s*[:=]\s*"?[^\s,;"}]+"?/gi,
]
const CREDENTIAL_PATTERN = new RegExp(CREDENTIAL_FORMATS.map(format => format.source).join('|'), 'gi')
const REDACTED = '[REDACTED]'

export function scrubApiKey(text: string, apiKey?: string): string {
  let out = text
  if (apiKey) {
    out = out.replaceAll(apiKey, REDACTED)
  }
  return out.replace(CREDENTIAL_PATTERN, REDACTED)
}

const CREDENTIAL_MARKERS = ['sk-', 'bearer', 'x-api-key', '"x-api-key']
const MAX_MARKER_PREFIX = Math.max(...CREDENTIAL_MARKERS.map(marker => marker.length - 1))
const INCOMPLETE_CREDENTIAL = /(?:sk-[a-z0-9_-]*|bearer(?:\s+[a-z0-9._~+/=-]*)?|"?x-api-key"?(?:\s*[:=]\s*"?[^\s,;"}]*|\s*))$(?![\s\S])/i
const MAX_CREDENTIAL_BUFFER = 4096

function maskCredentialPrefix(text: string, cut: number, apiKey: string): { output: string; cut: number } {
  // Recognized values can overlap, such as Bearer text containing an
  // x-api-key marker. Mask their union without splitting it at a chunk edge.
  const ranges = CREDENTIAL_FORMATS.flatMap(format => Array.from(text.matchAll(format), match => ({
    start: match.index,
    end: match.index + match[0].length,
  })))
  if (apiKey) {
    for (let start = text.indexOf(apiKey); start >= 0; start = text.indexOf(apiKey, start + apiKey.length)) {
      ranges.push({ start, end: start + apiKey.length })
    }
  }
  ranges.sort((a, b) => a.start - b.start)
  const merged: typeof ranges = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end)
    else merged.push(range)
  }

  let offset = 0
  let output = ''
  for (const range of merged) {
    if (range.start >= cut) break
    if (range.end > cut) {
      cut = range.start
      break
    }
    output += text.slice(offset, range.start) + REDACTED
    offset = range.end
  }
  return { output: output + text.slice(offset, cut), cut }
}

export function scrubToolOutput(text: string, apiKey: string): string {
  return maskCredentialPrefix(text, text.length, apiKey).output
}

export class ToolOutputRedactor {
  private readonly credentialTails = new Map<string, string | null>()

  constructor(private readonly apiKey: string) {}

  push(toolUseId: string, chunk: string): string {
    const pending = this.credentialTails.get(toolUseId)
    if (pending === null) return ''
    const text = (pending ?? '') + chunk
    const incompleteCredential = text.search(INCOMPLETE_CREDENTIAL)
    let cut = incompleteCredential < 0 ? text.length : incompleteCredential
    // Evaluate exact and formatted credentials against the same raw text.
    // Substitution of one match could otherwise expose an overlapping value.
    let held = Math.min(text.length, this.apiKey.length - 1)
    while (held > 0 && !this.apiKey.startsWith(text.slice(-held))) held--
    if (held > 0) cut = Math.min(cut, text.length - held)
    // A marker can itself be split across frames, before the expression can
    // identify the credential that follows it.
    const last = text.slice(-MAX_MARKER_PREFIX).toLowerCase()
    for (const marker of CREDENTIAL_MARKERS) {
      for (let length = 1; length < marker.length; length++) {
        if (last.endsWith(marker.slice(0, length))) cut = Math.min(cut, text.length - length)
      }
    }
    const safe = maskCredentialPrefix(text, cut, this.apiKey)
    cut = safe.cut
    if (cut === text.length) {
      this.credentialTails.delete(toolUseId)
    } else if (text.length - cut <= MAX_CREDENTIAL_BUFFER) {
      this.credentialTails.set(toolUseId, text.slice(cut))
    } else {
      // Avoid unbounded buffering or exposing the continuation of an
      // unusually long credential. The command still supplies a final preview.
      this.credentialTails.set(toolUseId, null)
      return safe.output + REDACTED
    }
    return safe.output
  }

  finish(toolUseId: string): void {
    this.credentialTails.delete(toolUseId)
  }
}

const SECRET_DETAIL_KEY_RE =
  /(?:api[_-]?key|authorization|secret|password|passwd|credential|private[_-]?key|cookie|^(?:x[_-])?auth(?:[_-]?token)?$|^token$|(?:access|refresh|auth|id|session|bearer|api|csrf|oauth|client)[_-]?token)/i

export function scrubDetailsRecord(
  details: Record<string, unknown>,
  apiKey?: string,
  maxStringChars = 4096,
): Record<string, unknown> {
  const ancestors = new WeakSet<object>()
  let visitedNodes = 0
  const maxNodes = 256

  const scrubValue = (value: unknown, depth: number): unknown => {
    if (depth > 4 || visitedNodes >= maxNodes) return '[TRUNCATED]'
    if (typeof value === 'string') {
      const cleaned = scrubApiKey(value, apiKey)
      return cleaned.length > maxStringChars ? cleaned.slice(-maxStringChars) : cleaned
    }
    if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
      return value
    }
    if (typeof value === 'object') {
      if (ancestors.has(value)) return '[CIRCULAR]'
      visitedNodes += 1
      ancestors.add(value)
      try {
        if (Array.isArray(value)) {
          return value.slice(0, 32).map((item) => scrubValue(item, depth + 1))
        }
        if (value instanceof Error) {
          const out: Record<string, unknown> = {
            name: scrubValue(value.name, depth + 1),
            message: scrubValue(value.message, depth + 1),
          }
          if ('code' in value && (value as { code?: unknown }).code !== undefined) {
            out.code = scrubValue((value as { code?: unknown }).code, depth + 1)
          }
          if (value.cause !== undefined) {
            out.cause = scrubValue(value.cause, depth + 1)
          }
          return out
        }
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
          if (SECRET_DETAIL_KEY_RE.test(k)) {
            out[k] = '[REDACTED]'
          } else {
            out[k] = scrubValue(v, depth + 1)
          }
        }
        return out
      } finally {
        ancestors.delete(value)
      }
    }
    return String(value)
  }
  return scrubValue(details, 0) as Record<string, unknown>
}

const HTTP_400_RE = /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*400\b/i
const HTTP_401_RE = /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*401\b/i
const HTTP_413_RE = /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*413\b/i
const HTTP_429_RE = /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*429\b/i
const HTTP_5XX_RE = /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*(?:500|502|503|504)\b/i

export function matchContextLengthMessage(message: string): boolean {
  const msg = message.toLowerCase()
  return (
    msg.includes('prompt is too long') ||
    msg.includes('blocking limit') ||
    msg.includes('conversation too long') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length') ||
    HTTP_413_RE.test(msg)
  )
}

function matchContentFilterMessage(msg: string): boolean {
  return (
    msg.includes('content_filter') ||
    msg.includes('content safety') ||
    msg.includes('内容安全策略') ||
    msg.includes('unable to respond to this request')
  )
}

function matchMaxOutputTokensMessage(msg: string): boolean {
  return (
    msg.includes('max_output_tokens') ||
    msg.includes('output token maximum') ||
    msg.includes('reached its context window limit')
  )
}

function matchStreamRepetitionMessage(msg: string): boolean {
  return msg.includes('stream_repetition') || msg.includes('repetition loop')
}

function matchStreamInterruptedMessage(msg: string): boolean {
  return (
    msg.includes('message_stop') ||
    msg.includes('incomplete response') ||
    msg.includes('empty response') ||
    msg.includes('stream ended') ||
    msg.includes('econnreset') ||
    msg.includes('premature close') ||
    msg.includes('compaction interrupted')
  )
}

function matchModelRequestMessage(msg: string): boolean {
  return (
    HTTP_400_RE.test(msg) ||
    HTTP_5XX_RE.test(msg) ||
    msg.includes('invalid_request_error') ||
    msg.includes('model_request_error') ||
    msg.includes('api_error') ||
    msg.includes('api error') ||
    msg.includes('overloaded_error') ||
    msg.includes('internal server error')
  )
}

export function mapRuntimeErrorCode(rawCode?: string, message?: string): AgentErrorCode {
  const code = (rawCode ?? '').toLowerCase()
  const msg = (message ?? '').toLowerCase()
  if (Object.hasOwn(SDK_ERROR_CODES, code)) return code as AgentErrorCode
  if (code === 'invalid_params') return 'invalid_config'
  if (['not_initialized', 'unknown_method', 'unknown_thread', 'thread_exists', 'thread_busy'].includes(code)) {
    return 'protocol_mismatch'
  }
  if (code === 'exit') {
    return 'runtime_crashed'
  }
  if (code === 'spawn_failed') {
    return 'runtime_unavailable'
  }
  if (msg.includes('domain_knowledge_unavailable')) {
    return 'domain_knowledge_unavailable'
  }
  if (msg.includes('skills_unavailable')) {
    return 'skills_unavailable'
  }
  if (msg.includes('invalid_result_submission')) {
    return 'invalid_result_submission'
  }
  if (code === 'blocking_limit' || code === 'context_limit_blocking' || code === 'prompt_too_long') {
    return 'context_length_exceeded'
  }
  if (code === 'content_filter' || code === 'refusal') {
    return 'content_filtered'
  }
  if (code === 'max_output_tokens') {
    return 'max_output_tokens_exceeded'
  }
  if (code === 'stream_repetition' || code === 'stream_repetition_loop' || code === 'repetition_loop') {
    return 'stream_repetition_detected'
  }
  if (code === 'authentication_failed') {
    return 'model_auth_error'
  }
  if (code === 'rate_limit') {
    return 'model_rate_limited'
  }

  // Structured model request / API error codes: classify within model domain only.
  if (code === 'invalid_request') {
    if (matchContextLengthMessage(msg)) return 'context_length_exceeded'
    if (matchContentFilterMessage(msg)) return 'content_filtered'
    if (matchMaxOutputTokensMessage(msg)) return 'max_output_tokens_exceeded'
    return 'model_request_error'
  }
  if (code === 'api_error' || code === 'overloaded_error') {
    if (matchContextLengthMessage(msg)) return 'context_length_exceeded'
    if (matchContentFilterMessage(msg)) return 'content_filtered'
    if (matchMaxOutputTokensMessage(msg)) return 'max_output_tokens_exceeded'
    if (matchStreamRepetitionMessage(msg)) return 'stream_repetition_detected'
    if (HTTP_401_RE.test(msg) || msg.includes('authentication') || msg.includes('invalid api key')) {
      return 'model_auth_error'
    }
    if (HTTP_429_RE.test(msg) || msg.includes('rate limit')) {
      return 'model_rate_limited'
    }
    if (msg.includes('timeout') || msg.includes('timed out')) {
      return 'model_timeout'
    }
    if (matchStreamInterruptedMessage(msg)) {
      return 'stream_interrupted'
    }
    return 'model_request_error'
  }

  // Generic turn_failed: preserve tool execution failures (ENOENT, bash timeouts, git auth/protocol)
  // unless the message clearly signals a model/API/stream failure.
  if (code === 'turn_failed') {
    if (matchContextLengthMessage(msg)) return 'context_length_exceeded'
    if (matchContentFilterMessage(msg)) return 'content_filtered'
    if (matchMaxOutputTokensMessage(msg)) return 'max_output_tokens_exceeded'
    if (matchStreamRepetitionMessage(msg)) return 'stream_repetition_detected'
    if (HTTP_401_RE.test(msg) || msg.includes('invalid api key')) return 'model_auth_error'
    if (HTTP_429_RE.test(msg) || msg.includes('rate limit')) return 'model_rate_limited'
    if (
      (msg.includes('timeout') || msg.includes('timed out')) &&
      (msg.includes('api') || msg.includes('model') || msg.includes('request') || msg.includes('anthropic'))
    ) {
      return 'model_timeout'
    }
    if (matchStreamInterruptedMessage(msg)) return 'stream_interrupted'
    if (matchModelRequestMessage(msg) || msg.includes('model') || msg.includes('api') || msg.includes('socket') || msg.includes('network')) {
      return 'model_request_error'
    }
    return 'tool_execution_error'
  }

  // Untyped / fallback classification.
  if (msg.includes('enoent') || msg.includes('eacces')) {
    return 'runtime_unavailable'
  }
  if (matchContextLengthMessage(msg)) {
    return 'context_length_exceeded'
  }
  if (matchContentFilterMessage(msg)) {
    return 'content_filtered'
  }
  if (matchMaxOutputTokensMessage(msg)) {
    return 'max_output_tokens_exceeded'
  }
  if (matchStreamRepetitionMessage(msg)) {
    return 'stream_repetition_detected'
  }
  if (HTTP_401_RE.test(msg) || msg.includes('authentication') || msg.includes('invalid api key')) {
    return 'model_auth_error'
  }
  if (HTTP_429_RE.test(msg) || msg.includes('rate limit')) {
    return 'model_rate_limited'
  }
  if (msg.includes('timeout') || msg.includes('timed out')) {
    return 'model_timeout'
  }
  if (matchStreamInterruptedMessage(msg)) {
    return 'stream_interrupted'
  }
  if (matchModelRequestMessage(msg)) {
    return 'model_request_error'
  }
  if (msg.includes('protocol')) {
    return 'protocol_mismatch'
  }
  return 'runtime_crashed'
}
