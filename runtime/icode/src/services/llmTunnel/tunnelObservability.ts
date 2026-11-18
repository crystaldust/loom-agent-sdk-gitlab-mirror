import { sanitizeErrorText } from '@loom/host-protocol'
import { currentThreadContext, resolveHostSessionId, runInThread } from '../../bootstrap/threadContext.js'
import { errorMessage } from '../../utils/errors.js'
import {
  classifyErrorKind,
  emitKernelTraceEvent,
  httpErrorKind,
  shouldCapturePayloadFor,
  type KernelTraceErrorKind,
  type KernelTraceEvent,
} from '../../utils/traceableHttp.js'
import { LlmTunnelRpcError, LlmTunnelUpstreamError } from './tunnelClient.js'

/**
 * 隧道每请求可观测性（spec docs/specs/2026-07-22-llm-tunnel-observability-design.md §3.1）。
 *
 * 问题：wrapFetchWithLlmTunnel 命中后直接合成 Response 返回、从不调用 inner，而 kernel trace
 * 挂在 inner（installKernelTrace 换过的 globalThis.fetch）上 —— 隧道生效时 trace_request /
 * network_detail / stdout kernel_trace 全部为零，回退 SSE 反而照旧全采。
 *
 * 解法：把一次隧道 RPC 翻译成 KernelTraceEvent，交给**已装载的** kernel trace hook。复用
 * emitKernelTrace 一处即白拿：trace_request jsonl、network_detail jsonl、stdout kernel_trace
 * （宿主据此补 trace_link 的 turnId 归因）、脱敏、错误 flood gate、threadSessionId 绑定。
 * hook 未装载时天然 no-op —— 与 fetch 路同一降级语义。
 */

/** 与 traceableHttp 的 SNAPSHOT_SLACK_BYTES 同口径：多 1KB 让截断标记能区分「恰好等长」与「超限」。 */
const SLACK_BYTES = 1024
/** 采集关闭时错误路径 errorPayload 的正文上限（对齐 traceableHttp 的 NO_CAPTURE_SNAPSHOT_CAP_BYTES）。 */
const NO_CAPTURE_CAP_BYTES = 4096

/** 刻意不伪装成 POST：传输确实是 WebSocket 帧，标成 POST 会让排查者误判走的是 HTTP。 */
export const TUNNEL_TRACE_METHOD = 'WSS'
/** RPC 方法名充当 urlPath。已验证 redactUrlPath 不改写该串（`_aicoda.tech` 含点但非末段）。 */
export const TUNNEL_TRACE_PATH = '/_aicoda.tech/llm/complete'

export interface TunnelTraceInput {
  traceId: string
  clientRequestId: string
  /** wss://…，只取 host 落盘（绝不落 bearer / 全串） */
  endpoint: string
  platformSessionId: string | null
  streaming: boolean
  cacheControlCarried: boolean
  /**
   * 出站帧的**兜底**正文：转换后的 OpenAI body（`anthropicToOpenAiRequest` 产物）。
   *
   * 正常路径落的是 `noteFrameParams` 送来的真身 params（含 sessionId / _meta），本字段只在
   * 帧尚未构造就失败时（连接失败、池排队期 abort、sticky 不可用）兜底，让报文行不至于空着。
   *
   * 取转换后而非 Anthropic 原体：原体里 `session_id` / `user_id` / `ade_id` / `thinking` 等
   * 顶层字段没有 OpenAI 承载、转换时就被 drop 了（另有 llm_tunnel_dialect_drift 逐条记录），
   * 落原体会让排查者以为它们上了 wire；size / sha256 也才对得上服务端真正收到的字节。
   *
   * 惰性求值：序列化大 body（常态 100KB+）只在真要落盘时做 —— 采集关闭的正常路径零开销，
   * 采集是旁路，不该在主链路上花这一刀。
   */
  requestBody: () => string
}

export interface TunnelTraceRecorder {
  /**
   * 记下 tunnelClient 实际发出的 `params`（sessionId + body + _meta）。落盘请求正文优先用它——
   * 会话身份只有 client 知道，报文里能直接看到「本请求用的是哪条服务端会话」，不必再去比对
   * 合成 header。未调用时按 `TunnelTraceInput.requestBody` 兜底。
   */
  noteFrameParams(params: Record<string, unknown>): void
  /** 首信号（首 chunk 到达 / 非流式完成）：同步 emit 主 trace。幂等。 */
  firstSignal(): void
  /** 累积响应正文预览（capped）。流式传 SSE 帧文本，非流式传合成 Message JSON。 */
  addResponse(text: string): void
  /** 正常收尾：补发 payloadOnly 的 network_detail。 */
  finish(meta?: { stopReason?: string }): void
  /**
   * 失败收尾：映射 statusCode/errorKind 后 emit 主 trace（若未 emit 过）+ 报文。
   *
   * fallbackResponseBody：**一个字节响应正文都没采到时**才补记的兜底正文（调用方实际会读到的
   * 那份，如上游错误的 Anthropic JSON）。做成兜底而非无条件追加，是因为流式路在首 chunk 前
   * 失败时，pump 的 onRejected 已经把等价的 SSE error 帧经 emit() → addResponse 采过一遍了，
   * 无条件追加会让同一个错误在报文里出现两遍（codex R4 P2 的描述只覆盖了非流式那一半）。
   */
  fail(err: unknown, fallbackResponseBody?: string): void
}

interface MappedError {
  statusCode?: number
  errorKind: KernelTraceErrorKind
  errorDetail: string
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v ?? {})
  } catch {
    return '[unserializable]'
  }
}

/** 判别顺序与 spec §4.1 表一致，前者命中即止；兜底复用 classifyErrorKind 保持与 SSE 路逐字同口径。 */
function mapError(err: unknown): MappedError {
  if (err instanceof LlmTunnelUpstreamError) {
    const body = typeof err.errorBody === 'string' ? err.errorBody : safeJson(err.errorBody)
    return {
      statusCode: err.status,
      errorKind: httpErrorKind(err.status) ?? 'unknown',
      errorDetail: sanitizeErrorText(body),
    }
  }
  if (err instanceof LlmTunnelRpcError) {
    return { errorKind: 'unknown', errorDetail: sanitizeErrorText(`rpc ${err.rpcCode}: ${err.message}`) }
  }
  return { errorKind: classifyErrorKind(err), errorDetail: sanitizeErrorText(errorMessage(err)) }
}

/** 按 UTF-8 字节截断，并回退到字符起始边界 —— 半个多字节序列会解码成 U+FFFD 污染预览。 */
function capUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return 'unknown'
  }
}

export function beginTunnelTrace(input: TunnelTraceInput): TunnelTraceRecorder {
  const startedAtMs = Date.now()
  const urlHost = endpointHost(input.endpoint)
  const captureCfg = shouldCapturePayloadFor(urlHost)
  const cap = (captureCfg?.maxBytes ?? NO_CAPTURE_CAP_BYTES) + SLACK_BYTES
  // 流式响应可能跨越 thread.stop：延迟补发的 network_detail 必须落回同一会话
  // （与 emitKernelTrace.ts 的 threadSessionId 同款修复）
  const threadSessionId = resolveHostSessionId()
  /**
   * 本次请求所属 thread 的执行上下文，在这里（调用方 ALS 内）捕获一次，emit 时回放。
   *
   * ⚠️ 不回放会错到两处，且**流式路必错**：`firstSignal()` 是在 socket 的 message 回调里跑的，
   * 而按 async_hooks 语义，该回调继承的是**拨号那一轮**的 ALS 上下文（socket 在 connectOnce
   * 里创建），不是本请求的。于是
   *   - `enqueueSdkEvent` 按 `currentThreadId()` + `currentTurnGeneration()` 入队 → 带的是拨号轮
   *     的代际，而 `drainSdkEventsForThread` 对代际不匹配的 kernel_trace **直接丢弃**
   *     （sdkEventQueue.ts:167-173）⇒ 单 tab 下拨号轮之后的每一轮流式请求，stdout kernel_trace
   *     全部丢失，宿主拿不到 trace_link 的 turnId 归因 —— 正是本 spec 要补的能力静默失效；
   *   - `getTraceRequestSessionId()` 解析到拨号者的会话 ⇒ 多 tab 下 trace_request jsonl 写进
   *     另一个 tab 的文件（codex R4 P1）。
   * 非流式路不受影响（await 续体保留调用方上下文），但统一回放更省心。
   */
  const threadCtx = currentThreadContext()

  /**
   * 出站请求体的惰性求值 + 单次缓存：正常收尾与失败收尾都可能要它（且 fail 路会先 emitMain 的
   * errorPayload 再 emitPayload），序列化两遍是纯浪费。求值抛错（循环引用等）按空串收场——
   * 采集绝不上控制流。
   */
  let requestBodyCache: string | null = null
  /** tunnelClient 实际发出的 params（noteFrameParams 送达）；未送达时按 input.requestBody 兜底 */
  let frameParams: Record<string, unknown> | null = null
  const requestBody = (): string => {
    if (requestBodyCache === null) {
      try {
        requestBodyCache = frameParams !== null ? JSON.stringify(frameParams) : input.requestBody()
      } catch {
        requestBodyCache = ''
      }
    }
    return requestBodyCache
  }

  const parts: string[] = []
  let bodyLen = 0
  let frames = 0
  let mainEmitted = false
  let settled = false
  let firstSignalMs = 0
  let statusCode: number | undefined
  /** 流式请求是否真的进入了流形态（首信号以 200 落过主 trace）——决定 content-type 怎么写。 */
  let streamStarted = false

  // 走 traceableHttp 的公共出口而非直取 hook：LOOM_DISABLE_TRACE_ID 紧急关闭闸在 emit 时刻
  // 生效（hook 本身是无条件装载的），直取 hook 会让隧道路在「已全链路停用」时照写不误。
  // 出口自带 hook 未装载 no-op + 抛错吞掉（采集绝不上控制流：hook 抛错穿到 onChunk 会成为
  // daemon 未捕获异常）。
  const safeEmit = (ev: KernelTraceEvent): void => {
    if (threadCtx === undefined) {
      emitKernelTraceEvent(ev) // legacy 单会话路径：本就没有 thread 上下文，照旧
      return
    }
    runInThread(threadCtx, () => emitKernelTraceEvent(ev))
  }

  /**
   * 合成 header 的会话 id 与请求正文必须同源。
   *
   * `input.platformSessionId` 来自 `LlmTunnelPool.platformSessionIdForTrace()`，池实现固定取
   * `clients[0]`（"探针 client 作为代表"）—— 而请求实际派给哪个 client 是 complete() 时才定的。
   * 正文改记真身 params 之后，同一条 network_detail 里就会出现两个不同的会话 id：header 是首
   * client 的、body 是实际执行 client 的，排查者无从判断哪个为真。优先取 noteFrameParams 送来的
   * 真身，池未命中首 client 时才回落代表值。
   */
  const traceSessionId = (): string => {
    const fromFrame = frameParams?.sessionId
    if (typeof fromFrame === 'string' && fromFrame) return fromFrame
    return input.platformSessionId ?? ''
  }

  const requestHeaders = (): Record<string, string> => ({
    'x-loom-tunnel-rpc-method': '_aicoda.tech/llm/complete',
    'x-loom-tunnel-session-id': traceSessionId(),
    'x-client-request-id': input.clientRequestId,
    'x-trace-id': input.traceId,
    'x-loom-tunnel-dialect': 'openai',
    'x-loom-tunnel-cache-control': input.cacheControlCarried ? 'carried' : 'stripped',
    'x-loom-tunnel-stream': String(input.streaming),
  })

  const responseHeaders = (stopReason?: string): Record<string, string> => ({
    // 按**实际交付形态**写，不按请求意图：流式请求在首信号前失败时，调用方拿到的是
    // upstreamErrorResponse 的 JSON（或异常），此时写 text/event-stream 会误导排查者
    // 以为流已开始。streamStarted = firstSignal 以 200 落过主 trace。
    'content-type': streamStarted ? 'text/event-stream; charset=utf-8' : 'application/json',
    'x-loom-tunnel-frames': String(frames),
    // trace_request.latencyMs 只到首信号，总时长是它拿不到的信息
    'x-loom-tunnel-total-ms': String(Date.now() - startedAtMs),
    ...(stopReason ? { 'x-loom-tunnel-stop-reason': stopReason } : {}),
  })

  /**
   * 响应正文累积（按 UTF-8 字节封顶）。addResponse 与 fail 的兜底补记共用。
   *
   * force：绕过「采集关闭」闸。errorPayload 的落盘**不受 payloadCapture 策略门控**（SSE 直连路
   * 同样如此：traceableHttp 关采集时仍按 NO_CAPTURE_SNAPSHOT_CAP_BYTES 采错误体），而
   * NO_CAPTURE_CAP_BYTES 这个常量存在的理由正是它 —— 不给 force 通道的话该常量恒为死代码，
   * 关采集时 4xx/5xx 的报文行响应体永远是空的（codex R7 P2）。
   */
  const appendResponse = (text: string, force = false): void => {
    if ((!captureCfg && !force) || bodyLen >= cap) return
    const room = cap - bodyLen
    // cap 的单位是**字节**（SLACK_BYTES / maxBytes 皆然），不能用 .length（UTF-16 码元）：
    // 全中文正文每字符 3 字节，按码元计数会让驻留量达设定值的 3 倍，而这个上限存在的理由
    // 恰恰是防撑爆内存（codex R1 P3；SSE 直连路的 readBodyCapped 与 loom-config 的
    // capStringByBytes 都是字节口径，此处按字符是回退而非既有约定）。
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes <= room) {
      parts.push(text)
      bodyLen += bytes
      return
    }
    parts.push(capUtf8(text, room))
    bodyLen = cap
  }

  const emitMain = (extra: Partial<KernelTraceEvent>): void => {
    if (mainEmitted) return
    mainEmitted = true
    firstSignalMs = Date.now() - startedAtMs
    safeEmit({
      traceId: input.traceId,
      method: TUNNEL_TRACE_METHOD,
      urlHost,
      urlPath: TUNNEL_TRACE_PATH,
      latencyMs: firstSignalMs,
      attempt: 1,
      startedAtMs,
      // 主 trace 也带绑定会话：SSE 直连路的主 trace 是在响应头到达的**同步栈**里 emit 的，
      // 天然不需要 pin；隧道路把它改成由 socket 回调 / 脱离 turn 的 pump 触发（消费方
      // body.cancel() 不 abort signal，pump 可能在 thread.stop 之后才收尾），于是 SSE 路
      // 不需要的 pin 在这里变成必需 —— 否则 threadSessionIds 映射已被 teardownThread 删掉，
      // 落盘退化成 _orphan（内部 sweep，同族第 1 条）。
      ...(threadSessionId !== undefined ? { threadSessionId } : {}),
      ...extra,
    })
  }

  const emitPayload = (stopReason?: string): void => {
    if (!captureCfg) return
    safeEmit({
      traceId: input.traceId,
      method: TUNNEL_TRACE_METHOD,
      urlHost,
      urlPath: TUNNEL_TRACE_PATH,
      ...(statusCode !== undefined ? { statusCode } : {}),
      latencyMs: firstSignalMs,
      attempt: 1,
      startedAtMs,
      payloadOnly: true,
      ...(threadSessionId !== undefined ? { threadSessionId } : {}),
      payloadCapture: {
        policy: captureCfg.policy,
        maxBytes: captureCfg.maxBytes,
        requestBody: requestBody(),
        requestHeaders: requestHeaders(),
        responseBody: parts.join(''),
        responseHeaders: responseHeaders(stopReason),
      },
    })
  }

  return {
    noteFrameParams(params: Record<string, unknown>): void {
      frameParams = params
    },
    firstSignal(): void {
      try {
        if (mainEmitted) return
        statusCode = 200
        streamStarted = input.streaming
        emitMain({ statusCode: 200 })
      } catch {
        /* 绝不上控制流 */
      }
    },
    addResponse(text: string): void {
      try {
        frames++
        appendResponse(text)
      } catch {
        /* 绝不上控制流 */
      }
    },
    finish(meta?: { stopReason?: string }): void {
      try {
        if (settled) return
        settled = true
        emitPayload(meta?.stopReason)
      } catch {
        /* 绝不上控制流 */
      }
    },
    fail(err: unknown, fallbackResponseBody?: string): void {
      try {
        if (settled) return
        settled = true
        // 一个字节都没采到时才补：首 chunk 后失败时 pump 已把真正交付的 SSE 帧采过，别记两遍。
        // force=true：errorPayload 不受采集策略门控（见 appendResponse 注释）。
        if (parts.length === 0 && fallbackResponseBody) appendResponse(fallbackResponseBody, true)
        const mapped = mapError(err)
        if (!mainEmitted) {
          statusCode = mapped.statusCode
          emitMain({
            ...(mapped.statusCode !== undefined ? { statusCode: mapped.statusCode } : {}),
            errorKind: mapped.errorKind,
            errorDetail: mapped.errorDetail,
            errorPayload: {
              requestBody: requestBody(),
              requestHeaders: requestHeaders(),
              responseBody: parts.length > 0 ? parts.join('') : null,
              responseHeaders: responseHeaders(mapped.errorDetail),
            },
          })
        }
        emitPayload(mapped.errorDetail)
      } catch {
        /* 绝不上控制流 */
      }
    },
  }
}
