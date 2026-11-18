import { randomUUID } from "crypto"

// X-Trace-Id：仅用于前后端日志关联、链路追踪、排障。
// 不参与鉴权、不参与幂等、不参与业务判断。
// spec 见 docs/architecture/x-trace-id-spec.md。
const TRACE_ID_HEADER = "X-Trace-Id"

/**
 * 紧急关闭开关：spec 不变式 #7。环境变量 LOOM_DISABLE_TRACE_ID=1/true/yes/on 全链路停用。
 * 模块级常量：开关是部署前决策，运行时不切换；缓存避免每次出站都 process.env 查表。
 */
const DISABLED = (() => {
  const v = process.env.LOOM_DISABLE_TRACE_ID?.trim().toLowerCase()
  return v === "1" || v === "true" || v === "yes" || v === "on"
})()

export type FetchFn = typeof globalThis.fetch
type FetchInit = NonNullable<Parameters<FetchFn>[1]>
type RequestBodyInit = FetchInit["body"]

export interface TraceableFetchOptions {
  /** 默认 true。关闭后 wrapper 直接透传 base，不做任何 header 操作 */
  appendTraceId?: boolean
}

// ---- traceableFetch hooks（用于日志采集，不反向依赖上层） ----

export type TraceErrorKind = "timeout" | "network" | "http-4xx" | "http-5xx" | "abort" | "unknown"

export interface TraceableFetchHooks {
  onRequest?: (ev: { traceId: string; method: string; url: string; startedAtMs: number }) => void
  /** statusCode 总是有；4xx/5xx 时 errorKind 与 errorDetail 同步写入，消费方一次处理即可（不再额外触发 onRequestError） */
  onResponse?: (ev: { traceId: string; statusCode: number; endedAtMs: number; attempt: number; errorKind?: TraceErrorKind; errorDetail?: string }) => void
  /** 仅 fetch 抛异常时触发（timeout / network / abort / unknown）；HTTP 错误走 onResponse */
  onRequestError?: (ev: { traceId: string; errorKind: TraceErrorKind; endedAtMs: number; attempt: number; errorDetail?: string }) => void
  /**
   * P3 Task 3.4：Debug Capture payload 钩子（默认不设）。
   * 注入后 wrapper 会 clone response 读 body，吐给 hook 让宿主构造 network_detail 事件。
   * 不设时整个 capture 路径零开销（不 clone 不读 body）。
   * shouldCapture(host) 由宿主提前判断（如检查 capturePolicy / allowedHosts），返回 false
   * 时 wrapper 跳过整个 body 读取流程。
   */
  shouldCapturePayload?: (urlHost: string) => boolean
  onPayloadCaptured?: (ev: {
    traceId: string
    request: { method: string; url: string; headers: Record<string, string>; body: string | null; contentType?: string }
    response: { statusCode: number; headers: Record<string, string>; body: string | null; contentType?: string } | null
  }) => void
  /**
   * 错误现场采集（D3 on-error）：errorKind 非空时无条件触发，不受 shouldCapturePayload 控制。
   * request.body snapshot 支持 string / ArrayBuffer(View) / URLSearchParams；
   * ReadableStream 等不可复读 body 记 bodyMissingReason=stream，FormData / Blob 等
   * 暂不支持的类型记 unsupported-type。
   */
  onErrorPayloadCaptured?: (ev: {
    traceId: string
    errorKind: TraceErrorKind
    request: {
      method: string
      url: string
      headers: Record<string, string>
      body: string | null
      bodyMissingReason?: "stream" | "too-large" | "unsupported-type"
      contentType?: string
    }
    response: { statusCode: number; headers: Record<string, string>; body: string | null; contentType?: string } | null
  }) => void
  /**
   * 请求 body snapshot 上限来源（宿主配置 loom.log.payloadMaxBytes）。
   * snapshot 截到 maxBytes + 1KB 余量 —— 余量保证 networkDetailWriter 端
   * `sizeBytes > maxBytes` 的 truncated 判定在 snapshot 被截断后仍为 true
   * （snapshot 恰好等于 maxBytes 会让 truncated 误报 false、调大配置也不生效）。
   * 未注入时按默认 8192 计算。
   */
  getPayloadMaxBytes?: () => number
}

let installedHooks: TraceableFetchHooks | null = null
export function setTraceableFetchHooks(hooks: TraceableFetchHooks | null): void {
  installedHooks = hooks
}

function safeHook<T>(fn: ((ev: T) => void) | undefined, ev: T): void {
  if (!fn) return
  try { fn(ev) } catch { /* never propagate */ }
}

function inferErrorKind(e: any): "timeout" | "network" | "abort" | "unknown" {
  const msg = (e?.message ?? "").toLowerCase()
  if (e?.name === "AbortError") return "abort"
  if (msg.includes("timeout")) return "timeout"
  if (msg.includes("network") || msg.includes("fetch failed")) return "network"
  return "unknown"
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((v, k) => { out[k] = v })
  return out
}

/** 未注入 getPayloadMaxBytes 时的请求 body snapshot 基准（与宿主 loom.log.payloadMaxBytes 默认一致） */
const DEFAULT_PAYLOAD_MAX_BYTES = 8192
/** snapshot 上限余量：保证 writer 端 sizeBytes > maxBytes 的 truncated 判定在截断后仍成立 */
const SNAPSHOT_CAP_MARGIN = 1024

function resolveSnapshotCap(): number {
  let maxBytes = DEFAULT_PAYLOAD_MAX_BYTES
  try {
    const v = installedHooks?.getPayloadMaxBytes?.()
    if (typeof v === "number" && Number.isFinite(v) && v > 0) maxBytes = v
  } catch { /* never propagate */ }
  return maxBytes + SNAPSHOT_CAP_MARGIN
}

/**
 * 按**字节**截断字符串，切点回退到完整 UTF-8 字符边界。
 *
 * 未超限时原样返回（不做无谓的 encode→decode 往返）。超限时不能直接 subarray(0, cap)：
 * 切开多字节字符后 fatal=false 会把残字节替换成 U+FFFD，而替换符本身占 3 字节 —— 结果可能
 * **反超** cap（实测中文体切在汉字中间：2022 字节 + 1 个 U+FFFD = 2025 > cap 2024）。
 * 这里回退到字符起始字节（UTF-8 续字节形如 10xxxxxx），保证产出既无替换符、又严格 ≤ cap。
 * （ArrayBuffer 分支仍用替换符降级：那是任意二进制，本就不保证是合法文本。）
 */
function capStringByBytes(text: string, cap: number): {
  body: string
  bodyMissingReason?: "too-large"
} {
  // 常数时间短路：UTF-8 字节数恒 ≤ 3×码元数，故串够短时**必然**不超 cap，无需 encode。
  // 本函数的调用方都是控制面小 JSON（auth / ADE / doctor），LLM 大上下文走内核独立实现
  // resources/icode/src/utils/traceableHttp.ts 不经这里。
  if (text.length * 3 <= cap) return { body: text }
  // 超短路阈值时**有界编码**：只往 cap+4 的缓冲里 encodeInto 前缀，绝不分配整串等长的 buffer
  // （codex 第 5/8/13 轮反复点这个「先 encode 整串」形状 —— 用有界前缀彻底消除，payloadMaxBytes
  // 真正约束住采集侧内存）。+4 是给最后一个多字节字符的续字节留余量。
  const buf = new Uint8Array(cap + 4)
  const { read, written } = new TextEncoder().encodeInto(text, buf)
  if (read === text.length && written <= cap) return { body: text } // 整串编码完且不超 cap
  // 超 cap：回退到 ≤ cap 的字符起始边界（续字节形如 10xxxxxx），产出既无替换符又严格 ≤ cap
  let end = Math.min(cap, written)
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) end--
  return {
    body: new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, end)),
    bodyMissingReason: "too-large",
  }
}

function snapshotRequestBody(body: RequestBodyInit | null | undefined, cap: number): {
  body: string | null
  bodyMissingReason?: "stream" | "too-large" | "unsupported-type"
} {
  if (body == null) return { body: null }
  try {
    // ⚠️ cap 的单位是**字节**（resolveSnapshotCap = payloadMaxBytes + margin），所以这里必须按字节量，
    // 不能用 .length（UTF-16 码元）—— 全中文 JSON 体每字符 3 字节，按字符截会让内存 snapshot 达到
    // 设定值的 3 倍，而 payloadMaxBytes 加 max 上限的理由恰恰是防撑爆内存（2026-07-20 审计）。
    // 下面 ArrayBuffer 分支一直是按 byteLength 的，此处对齐它。
    if (typeof body === "string") return capStringByBytes(body, cap)
    if (body instanceof URLSearchParams) return capStringByBytes(body.toString(), cap)
    // Buffer / Uint8Array 等 TypedArray 不是 instanceof ArrayBuffer，走 ArrayBuffer.isView
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const view = body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      const capped = view.byteLength > cap ? view.subarray(0, cap) : view
      return {
        // 截断点可能切开多字节字符：fatal=false 让尾部残字节降级为替换符
        body: new TextDecoder("utf-8", { fatal: false }).decode(capped),
        ...(view.byteLength > cap ? { bodyMissingReason: "too-large" as const } : {}),
      }
    }
  } catch { /* never propagate */ }
  // ReadableStream 是真"不可复读"；FormData / Blob 等可读但当前未实现 snapshot，
  // 给准确的 unsupported-type 而不是谎报 stream
  const isStream = typeof ReadableStream !== "undefined" && body instanceof ReadableStream
  return { body: null, bodyMissingReason: isStream ? "stream" : "unsupported-type" }
}

function truncateBody(body: string | null): string | null {
  if (body == null) return null
  return body.length > 4096 ? body.slice(0, 4096) : body
}

/** 错误路径 body 读取上限：错误采集是无条件路径，不能为 512B 预览整页读超大响应进内存 */
const ERROR_BODY_READ_MAX_BYTES = 65536
/**
 * 错误路径 body 读取超时：错误体读取在返回 Response 前 inline await，
 * 慢速 / 永不关闭的 chunked 错误流（<64KB 且无 content-length）会把调用方的
 * 错误处理无限挂死。超时后返回已累积的 partial 文本。
 */
const ERROR_BODY_READ_TIMEOUT_MS = 3000

/**
 * 带上限的响应 body 读取（仅错误路径用；Debug Capture 显式开启时仍走全量读，
 * 保持 bodySha256/bodySizeBytes 对原文计算的既有语义）。
 * - content-length 声明超限 → 不读 body，返回占位说明
 * - 无 content-length → 流式读取至多 maxBytes 后 cancel
 * - 读取超过 timeoutMs → 取消 reader，返回已累积的 partial 文本
 * - 环境不支持流（body 为 null）→ 回退 clone().text()
 * 导出仅为单测；业务方不直接调用。
 */
export async function readBodyCapped(
  res: Response,
  maxBytes: number = ERROR_BODY_READ_MAX_BYTES,
  timeoutMs: number = ERROR_BODY_READ_TIMEOUT_MS,
): Promise<string> {
  const lenHeader = res.headers.get("content-length")
  if (lenHeader) {
    const len = parseInt(lenHeader, 10)
    if (Number.isFinite(len) && len > maxBytes) return `（错误响应体 ${len} 字节，超限跳过采集）`
  }
  const clone = res.clone()
  const reader = clone.body?.getReader()
  if (!reader) return await clone.text()
  const chunks: Uint8Array[] = []
  let total = 0
  // 超时护栏只 race 在本函数自己的 clone reader 上；cancel 该 reader 不影响调用方
  // 后续对原 response 的 clone（Debug Capture 用独立 clone）或消费方读 body
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs)
  })
  try {
    while (total < maxBytes) {
      const result = await Promise.race([reader.read(), timedOut])
      if (result === "timeout") break
      const { done, value } = result
      if (done) break
      if (value) {
        chunks.push(value)
        total += value.byteLength
      }
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    void reader.cancel().catch(() => {})
  }
  const size = Math.min(total, maxBytes)
  const merged = new Uint8Array(size)
  let off = 0
  for (const c of chunks) {
    if (off >= size) break
    const slice = c.subarray(0, Math.min(c.byteLength, size - off))
    merged.set(slice, off)
    off += slice.byteLength
  }
  // 截断点可能切开多字节字符：fatal=false 让尾部残字节降级为替换符，不抛
  return new TextDecoder("utf-8", { fatal: false }).decode(merged)
}

// -------------------------------------------------------------

/**
 * 值算法（spec v4.2，2026-07-10）：UUID v4 去横线（32 位小写 hex），与 ACP 子会话
 * _meta.traceId（icode buildTraceId）统一为同一企业 trace 格式。
 * 历史算法 md5(时间戳|随机|baseURL|url) 已废弃：值与请求内容彻底无关，PII 约束天然满足；
 * "单次请求唯一"由 UUID 随机性保证。
 */
export function computeTraceId(): string {
  return randomUUID().replace(/-/g, "")
}

type FetchInput = Parameters<FetchFn>[0]

function extractUrl(input: FetchInput): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  return input.url
}

/**
 * 出站 fetch 包装，统一注入 X-Trace-Id。
 * - native fetch 语义：fetch(Request, init) 时 init.headers 整体替换 Request.headers
 * - 该 wrapper 遵循同语义：init.headers 存在则用它作 base，不存在才保留 Request.headers
 * - 业务层已设非空值则保留不覆盖（Headers 实例大小写不敏感，自动兼容 x-trace-id 小写）
 * - appendTraceId=false 或 LOOM_DISABLE_TRACE_ID 启用时完全透传 base：不动 header、不调 hooks，
 *   保证"紧急关闭" / "调用方主动关闭"的 spec 字面（不变式 #7）—— hooks 副作用（如 SessionLogger
 *   写 trace_request 落 host/path/latency）一并停止
 */
export function createTraceableFetch(
  base: FetchFn = globalThis.fetch,
  options: TraceableFetchOptions = {},
): FetchFn {
  const { appendTraceId = true } = options
  return async (input, init) => {
    if (!appendTraceId || DISABLED) {
      return base(input, init)
    }

    // 与 native fetch 对齐：
    // - init.headers 存在时整体替换 Request.headers（即便是空 Headers 也是显式"清空"意图）
    // - init.headers 不存在时保留 Request.headers（避免丢失 Authorization 等业务 header）
    const initHeaders = init?.headers
    const headers =
      initHeaders !== undefined
        ? new Headers(initHeaders)
        : input instanceof Request
          ? new Headers(input.headers)
          : new Headers()

    // 空字符串视为未设置（spec section 2 边界 case）
    const existing = headers.get(TRACE_ID_HEADER)
    if (!existing) {
      headers.set(TRACE_ID_HEADER, computeTraceId())
    }
    const traceId = headers.get(TRACE_ID_HEADER)!

    const url = extractUrl(input)
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    // FIX-12: attempt 由 caller 通过 X-Loom-Attempt header 注入，未设则默认 1
    const attemptHeader = headers.get("X-Loom-Attempt")
    const attempt = attemptHeader ? parseInt(attemptHeader, 10) || 1 : 1
    const startedAtMs = Date.now()
    safeHook(installedHooks?.onRequest, { traceId, method, url, startedAtMs })

    // P3 Task 3.4：判断是否需要 capture payload —— 钩子未注册 / shouldCapture 返回
    // false 直接走零开销路径
    const urlHostForCapture = (() => { try { return new URL(url).host } catch { return "" } })()
    const capture = !!installedHooks?.onPayloadCaptured &&
      (installedHooks?.shouldCapturePayload?.(urlHostForCapture) ?? true)
    const errorCapture = !!installedHooks?.onErrorPayloadCaptured

    const requestBodySnapshot = capture || errorCapture
      ? snapshotRequestBody(init?.body, resolveSnapshotCap())
      : { body: null as string | null }

    try {
      const res = await base(input, { ...init, headers })
      const endedAtMs = Date.now()
      // HTTP 错误单走 onResponse 并携带 errorKind；分开触发 onRequestError 会让消费方两次拿到同一 traceId、
      // 先 delete pending 后 response hook 找不到，最终丢 statusCode。
      const errorKind: TraceErrorKind | undefined =
        res.status >= 500 ? "http-5xx" : res.status >= 400 ? "http-4xx" : undefined
      // 错误路径同步读（64KB 上限，错误响应小且极少流式）；非错误的报文采集走
      // 后台读取 —— LLM 流式响应 clone().text() 要等整条流结束，同步等待会把响应
      // 交付推迟到生成完毕（报文默认全量采集后这是主路径，不能阻塞）
      let responseText: string | undefined
      if (errorKind) {
        try {
          responseText = await readBodyCapped(res)
        } catch {
          responseText = ""
        }
      }
      let errorDetail: string | undefined
      if (errorKind) {
        errorDetail = responseText ? responseText.slice(0, 512) : undefined
      }
      safeHook(installedHooks?.onResponse, {
        traceId, statusCode: res.status, endedAtMs, attempt,
        ...(errorKind ? { errorKind } : {}),
        ...(errorDetail ? { errorDetail } : {}),
      })

      const reqHeaders = headersToRecord(headers)
      const resHeaders = headersToRecord(res.headers)
      if (errorKind && installedHooks?.onErrorPayloadCaptured) {
        safeHook(installedHooks.onErrorPayloadCaptured, {
          traceId,
          errorKind,
          request: {
            method,
            url,
            headers: reqHeaders,
            body: requestBodySnapshot.body,
            ...(requestBodySnapshot.bodyMissingReason ? { bodyMissingReason: requestBodySnapshot.bodyMissingReason } : {}),
            ...(reqHeaders["content-type"] ? { contentType: reqHeaders["content-type"] } : {}),
          },
          response: {
            statusCode: res.status,
            headers: resHeaders,
            body: truncateBody(responseText ?? null),
            ...(resHeaders["content-type"] ? { contentType: resHeaders["content-type"] } : {}),
          },
        })
      }

      if (capture && installedHooks?.onPayloadCaptured) {
        // clone 必须在返回前同步发生（消费方开始读 body 后 clone 会抛）；
        // body 后台读取，不阻塞响应交付。错误路径也用独立 clone 全量读取，
        // 避免 errorDetail 的 capped 读取污染 Debug Capture 的 size/hash 语义。
        try {
          const resClone = res.clone()
          const statusCode = res.status
          void (async () => {
            const text = await resClone.text().catch(() => "")
            safeHook(installedHooks?.onPayloadCaptured, {
              traceId,
              request: {
                method, url, headers: reqHeaders, body: requestBodySnapshot.body,
                ...(reqHeaders["content-type"] ? { contentType: reqHeaders["content-type"] } : {}),
              },
              response: {
                statusCode, headers: resHeaders, body: text,
                ...(resHeaders["content-type"] ? { contentType: resHeaders["content-type"] } : {}),
              },
            })
          })()
        } catch { /* never propagate */ }
      }

      return res
    } catch (e: any) {
      const errorKind = inferErrorKind(e)
      safeHook(installedHooks?.onRequestError, {
        traceId,
        errorKind,
        endedAtMs: Date.now(),
        attempt,
        ...(e?.message ? { errorDetail: String(e.message).slice(0, 512) } : {}),
      })
      if (installedHooks?.onErrorPayloadCaptured) {
        const reqHeaders = headersToRecord(headers)
        safeHook(installedHooks.onErrorPayloadCaptured, {
          traceId,
          errorKind,
          request: {
            method,
            url,
            headers: reqHeaders,
            body: requestBodySnapshot.body,
            ...(requestBodySnapshot.bodyMissingReason ? { bodyMissingReason: requestBodySnapshot.bodyMissingReason } : {}),
            ...(reqHeaders["content-type"] ? { contentType: reqHeaders["content-type"] } : {}),
          },
          response: null,
        })
      }
      throw e
    }
  }
}
