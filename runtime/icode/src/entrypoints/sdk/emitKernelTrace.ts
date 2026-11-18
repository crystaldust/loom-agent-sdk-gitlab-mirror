// Topic 2：把 traceableHttp.ts 的 KernelTraceHook 触发的元数据
// 转成 SDK kernel_trace event 走 sdkEventQueue → drainSdkEvents → stream-json stdout。
//
// 装载位置：cli/print.ts 进入 stream-json mode 时 / main.tsx 启动期，调
//   setKernelTraceHook({ onTrace: emitKernelTrace }) + installKernelTrace()
//
// 注意：sdkEventQueue.enqueueSdkEvent 在 TUI 模式（getIsNonInteractiveSession=false）
// 短路 — TUI 模式 stdout 是终端用户界面不能塞 JSON 消息，跳过 emit 是对的。

import { enqueueSdkEvent } from '../../utils/sdkEventQueue.js'
import type { KernelTraceEvent } from '../../utils/traceableHttp.js'
import { buildStructuredRequestPreview } from '../../utils/payloadPreview.js'
import { getSessionId } from '../../bootstrap/state.js'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { logEventTo } from '../../sessionLogger.js'
// 脱敏单一来源：scrubSecrets / sanitizeErrorText 与 redactUrlPath 同走 host-protocol 包
// （secretPatterns SSOT = log-redact-rules.json）。曾因历史原因在此硬编码第 5 份 secretPatterns
// 副本，2026-06-26 de-fork 删除——内核早已依赖本包，无理由保留平行副本。
import { redactUrlPath, scrubSecrets, sanitizeErrorText } from '@loom/host-protocol'
import { createHash } from 'crypto'

function getTraceRequestSessionId(): string {
  // host-id 链（thread > env）与 LBS extra body 共用 resolveHostSessionId（SSOT）；
  // trace 的 network_detail sessionId 须为非空字符串，缺省再回落内核 getSessionId()。
  return resolveHostSessionId() || getSessionId()
}

const DEFAULT_BLOCKED_HEADERS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-loom-token',
  // 协议噪声头（非敏感，纯减噪）：与 networkDetailWriter TS/Kotlin/C# 三份同构保持一致
  'anthropic-beta',
  'anthropic-dangerous-direct-browser-access',
  'anthropic-version',
])
const ON_ERROR_MAX_BYTES = 2048
/**
 * addBody 全文扫描上限：超过此值的 body（多图会话 LLM 请求体可达 10-20MB）
 * 不再全文 scrubSecrets + sha256（7 个 regex + hash 一次 200-500ms 事件循环 CPU），
 * 改为 size 取原文字节数（零扫描）、省略 sha（schema optional）、preview 只 scrub
 * 头部切片。scrub 红线不破：落盘的 preview 仍全量过 secretPatterns。
 * 同类守卫：payloadPreview.ts 的 INPUT_MAX_CHARS（8M 字符，跳过 JSON.parse）刻意
 * 更宽 —— 4-8MB 区间跳过 sha 但仍值得一次 parse 换结构化预览，调整时对照着看。
 */
const FULL_SCAN_MAX_BYTES = 4 * 1024 * 1024

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: false })

class KernelErrorFloodGate {
  private readonly seen = new Set<string>()
  private readonly windows = new Map<string, { start: number; count: number }>()

  allow(sessionId: string, traceId: string, now: number = Date.now()): boolean {
    if (this.seen.has(traceId)) return false
    const w = this.windows.get(sessionId)
    if (!w || now - w.start >= 60_000) {
      this.windows.set(sessionId, { start: now, count: 1 })
    } else {
      if (w.count >= 10) return false
      w.count++
    }
    this.seen.add(traceId)
    // FIFO 淘汰（JS Set 迭代严格按插入序，values().next() 即最早插入项）——
    // 不是访问序 LRU；去重窗口只需"最近 1000 个 traceId"，FIFO 足够（E-6 注释澄清）
    if (this.seen.size > 1000) {
      const oldest = this.seen.values().next().value
      if (oldest !== undefined) this.seen.delete(oldest)
    }
    // 长进程会累积过期 session 窗口（只增不删）：超阈值时惰性清掉过期项防无界增长。
    // 当前 sessionId 的窗口刻意不清（正在写入，过期会在上方分支自然重置）；错误停发后
    // 残留至多 64 个窗口对象，量级可忽略（E-6 评估结论：不值得定时器清理）
    if (this.windows.size > 64) {
      for (const [key, win] of this.windows) {
        if (key !== sessionId && now - win.start >= 60_000) this.windows.delete(key)
      }
    }
    return true
  }
}

// 与 packages/loom-config/src/errorFloodGate.ts 平行：per-trace 去重 + per-session 10/min。
const kernelErrorFloodGate = new KernelErrorFloodGate()

export function emitKernelTrace(ev: KernelTraceEvent): void {
  if (ev.payloadOnly) {
    // fetch 成功路径的后台补发：主 trace（trace_request + stdout kernel_trace）
    // 已在响应头到达时同步 emit 过，这里只落 network_detail，避免重复 trace 行。
    emitKernelTracePayload(ev)
    return
  }
  const errorDetail = ev.errorDetail !== undefined ? sanitizeErrorText(ev.errorDetail) : undefined
  // 同步路径原本可以实时解析会话（响应头到达时 thread 必活）。但隧道路的主 trace 可能由脱离
  // turn 的 pump 触发，届时 threadSessionIds 已被 teardownThread 删掉 —— 故这里也优先用
  // callsite 捕获的字符串。fetch/axios 路的主 trace 不带该字段，行为逐字不变（内部 sweep）。
  const sessionId = ev.threadSessionId ?? getTraceRequestSessionId()
  enqueueSdkEvent({
    type: 'kernel_trace',
    trace_id: ev.traceId,
    method: ev.method,
    url_host: ev.urlHost,
    url_path: ev.urlPath,
    ...(ev.statusCode !== undefined ? { status_code: ev.statusCode } : {}),
    latency_ms: ev.latencyMs,
    attempt: ev.attempt,
    ...(ev.errorKind !== undefined ? { error_kind: ev.errorKind } : {}),
    ...(errorDetail !== undefined ? { error_detail: errorDetail } : {}),
    started_at_ms: ev.startedAtMs,
  })

  if (process.env.LOOM_DIRECT_PROVIDER === '1') {
    return
  }
  try {
    void logEventTo(ev.threadSessionId, {
      ts: ev.startedAtMs + ev.latencyMs,
      type: 'trace_request',
      sessionId,
      traceId: ev.traceId,
      agentScope: 'system',
      method: ev.method,
      urlHost: ev.urlHost,
      urlPath: ev.urlPath,
      ...(ev.statusCode !== undefined ? { statusCode: ev.statusCode } : {}),
      latencyMs: ev.latencyMs,
      attempt: ev.attempt,
      ...(ev.errorKind !== undefined ? { errorKind: ev.errorKind } : {}),
      ...(errorDetail !== undefined ? { errorDetail } : {}),
    }).catch(() => {})

    if (ev.payloadCapture !== undefined) {
      // 报文全量采集（2026-06-10 裁决）：策略驱动、不限流（量由 rotate/quota 兜底）
      emitKernelTracePayload(ev)
    }
    if (ev.errorKind !== undefined && ev.errorPayload !== undefined) {
      // flood gate 也按同一个 id 分桶：两处各自解析会让限流按错误 session 计数
      if (kernelErrorFloodGate.allow(sessionId, ev.traceId)) {
        void logEventTo(ev.threadSessionId, buildNetworkDetail(sessionId, ev, {
          capturePolicy: 'on-error',
          payload: ev.errorPayload,
          maxBytes: ON_ERROR_MAX_BYTES,
          sanitizeBody: true,
        })).catch(() => {})
      }
    }
  } catch {
    // kernel_trace 落盘失败不影响 HTTP 主链路或 SDK stdout emit。
  }
}

/**
 * 只写 payloadCapture 对应的 network_detail jsonl：跳过 trace_request jsonl 与
 * enqueueSdkEvent（stdout kernel_trace）。fetch 成功路径的 body 后台读完后走这里
 * 补发报文（主 trace 已在响应头到达时同步 emit）。
 */
export function emitKernelTracePayload(ev: KernelTraceEvent): void {
  if (ev.payloadCapture === undefined) return
  if (process.env.LOOM_DIRECT_PROVIDER === '1') {
    return
  }
  try {
    // 优先用响应头到达时同步捕获的会话 id（review !350 #7）：成功路径 payloadOnly 补发是延迟
    // 的，此刻 currentThreadSessionId() 可能因 thread.stop 已清而取不到 → 回落 env 串到别的会话。
    // 仅 payloadOnly 延迟事件带 threadSessionId；同步路径（主 trace / on-error）不带，照常实时解析。
    //
    // ⚠️ 必须走 logEventTo：!350 #7 那轮只把 threadSessionId 写进**事件体**，而 logEvent 的落盘
    // 路径是从当时的 ALS/env 重新解析的，`ev.sessionId` 对它零影响 —— 于是「内容写着原会话、
    // 文件仍落 _orphan 或别的会话」，那次修复是半截的（codex R4 P2）。threadSessionId 为
    // undefined 时 logEventTo 语义与 logEvent 逐字相同。
    const sessionId = ev.threadSessionId ?? getTraceRequestSessionId()
    void logEventTo(ev.threadSessionId, buildNetworkDetail(sessionId, ev, {
      capturePolicy: ev.payloadCapture.policy,
      payload: ev.payloadCapture,
      maxBytes: ev.payloadCapture.maxBytes,
      sanitizeBody: false,
    })).catch(() => {})
  } catch {
    // 落盘失败不影响 HTTP 主链路。
  }
}

interface NetworkDetailSource {
  capturePolicy: string
  payload: {
    requestBody: string | null
    requestHeaders: Record<string, string>
    responseBody: string | null
    responseHeaders: Record<string, string>
  }
  maxBytes: number
  /** 错误路径 true（secretPatterns 擦除）；策略采集 false（与宿主 Debug Capture 语义对齐，仅截断+header 剔除） */
  sanitizeBody: boolean
}

function buildNetworkDetail(sessionId: string, ev: KernelTraceEvent, source: NetworkDetailSource): Record<string, unknown> {
  const request = buildRequestPart(ev, source)
  const response = buildResponsePart(ev, source)
  const truncated = Boolean(request._truncated || response?._truncated)
  return {
    ts: ev.startedAtMs + ev.latencyMs,
    type: 'network_detail',
    sessionId,
    traceId: ev.traceId,
    agentScope: 'system',
    capturePolicy: source.capturePolicy,
    redactionVersion: 1,
    truncated,
    request: stripInternal(request),
    ...(response ? { response: stripInternal(response) } : {}),
  }
}

function buildRequestPart(ev: KernelTraceEvent, source: NetworkDetailSource): Record<string, unknown> & { _truncated: boolean } {
  const payload = source.payload
  const part: Record<string, unknown> & { _truncated: boolean } = {
    _truncated: false,
    method: ev.method,
    urlHost: ev.urlHost,
    urlPath: redactUrlPath(ev.urlPath),
    headersRedacted: redactHeaders(payload.requestHeaders),
  }
  const contentType = findHeader(payload.requestHeaders, 'content-type')
  if (contentType) part.contentType = contentType
  // 结构感知预览只在 debug 策略下计算（summary 不写 bodyPreview，算了也是丢弃；
  // on-error 走 sanitizeErrorText 2KB 路径）——LLM 请求体预算留给最新 messages
  const preview =
    !source.sanitizeBody && source.capturePolicy === 'debug'
      ? buildStructuredRequestPreview(payload.requestBody, source.maxBytes)
      : null
  addBody(part, payload.requestBody, source, preview)
  return part
}

function buildResponsePart(ev: KernelTraceEvent, source: NetworkDetailSource): (Record<string, unknown> & { _truncated: boolean }) | null {
  if (ev.statusCode === undefined) return null
  const payload = source.payload
  const part: Record<string, unknown> & { _truncated: boolean } = {
    _truncated: false,
    statusCode: ev.statusCode,
    headersRedacted: redactHeaders(payload.responseHeaders),
  }
  const contentType = findHeader(payload.responseHeaders, 'content-type')
  if (contentType) part.contentType = contentType
  addBody(part, payload.responseBody, source)
  return part
}

/**
 * scrub 扫描窗口相对 maxBytes 的**额外**余量（字符）。
 *
 * 这不是安全边界（安全边界是下面的 neutralizeUnterminatedPrivateKey），只是让「结束标记
 * 落在窗口内」的常见私钥被 scrubSecrets 干净地整体换成 `***`，而不必让兜底 pass 把它抹到
 * 行尾。16KB 覆盖到 RSA-8192 私钥 PEM（约 6.4KB），在 16KB 上跑这几条 regex 是微秒级。
 */
const SECRET_SCAN_SPAN_CHARS = 16 * 1024

/**
 * 未闭合私钥 opener → 抹到行尾。
 *
 * secretPatterns 里**只有 PEM 一条需要匹配到结束标记**（`-----END … PRIVATE KEY-----`）
 * 才成立；bearer / authorization / api-key 无闭合标记，greedy 到字符类边界即自终止 ——
 * opener 必在窗口内被替换。而私钥内容长度无上限：无论扫描窗口取多大，总有一个足够长的
 * 私钥让 END 落在窗口外（reviewer 的 30KB PEM），此时 scrubSecrets 匹配不到整块、开头的
 * `-----BEGIN … PRIVATE KEY-----` 连同前半截密钥就漏进预览。故不能靠窗口大小堵。
 *
 * 本正则对**已是 maxBytes 量级的最终预览**（极小、无事故面）兜底：opener 若幸存，必然意味
 * 着 END 在预览之外、其后全是没验证过的密钥材料，整段抹掉。已闭合的私钥在上一步已被
 * scrubSecrets 换成 `***`（不含 BEGIN），不会误触本 pass。`***` 与 SSOT 脱敏 replacement 一致。
 */
const UNTERMINATED_PRIVATE_KEY_RE = /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*$/

/**
 * scrub → UTF-8 字节截断后的 bodyPreview 文本（"落盘 preview 必过 secretPatterns"
 * 红线的唯一出口）。扫描前先截前缀：预览源可能是多 MB（结构预览保留的最新单条消息 /
 * 超大 body 头部），全文 regex 是事故面。窗口只服务「干净替换」，跨任意长私钥的硬保证
 * 由 UNTERMINATED_PRIVATE_KEY_RE 兜底。字符数 ≥ 字节数，*2 那一项保证截后编码仍
 * ≥ maxBytes 字节、scrub 替换缩短也够用。
 *
 * 同时回报**本次是否真的切掉了尾巴**（`truncated`）：结构预览常常重塑后就落在预算内，
 * 此时预览是一份完整闭合的 JSON，标「已截断」会让排查者以为后面还有没显示的内容。
 */
function scrubbedPreviewText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const scanChars = Math.max(maxBytes * 2, maxBytes + SECRET_SCAN_SPAN_CHARS)
  const capped = text.length > scanChars ? text.slice(0, scanChars) : text
  const bytes = textEncoder.encode(scrubSecrets(capped))
  // 兜底在**字节截断之后**跑：opener 可能就压在 maxBytes 边界上，先截再抹才对得准。
  const preview = neutralizeUnterminatedPrivateKey(bytesToString(bytes.subarray(0, maxBytes)))
  return {
    text: preview,
    // capped 也算截断：入参被字符预截过就说明原文更长
    truncated: bytes.byteLength > maxBytes || capped.length < text.length,
  }
}

/** 见 UNTERMINATED_PRIVATE_KEY_RE：最终预览里幸存的未闭合私钥 opener 抹到行尾。 */
function neutralizeUnterminatedPrivateKey(preview: string): string {
  return preview.replace(UNTERMINATED_PRIVATE_KEY_RE, '***')
}

function addBody(
  part: Record<string, unknown> & { _truncated: boolean },
  body: string | null,
  source: NetworkDetailSource,
  /**
   * 结构感知预览（buildRequestPart 计算，仅 debug 策略）。⚠️ 非 null 只说明「内容有省略」，
   * **不**等于 truncated：重塑后往往完整落在预算内，此时预览是闭合 JSON、省略处自带
   * 「N 字符已省略」文字说明，再标 truncated 就是骗人（UI 会显示「已截断」）。truncated
   * 一律按「本次是否真切掉了尾巴」由 scrubbedPreviewText 判定。
   */
  preview?: string | null,
): void {
  if (body === null) return
  const writePreview = source.capturePolicy === 'debug' || source.capturePolicy === 'on-error'

  // 超大 body 守卫：size 取原文字节数（零扫描），跳过全文 scrub + sha
  if (!source.sanitizeBody) {
    const rawBytes = Buffer.byteLength(body, 'utf8')
    if (rawBytes > FULL_SCAN_MAX_BYTES) {
      part.bodySizeBytes = rawBytes
      // summary 与既有语义一致：无 preview 不标 truncated（只留元数据）
      if (!writePreview) return
      const scrubbed = scrubbedPreviewText(preview ?? body, source.maxBytes)
      part.bodyPreview = scrubbed.text
      // preview 为空时落的是原文头部，>4MB 必然切掉尾巴；有 preview 时按实际判定
      part._truncated = preview == null || scrubbed.truncated
      return
    }
  }

  // on-error 路径的 sanitizeErrorText 对入参全文跑 regex 后才截到 maxBytes（2KB）——
  // snapshot 不再预截断后入参可达 10-20MB 且发生在同步错误返回路径，先按
  // 4×maxBytes 字符截前缀（余量保跨边界 secret 命中与 truncated 判定）
  const scanSource =
    source.sanitizeBody && body.length > source.maxBytes * 4
      ? body.slice(0, source.maxBytes * 4)
      : body
  // 落盘 body 一律过 secretPatterns（登录/凭证类 body raw 落盘是红线）；
  // size / sha 按擦除后全文计算（fetch 请求体现已传全文，不再被上游 4096 预截断）
  const text = source.sanitizeBody ? sanitizeErrorText(scanSource, source.maxBytes) : scrubSecrets(body)
  const bytes = textEncoder.encode(text)
  if (bytes.byteLength === 0) return
  part.bodySizeBytes = bytes.byteLength
  part.bodySha256 = createHash('sha256').update(bytes).digest('hex')
  // 与宿主 networkDetailWriter 同语义：bodyPreview 只在 debug / on-error 下写，
  // summary 只留 size / hash / headers 元数据
  if (!writePreview) return
  if (preview != null) {
    const scrubbed = scrubbedPreviewText(preview, source.maxBytes)
    part.bodyPreview = scrubbed.text
    part._truncated = scrubbed.truncated
    return
  }
  part.bodyPreview = bytesToString(bytes.subarray(0, source.maxBytes))
  part._truncated = bytes.byteLength > source.maxBytes || body.length > source.maxBytes
}

/** 内部 `_truncated` 落成公开的 per-side `truncated`（与宿主 networkDetailWriter 同语义）：
 *  事件级 truncated 是两侧的或，单独展示一侧正文时用它会互相污染。 */
function stripInternal(part: Record<string, unknown> & { _truncated: boolean }): Record<string, unknown> {
  const { _truncated, ...rest } = part
  return { ...rest, truncated: _truncated }
}

function bytesToString(bytes: Uint8Array): string {
  try { return textDecoder.decode(bytes) } catch { return '' }
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (DEFAULT_BLOCKED_HEADERS.has(k.toLowerCase())) continue
    out[k] = v
  }
  return out
}

function findHeader(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted) return v
  }
  return undefined
}
