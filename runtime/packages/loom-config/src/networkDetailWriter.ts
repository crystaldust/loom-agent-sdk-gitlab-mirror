import { createHash } from "crypto"
import { redactUrlPath, type Data } from "@loom/host-protocol"

type NetworkDetailEvent = Extract<Data.LogEvent, { type: "network_detail" }>
type CapturePolicy = "off" | "summary" | "debug"
type EffectiveCapturePolicy = "metadata" | "summary" | "debug" | "on-error"
type AgentScope = "main" | "subagent" | "system" | "orphan"

/**
 * 把 fetch 起止时 snapshot 的请求/响应数据翻成 network_detail 事件。
 *
 * 关键不变式：
 * - capturePolicy=off 不构造事件，调用方零开销
 * - host 不在 allowedPayloadHosts 白名单 -> 降级到 metadata（仅留 size/hash 元数据）
 * - debug/on-error 模式 body 超过 maxBytes 截断 + 标 truncated=true；bodySizeBytes/bodySha256
 *   按 scrubBody 擦除后的全文计算（不是截断后的 preview，但也不是擦除前的原始报文）
 * - on-error 绕过 off/白名单，bodyPreview 上限固定 2KB
 * - 默认 header 黑名单从 headersRedacted 删除，保留其他 header
 */

export interface NetworkDetailOptions {
  capturePolicy: CapturePolicy
  maxBytes: number
  allowedHosts: string[]
  blockedHeaderNames: string[]
  redactionVersion: number
  /** D3：错误触发采集，绕过 off/白名单，effectivePolicy=on-error。 */
  errorTriggered?: boolean
  /**
   * 落盘 body 前的凭证擦除（secretPatterns）。extension / loom-cli 必须注入
   * host-protocol 的 scrubSecrets —— 报文默认全量采集后登录请求 body 含密码，
   * raw 落盘是红线（loom-config 不依赖 host-protocol，规则无法内置）。
   */
  scrubBody?: (body: string) => string
}

export interface RequestSnapshot {
  method: string
  urlHost: string
  urlPath: string
  headers: Record<string, string>
  body?: string | ArrayBuffer | null
  contentType?: string
}

export interface ResponseSnapshot {
  statusCode: number
  headers: Record<string, string>
  body?: string | ArrayBuffer | null
  contentType?: string
}

export interface AttributionInput {
  sessionId: string
  turnId?: string
  agentScope: AgentScope
  parentToolUseId?: string
  traceId: string
  ts: number
}

// 报文落盘的 header 黑名单 SSOT（不再是可配置项，loom.log.blockedHeaderNames 配置已删除）。
// 是安全敏感的跨宿主并行字面量：与内核 emitKernelTrace / IntelliJ Kotlin / VS C# 同构保持一致，
// 由 intellij-contract / visual-studio-contract 的 debugCaptureSettings 测试 enforce parity。
export const DEFAULT_BLOCKED_HEADERS = [
  "authorization", "cookie", "set-cookie", "x-api-key", "x-loom-token",
  // 协议噪声头（非敏感，纯减噪）
  "anthropic-beta", "anthropic-dangerous-direct-browser-access", "anthropic-version",
]
const ON_ERROR_MAX_BYTES = 2048

export function buildNetworkDetail(
  attribution: AttributionInput,
  req: RequestSnapshot,
  res: ResponseSnapshot | null,
  opts: NetworkDetailOptions,
): NetworkDetailEvent | null {
  if (opts.errorTriggered) {
    return buildWithPolicy("on-error", attribution, req, res, {
      ...opts,
      maxBytes: Math.min(opts.maxBytes, ON_ERROR_MAX_BYTES),
    })
  }
  if (opts.capturePolicy === "off") return null
  // 空白名单 = 不限制（报文默认全量采集裁决 2026-06-10）；非空 = 仅白名单内 host
  const inWhitelist = opts.allowedHosts.length === 0 || opts.allowedHosts.includes(req.urlHost)
  const effectivePolicy: EffectiveCapturePolicy =
    inWhitelist ? (opts.capturePolicy === "summary" ? "summary" : "debug") : "metadata"

  return buildWithPolicy(effectivePolicy, attribution, req, res, opts)
}

function buildWithPolicy(
  effectivePolicy: EffectiveCapturePolicy,
  attribution: AttributionInput,
  req: RequestSnapshot,
  res: ResponseSnapshot | null,
  opts: NetworkDetailOptions,
): NetworkDetailEvent {
  const requestPart = buildRequestField(req, effectivePolicy, opts)
  const responsePart = res ? buildResponseField(res, effectivePolicy, opts) : undefined

  const truncated = (requestPart._truncated || responsePart?._truncated) ?? false
  const event: NetworkDetailEvent = {
    ts: attribution.ts,
    type: "network_detail",
    sessionId: attribution.sessionId,
    ...(attribution.turnId ? { turnId: attribution.turnId } : {}),
    agentScope: attribution.agentScope,
    ...(attribution.parentToolUseId ? { parentToolUseId: attribution.parentToolUseId } : {}),
    traceId: attribution.traceId,
    capturePolicy: effectivePolicy,
    redactionVersion: opts.redactionVersion,
    truncated,
    request: stripInternal(requestPart) as NetworkDetailEvent["request"],
    ...(responsePart ? { response: stripInternal(responsePart) as NetworkDetailEvent["response"] } : {}),
  }
  return event
}

interface PartWithInternal {
  _truncated: boolean
  [k: string]: unknown
}

function buildRequestField(
  req: RequestSnapshot,
  policy: EffectiveCapturePolicy,
  opts: NetworkDetailOptions,
): PartWithInternal {
  const part: PartWithInternal = {
    _truncated: false,
    method: req.method,
    urlHost: req.urlHost,
    urlPath: redactUrlPath(req.urlPath),
    ...(req.contentType ? { contentType: req.contentType } : {}),
  }
  const scrubbedReqBody = typeof req.body === "string" && opts.scrubBody ? opts.scrubBody(req.body) : req.body
  const body = normalizeBody(scrubbedReqBody)
  if (body !== null) {
    const sizeBytes = body.byteLength
    if (sizeBytes > 0) {
      part.bodySizeBytes = sizeBytes
      part.bodySha256 = sha256Hex(body)
    }
    if ((policy === "debug" || policy === "on-error") && sizeBytes > 0) {
      const previewSlice = body.subarray(0, opts.maxBytes)
      part.bodyPreview = bytesToString(previewSlice)
      part._truncated = sizeBytes > opts.maxBytes
    }
  }
  if (policy !== "metadata") {
    part.headersRedacted = redactHeaders(req.headers, opts.blockedHeaderNames)
  }
  return part
}

function buildResponseField(
  res: ResponseSnapshot,
  policy: EffectiveCapturePolicy,
  opts: NetworkDetailOptions,
): PartWithInternal {
  const part: PartWithInternal = {
    _truncated: false,
    statusCode: res.statusCode,
    ...(res.contentType ? { contentType: res.contentType } : {}),
  }
  const scrubbedResBody = typeof res.body === "string" && opts.scrubBody ? opts.scrubBody(res.body) : res.body
  const body = normalizeBody(scrubbedResBody)
  if (body !== null) {
    const sizeBytes = body.byteLength
    if (sizeBytes > 0) {
      part.bodySizeBytes = sizeBytes
      part.bodySha256 = sha256Hex(body)
    }
    if ((policy === "debug" || policy === "on-error") && sizeBytes > 0) {
      const previewSlice = body.subarray(0, opts.maxBytes)
      part.bodyPreview = bytesToString(previewSlice)
      part._truncated = sizeBytes > opts.maxBytes
    }
  }
  if (policy !== "metadata") {
    part.headersRedacted = redactHeaders(res.headers, opts.blockedHeaderNames)
  }
  return part
}

/** 内部 `_truncated` 落成公开的 per-side `truncated`：事件级 truncated 是两侧的或，
 *  单独展示请求体 / 响应体时用它会互相污染（响应体超限把请求体也标成已截断）。 */
function stripInternal(part: PartWithInternal): Record<string, unknown> {
  const { _truncated, ...rest } = part
  return { ...rest, truncated: _truncated }
}

function normalizeBody(body: string | ArrayBuffer | null | undefined): Uint8Array | null {
  if (body == null) return null
  if (typeof body === "string") return new TextEncoder().encode(body)
  return new Uint8Array(body)
}

function bytesToString(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: false }).decode(bytes) } catch { return "" }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function redactHeaders(headers: Record<string, string>, blocked: string[]): Record<string, string> {
  const blockedSet = new Set(
    (blocked.length > 0 ? blocked : DEFAULT_BLOCKED_HEADERS).map((s) => s.toLowerCase()),
  )
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (blockedSet.has(k.toLowerCase())) continue
    out[k] = v
  }
  return out
}
