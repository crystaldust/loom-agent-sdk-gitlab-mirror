import { randomUUID } from 'crypto'
// 循环 import 说明：client.ts（Task 7 接线后）→ tunnelFetch.ts → client.ts。此处只取常量且
// 仅在 fetch 调用期访问（非模块初始化期），ESM/Bun 下安全；勿在模块顶层解引用它。
import { errorMessage } from '../../utils/errors.js'
import { resolveHostSessionId, currentThreadId } from '../../bootstrap/threadContext.js'
import { emitUserNotice } from '../../utils/userNotice.js'
import { tunnelUnavailableNotice } from '../api/errorNotice.js'
import { computeTraceId } from '../../utils/traceableHttp.js'
import { CLIENT_REQUEST_ID_HEADER } from '../api/client.js'
// 传输层活动 registry（零依赖叶子模块，无循环 import 风险）：流式路每入站帧记时间戳，
// 供 claude.ts 流空闲看门狗到期时查询（spec docs/specs/2026-07-29-stream-keepalive-transport-activity-design.md §4.2）
import { clearStreamTransportActivity, noteStreamTransportActivity } from '../api/streamTransportActivity.js'
import { clearBlacklistVerdictsForRequest, interceptBlacklistVerdict } from './blacklistVerdict.js'
import { anthropicToOpenAiRequest } from './outbound.js'
import { completionFromResult, OpenAiChunkAccumulator } from './chunkAccumulator.js'
import { isServerKeepaliveFrame } from './keepalive.js'
import { openAiCompletionToAnthropicMessage, openAiErrorBodyToAnthropic } from './inbound.js'
import { OpenAiToAnthropicStream } from './stream.js'
import { LlmTunnelRpcError, LlmTunnelUnavailable, LlmTunnelUpstreamError, noteMalformedReasoning, type LlmCompleteOpts, type LlmTunnelProvider } from './tunnelClient.js'
import {
  isFallbackGateExempt,
  isLlmTunnelFallbackDisabled,
  isLlmTunnelRequired,
  readLlmTunnelEnv,
  requireAutoModelRouting,
  truncationGateOptions,
} from './tunnelEnv.js'
import { EMPTY_STREAM_ERROR_TYPE, isEmptyStreamError } from './emptyStream.js'
import { CONTENT_FILTER_ERROR_TYPE, ContentFilterError, isContentFilterFinishReason } from './contentFilter.js'
import { isGatewayRpcError, TUNNEL_GATEWAY_ERROR_TYPE } from './gatewayError.js'
import {
  buildLlmTunnelInternalErrorDetail,
  isLlmTunnelInternalRpcError,
} from './internalError.js'
import { buildLlmTunnelUnavailableDetail } from './unavailableError.js'
import { isTruncatedStreamError, TRUNCATED_STREAM_ERROR_TYPE, TruncatedStreamError } from './truncation.js'
import {
  buildRoutingGuardErrorDetail,
  isModelRoutingGuardRpcError,
  routingGuardDetailFromRpc,
  routingGuardHttpStatus,
  type ModelRoutingGuardErrorDetail,
} from './routingGuardError.js'
import { tunnelLog } from './tunnelLog.js'
import { beginTunnelTrace, type TunnelTraceRecorder } from './tunnelObservability.js'
import { handleMultimodalNotConfigured } from '../multimodal/capability.js'
import {
  legacyBaseModelUnsupportedDetail,
  MULTIMODAL_ERROR_TYPE,
  MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED,
  MULTIMODAL_REASON_NOT_CONFIGURED,
} from '../multimodal/errorContract.js'
import {
  isInBaseModelFirstRequest,
  markBaseModelFirstOutbound,
  recordMultimodalError,
} from '../multimodal/parseRequestContext.js'
import { applyMultimodalImagePolicyToParams } from '../multimodal/outboundGuard.js'
import { getSharedLlmTunnelPool, llmTunnelConfigReason } from './tunnelPool.js'
import type { AnthropicStreamEvent } from './types.js'

type FetchLike = (input: any, init?: any) => Promise<Response>
type ClientGetter = () => LlmTunnelProvider | null

/** 只兼容实际带图的基座首试，解析请求及普通错误保留原有处置。 */
function normalizeLegacyBaseModelRejection(error: unknown, purpose: LlmCompleteOpts['purpose']): unknown {
  if (purpose !== 'base_model_first' || !(error instanceof LlmTunnelUpstreamError)) return error
  const detail = legacyBaseModelUnsupportedDetail(error.status, error.errorBody)
  return detail === undefined ? error : new LlmTunnelRpcError(-32052, {
    reason: MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED, status: error.status, detail,
  }, error.message)
}

function sseFrame(ev: AnthropicStreamEvent): string {
  return `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`
}

/**
 * 合成 SSE error 帧的 error.type 分类器 —— **所有** emit error 帧的出口共用一处。
 *
 * 这三类专属 type 是 claude.ts 侧「重发流式而非回落非流式」的唯一判据（实例身份过不了
 * SSE → SDK APIError 这道边界，只剩 type 字段的 JSON 片段）。散在各 emit 点各写一遍
 * 三元表达式，就等于给「某个出口忘了打标 → 该路径悄悄走回非流式」留了缺口 —— 而非流式
 * 要等完整生成才有首字节，正是这三条恢复路径要避开的最坏路径。其余错误维持 api_error 不变。
 */
function sseErrorType(e: unknown): string {
  if (e instanceof ContentFilterError) return CONTENT_FILTER_ERROR_TYPE
  if (isTruncatedStreamError(e)) return TRUNCATED_STREAM_ERROR_TYPE
  if (isGatewayRpcError(e)) return TUNNEL_GATEWAY_ERROR_TYPE
  // 零内容（2026-08-06）：与上两类同为「服务端干净收口但产出不可用」，只是重发预算更保守，
  // 分档在 streamGuards.pickStreamRetryBudget，不在本分类器。
  if (isEmptyStreamError(e)) return EMPTY_STREAM_ERROR_TYPE
  return 'api_error'
}

function tunnelSseError(e: unknown, traceId: string): Record<string, unknown> {
  if (e instanceof ContentFilterError) return e.toDetail()
  if (isLlmTunnelInternalRpcError(e)) return buildLlmTunnelInternalErrorDetail(traceId)
  if (isModelRoutingGuardRpcError(e)) {
    return routingGuardDetailFromRpc(e) ?? buildRoutingGuardErrorDetail('model_routing_invalid')
  }
  if (e instanceof LlmTunnelRpcError && e.rpcCode === -32052) {
    const d = (e.rpcData ?? {}) as Record<string, unknown>
    const reason = typeof d.reason === 'string' ? d.reason : 'unknown'
    if (
      reason === MULTIMODAL_REASON_NOT_CONFIGURED ||
      reason === MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED
    ) {
      return {
        type: MULTIMODAL_ERROR_TYPE,
        reason,
        message: e.message,
        ...(d.detail !== undefined && { detail: d.detail }),
        ...(typeof d.status === 'number' && { status: d.status }),
      }
    }
  }
  return { type: sseErrorType(e), message: errorMessage(e) }
}

/**
 * 服务端 -32052（adeworker LLMMultimodalNotConfiguredError）的处置点。
 *
 * 流前 / 流中两条路径都要调：流中失败时 HTTP 形态已定为 SSE，422 合成不了，而降级与提示
 * 这两个副作用与形态无关，必须照样发生。
 */
function noteMultimodalRpcError(e: LlmTunnelRpcError): { reason: string; detail?: unknown; status?: number } {
  const d = (e.rpcData ?? {}) as Record<string, unknown>
  // 缺 reason 时不冒充 not_configured：那会误降级本会话并给出"去掉图片重发"的错误引导。
  // 落 unknown 走通用错误路径，是 fail-safe 的方向。
  const reason = typeof d.reason === 'string' ? d.reason : 'unknown'
  const status = typeof d.status === 'number' ? d.status : undefined
  // not_configured 是「能力广告与 ADE 实际配置漂移」的事中兜底：降级本会话 + 用服务端给的
  // 中文引导文案发一帧 error_notice。不做这一步的话，用户看到的是被包在
  // "API Error: 422 {...}" 里的裸 JSON —— yieldErrorNotice 只认 401，422 不产任何提示。
  if (reason === MULTIMODAL_REASON_NOT_CONFIGURED) {
    handleMultimodalNotConfigured(typeof d.detail === 'string' ? d.detail : undefined)
  }
  // LOOM PATCH (multimodal two-phase): 阶段一解析请求的结构化 reason 旁路。作用域外是 no-op，
  // 所以主链路请求走到这里不受影响。见 parseRequestContext.ts 对"为什么不能靠异常或文本"的说明。
  recordMultimodalError({ reason, message: e.message, detail: d.detail, status })
  return { reason, detail: d.detail, status }
}

/**
 * 多模态错误 → 不可重试 HTTP 422。
 *
 * 为什么必须是 HTTP Response 而不是抛错：本包装器的通用错误出口是 `throw e`，上抛后 SDK 包成
 * APIConnectionError，而主循环重试器（claude.ts withRetry）对连接错误 shouldRetry 恒真 ——
 * `not_configured` 这种确定性配置缺失会被盲重满次数。422 不在任何重试集合内，重试层天然放行。
 */
function multimodalErrorBody(reason: string, message: string, detail?: unknown, status?: number): string {
  return JSON.stringify({
    error: {
      type: MULTIMODAL_ERROR_TYPE,
      reason,
      message,
      ...(detail !== undefined && { detail }),
      ...(status !== undefined && { status }),
    },
  })
}

function multimodalErrorResponse(body: string): Response {
  return new Response(body, {
    status: 422,
    headers: {
      'content-type': 'application/json',
      // 与 fallbackBlockedResponse 同款双保险：422 本就落到 shouldRetry() 末尾的 return false，
      // 但那个函数的 `x-should-retry === 'true'` 判定在状态码判定**之前** —— 上游网关 / 代理 /
      // 今后新增的中间层只要给这个响应补上该头，not_configured 这种确定性配置缺失就会被按默认
      // 预算重发约 10 次（~160s），而合成 422 的唯一目的就是压掉重试。显式带上，别只靠兜底。
      'x-should-retry': 'false',
    },
  })
}

function openAiBodyHasImageUrl(body: Record<string, unknown>): boolean {
  const messages = body.messages
  if (!Array.isArray(messages)) return false
  for (const m of messages) {
    const content = (m as { content?: unknown } | null)?.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'image_url') {
        return true
      }
    }
  }
  return false
}

function isMessagesPost(url: string, init: any): boolean {
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return false
  try {
    return new URL(url).pathname.endsWith('/v1/messages')
  } catch {
    return false
  }
}

/** 调用方实际会读到的错误正文。单独抽出来，好在建 Response 之前先喂给 trace 采集。 */
function upstreamErrorBody(e: LlmTunnelUpstreamError): string {
  return JSON.stringify(openAiErrorBodyToAnthropic(e.status, e.errorBody))
}

function llmTunnelInternalErrorBody(traceId: string): string {
  return JSON.stringify({ type: 'error', error: buildLlmTunnelInternalErrorDetail(traceId) })
}

function llmTunnelInternalErrorResponse(body: string): Response {
  return new Response(body, {
    status: 502,
    headers: {
      'content-type': 'application/json',
      // -32603 是已连通 LLM Tunnel 后的瞬态服务端内部错误，保留既有有界重试语义。
      'x-should-retry': 'true',
    },
  })
}

function routingGuardErrorResponse(detail: ModelRoutingGuardErrorDetail): Response {
  return new Response(JSON.stringify({ type: 'error', error: detail }), {
    status: routingGuardHttpStatus(detail.type),
    headers: {
      'content-type': 'application/json',
      // Prompt 不自动重放；即使 retryable=true 也必须先刷新/等待，再由用户显式重试。
      'x-should-retry': 'false',
    },
  })
}

/**
 * 逃生口（LOOM_LLM_TUNNEL_ALLOW_TRUNCATED=1）生效、把「无终结帧」降级成正常收尾时的观测点。
 *
 * 必须落日志：降级后半截回答与正常回答在 UI 上完全无法区分，不记就等于把根因重新藏起来
 * （这正是本次修复要治的形态）。限流按路径分 key —— 服务端若持续截断，每条消息都会命中。
 */
function noteTruncationDegraded(path: 'stream' | 'non-stream' | 'result-body'): void {
  tunnelLog(
    'llm_tunnel_truncated_stream',
    { path, degraded: true, escapeHatch: 'LOOM_LLM_TUNNEL_ALLOW_TRUNCATED' },
    { level: 'warn', throttleKey: `truncated:${path}` },
  )
}

/**
 * 母 spec result.body 路径的终结标记闸门（codex R1 P2）。
 *
 * 同一语义有三个消费点：流式 stream.finish()、流帧重建 acc.build()、以及本路径
 * （不经流帧，result.body 即完整 completion）。前两个已设闸，本路径的
 * openAiCompletionToAnthropicMessage 对缺失 finish_reason 同样按宽容默认归 end_turn ——
 * 三缺一等于给同一个根因留了条隐身通道，且「看起来已覆盖」比全都不覆盖更危险。
 *
 * 原以「非流式 body 是原子的，缺 finish_reason 属方言差异」为由不设防，该理由不成立：
 * OpenAI 规范里非流式 choices[].finish_reason 是必填（仅流式中途可为 null），adeworker 的
 * _do_non_stream 也恒有值（缺失时默认 'stop'）。故此处缺失是异常，不是方言差异。
 *
 * 注：codex 设想的「流式重发耗尽 → 回落非流式 → 撞上本路径」对当前 adeworker 不成立
 * （其 _do_non_stream 以流帧下发，走 acc 分支已被管住）；本闸门针对的是母 spec 形状服务端。
 */
function assertResultBodyTerminal(completion: Record<string, unknown>): void {
  const finishReason = (completion as { choices?: Array<{ finish_reason?: unknown }> }).choices?.[0]?.finish_reason
  if (finishReason != null && finishReason !== '') return
  if (!truncationGateOptions().allowMissingFinishReason) {
    throw new TruncatedStreamError('[llmTunnel] non-streaming result.body truncated: completion carries no finish_reason (upstream cut the generation, or gateway returned a partial completion)')
  }
  noteTruncationDegraded('result-body')
}

/**
 * SSE 兜底关闭时的硬失败响应（spec docs/specs/2026-07-23-llm-tunnel-fallback-toggle-design.md §4.3）。
 *
 * ⚠️ 形态必须是 **HTTP 400 Response**，不能抛 Error：抛出的普通 Error 会被 SDK 包成
 * APIConnectionError，而 services/api/withRetry.ts 的 shouldRetry() 对 APIConnectionError
 * **恒返回 true** → 整请求按默认重试预算反复重发（~10 次 / ~160s）才最终报错，测试体验反而更差。
 * status 400 在 shouldRetry() 里落到末尾 return false；再显式带 x-should-retry:false 做双保险
 * （同函数：非 5xx 一律尊重该头）。结果是一次即失败，UI 立刻显示原因。
 */
function fallbackBlockedResponse(reason: string): Response {
  if (requireAutoModelRouting()) {
    return routingGuardErrorResponse(buildRoutingGuardErrorDetail(
      'model_routing_guard_unavailable',
      `Auto 模型路由要求 ACP Tunnel；当前通道不可用，本轮未执行：${reason}`,
    ))
  }
  const diagnosticId = randomUUID().replaceAll('-', '')
  const detail = buildLlmTunnelUnavailableDetail(reason, diagnosticId)
  tunnelLog(
    'llm_tunnel_fallback_blocked',
    { reason: detail.reason, reasonDetail: reason, diagnosticId },
    { level: 'error' },
  ) // 联调模式，刻意不限流
  const body = JSON.stringify({ type: 'error', error: detail })
  return new Response(body, {
    status: 400,
    headers: { 'content-type': 'application/json', 'x-should-retry': 'false' },
  })
}

function upstreamErrorResponse(e: LlmTunnelUpstreamError, body: string): Response {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (typeof e.retryAfterMs === 'number') {
    headers['retry-after-ms'] = String(e.retryAfterMs)
    headers['retry-after'] = String(Math.ceil(e.retryAfterMs / 1000))
  }
  return new Response(body, { status: e.status, headers })
}

/**
 * LOOM 隧道 fetch 分流（spec docs/specs/2026-07-14-acp-llm-tunnel-design.md）。
 * 只拦 POST 且路径以 /v1/messages 结尾的请求。Loom 宿主要求 ACP 时禁止回退 inner；
 * 未要求 ACP 的独立内核保留原 HTTP/SSE 路径。
 * getClient 参数仅测试注入用，生产走 getSharedLlmTunnelPool 会话池单例（productionization design §3：
 * 多 tab / 并行 subagent 的调用分散到多条隧道会话并发执行）。
 */
/**
 * 已通知过的 thread（per-thread 去重）。隧道可用性是 spawn 期静态结论，一个会话内不会中途
 * 变化，提示一次即可；不做 per-process 去重是因为一个 daemon 进程被多个 tab 共享，只发第一次
 * 会让其余 tab 的用户什么也看不到。无 thread 上下文（TUI / 单发脚本）时以空串归组，同样只发一次。
 */
const tunnelUnavailableNotified = new Set<string>()
/**
 * 去重表上限：daemon 是长驻进程，thread 只增不减，无界 Set 会一直涨。超限按 FIFO 淘汰
 * （JS Set 迭代严格按插入序）——最坏情况是某个极老的 thread 再次触发时多发一帧，
 * 无害。与 emitKernelTrace 的 KernelErrorFloodGate.seen 同款处置。
 */
const NOTIFIED_MAX = 256

/**
 * 隧道静默失效 → 发一帧带外 error_notice 让宿主可见（spec 2026-07-31 §4.3）。
 *
 * 全程 fail-safe：可观测性副作用绝不能打断 LLM 主链路——这条链路上抛错等于用户发不出消息。
 * 投递走 emitUserNotice：宿主类分派在那一处完成（非交互进 SDK 事件队列、TUI 转 system 消息），
 * 本函数不判宿主。⚠️ 此前这里直接调 enqueueSdkEvent 并注释「TUI 模式自身短路即可」——那条
 * 短路的实际效果是**通知彻底消失**（TUI 无人 drain 该队列，也无 error_notice 渲染分支），
 * 于是这条本该消灭静默降级的通知，在 loom-cli 交互模式下自己成了静默的。
 */
function notifyTunnelUnavailableOnce(reasonOverride?: string): void {
  try {
    // reasonOverride = 运行期失效（能力探测失败 / in-flight 失效）的实际原因，此时 env 是齐的、
    // readLlmTunnelEnv 会返回 ok，用它取不到任何东西（codex R4 P2）。
    // 无 override 时走配置门路径：⚠️ 必须用 readLlmTunnelEnv（纯读 env、零副作用），**不能**用
    // llmTunnelConfigReason —— 后者会触发池单例初始化并落一条 llm_tunnel_disabled 日志。既有
    // 回归护栏「未配置隧道 + 兜底开启 → 照常静默透传，不记日志」正是钉这条：可观测性改动不该
    // 给常态路径添副作用。两者对本用途等价：env 是 spawn 时注入的静态条件，进程内不变。
    let reason: string
    if (reasonOverride !== undefined) {
      reason = reasonOverride
    } else {
      const r = readLlmTunnelEnv()
      if (r.ok) return
      reason = r.reason
    }
    // 用户显式关掉隧道的两种情形不提示：他自己关的，提示是骚扰。判据与兜底闸门同源
    // （isFallbackGateExempt）—— scheme 不合法在两处都**不**豁免：同源放行落地后，还能走到
    // 那条 reason 的只剩真配置错误，既该提示也该在关兜底时硬失败。
    if (isFallbackGateExempt(reason)) return
    const key = currentThreadId() ?? ''
    if (tunnelUnavailableNotified.has(key)) return
    tunnelUnavailableNotified.add(key)
    if (tunnelUnavailableNotified.size > NOTIFIED_MAX) {
      const oldest = tunnelUnavailableNotified.values().next().value
      if (oldest !== undefined) tunnelUnavailableNotified.delete(oldest)
    }
    // LOOM PATCH（2026-08-05）走 emitUserNotice 而非 enqueueSdkEvent：后者在交互式会话
    // 直接 no-op，loom-cli TUI 用户对「隧道已回落」零可见信号——正是本通知要消灭的形态
    // （spec 2026-08-05-tui-error-notice-visibility-design）
    emitUserNotice(tunnelUnavailableNotice(reason))
  } catch {
    // 通知失败不影响本次请求，也不影响后续（已进 Set 的 key 不再重试是可接受的：
    // 这是观测投资，重试它的价值低于在主链路上反复付出异常成本）
  }
}

/** 测试用：清空 per-thread 去重表 */
export function resetTunnelUnavailableNoticeForTest(): void {
  tunnelUnavailableNotified.clear()
}

export function wrapFetchWithLlmTunnel(inner: FetchLike, getClient: ClientGetter = getSharedLlmTunnelPool): FetchLike {
  return async (input, init) => {
    // fail-closed：Request 对象入参会把 body 藏在 Request 自身而非 init.body 里，下方 init?.body
    // 解析取不到会静默转出空请求。当前 @anthropic-ai/sdk 恒 fetch(url, init) 不可达，但包装器签名
    // 通用，宁可拒绝也不做静默降级（YAGNI：完整 Request 解析无实际调用方）。必须在解析 url/body 之前拦截。
    if (input instanceof Request) {
      throw new Error(
        '[llmTunnel] tunnelFetch does not support Request object input (body would be silently dropped); pass (url, init) instead',
      )
    }
    const url = String(input)
    if (!isMessagesPost(url, init)) return inner(input, init)
    // clientRequestId 优先取调用点预置头（claude.ts 隧道场景必预置，跨重试稳定，spec §8 归组）；
    // 无头兜底每次生成（非主循环调用路径，重试归组契约不覆盖）。
    //
    // LOOM PATCH（2026-08-04 review）解析与清理必须在**所有回落闸之前**：clearBlacklist… 原先
    // 排在 !client / non-json / available() 之后，于是「attempt 1 走隧道注册了裁决 → 流中途断 →
    // 同一 clientRequestId 的重试因池已不可用直落 inner」这条路上清理根本不执行；而回落响应的
    // assistant 消息仍会拿到该 clientRequestId（非流式回落自己从不捕获 request id，继承的正是
    // 隧道回显的那个），partition 于是寻址回残留键空间 —— call_0 式低熵 id 一撞，一条与被拦
    // 命令毫无关系的良性命令就被合成「黑名单拦截」并落一行假审计。提到闸前后，每次进入本
    // 包装器（无论最终走哪条路）都先清掉本请求的上一 attempt 残留。
    // 常态零成本：registry 空时 clearBlacklistVerdictsForRequest 立即返回。
    const headers = new Headers(init?.headers)
    const clientRequestId = headers.get(CLIENT_REQUEST_ID_HEADER) ?? randomUUID()
    clearBlacklistVerdictsForRequest(clientRequestId)
    // 「配置了隧道但这次没走」是需要解释的信号，落盘（限流）；未配置隧道是绝大多数用户的常态，
    // 不是异常，不记（进程首次判定已由 tunnelPool 落一条 llm_tunnel_disabled）。
    // 兜底开关（spec 2026-07-23）只管「隧道不可用」这一类回退。透传类回退（本次请求形状就不该
    // 走隧道）必须绕开闸门 —— 见 passthrough()。
    const fallback = (reason: string): Promise<Response> => {
      if (isLlmTunnelFallbackDisabled()) return Promise.resolve(fallbackBlockedResponse(reason))
      tunnelLog('llm_tunnel_fallback', { reason }, { level: 'warn', throttleKey: `fallback:${reason}` })
      // 静默失效可见化（spec 2026-07-31 §4.3，codex R4 P2 补齐）：本函数是「隧道不可用」类回退的
      // 唯一漏斗（能力探测失败 / in-flight 失效 / 配置门 + 关兜底），兜底开着时这些分支同样无声
      // 无息走老 SSE。形状类回退走 passthrough()，按定义不属于「隧道没生效」，不在此发帧。
      // 关兜底时上面已返回 400，用户本就看得见，不重复提示。
      notifyTunnelUnavailableOnce(reason)
      return inner(input, init)
    }
    /**
     * 「这个请求本就不该走隧道」的回退：与隧道可用性无关，故**不**受兜底开关约束。
     * 把它塞进 fallback() 会让关掉兜底的用户在一个本该正常完成的请求上收到 400 ——
     * 开关要暴露的是「隧道没生效」，不是「请求形状不匹配」。
     */
    const passthrough = (reason: string): Promise<Response> => {
      if (isLlmTunnelRequired()) return Promise.resolve(fallbackBlockedResponse(reason))
      tunnelLog('llm_tunnel_fallback', { reason }, { level: 'warn', throttleKey: `fallback:${reason}` })
      return inner(input, init)
    }
    const client = getClient()
    if (!client) {
      // 未配置隧道：常态，不记日志。但兜底关闭时「endpoint 已注入却因 bearer/workspaceId 缺失
      // 而不启用」正是最该暴露的静默失效，故也过闸门（fallback() 会落 blocked 日志）。
      //
      // ⚠️ 豁免哪些 reason 收敛在 isFallbackGateExempt（tunnelEnv），别在此重新枚举字面量：
      // 'disabled' 与 'endpoint missing' 表示用户显式关掉了隧道，硬失败等于「一边禁隧道一边禁
      // 兜底 = 客户端不可用」。ENDPOINT_SCHEME_REASON **不**豁免 —— 同源放行落地后 http 部署
      // 不再产生它，剩下的都是真配置错误，关兜底的用户要的就是看见（improvement#43 评审结论）。
      // 这是与 buildIcodeEnv 注入判据同构的一条不变式，在内核侧独立再实现一遍：loom-cli 用户
      // 直接 export 这些 env 时注入侧根本不介入。
      // 判定顺序有意义：llmTunnelConfigReason() 会触发池单例初始化（落一条 llm_tunnel_disabled），
      // 放在开关判定之后才能保证兜底开启时本分支零副作用、逐字节维持现状。
      if (isLlmTunnelFallbackDisabled()) {
        const why = llmTunnelConfigReason()
        if (!isFallbackGateExempt(why)) {
          return fallback(why ?? 'tunnel not configured')
        }
      }
      // 静默失效可见化（spec 2026-07-31 workspace-id-spawn-race §4.3）：兜底开着时这里会
      // 无声无息地走老 SSE 接口，用户看不出任何区别 —— 正是 workspace_id 竞态那类问题
      // 只能靠翻 jsonl 才发现的原因。豁免判据与上面兜底分支同源（用户显式关掉的不提示）。
      // 放在所有既有分支之后：不改变本函数原有的返回时序与副作用顺序。
      notifyTunnelUnavailableOnce()
      return inner(input, init)
    }
    // 形状判别必须**先于**可用性探测：non-json body 是透传类回退（本请求形状就不该走隧道），
    // 按定义不受兜底开关约束。放在 available() 之后的话，「关兜底 + 隧道不可用」时它会先撞上
    // 下面的 fallback('capability unavailable') 拿到 400 —— 一个本该正常完成的请求被开关打死，
    // 正是 passthrough() 注释里说的那种误伤。解析本身无副作用，提前零代价。
    let anthropicReq: Record<string, unknown>
    try {
      anthropicReq = JSON.parse(String(init?.body ?? '{}'))
    } catch {
      return passthrough('non-json body') // 非 JSON 体不属于 Messages 调用形状，保守透传
    }

    let ok = false
    try {
      ok = await client.available()
    } catch {
      ok = false
    }
    if (!ok) return fallback('capability unavailable')
    // LOOM PATCH (multimodal): 图片门控的**总闸**（codex R3 P2）。
    //
    // 上游的两处调用点门控（queryModel 出站规整、sideQuery）覆盖不住第三类调用者：
    // tokenEstimation 的 countTokensViaHaikuFallback 直调 `beta.messages.create`
    // （/context 的必经路径 —— countMessagesTokensWithAPI 已被 LOOM PATCH 短路成恒 null）。
    // 在 unsupported 的 ADE 上它把 raw image 发出去 → -32052 → 异常被 countTokensWithFallback
    // 吞成 null → /context 显示 0 token。而"每新增一个 SDK 调用点就要有人记得补一行门控"
    // 没有任何 gate 守得住，那才是根因。
    //
    // 这里是所有经隧道出网请求的唯一收口，且 body 已是 JSON.parse 出来的本地对象、
    // 与 session.mutableMessages 无别名，剥图不可能伤到会话历史。放在 available() 之后：
    // 此刻能力读数才是新鲜的（与相邻的 cacheControlSupported 同一条时序前提）。
    if (Array.isArray(anthropicReq?.messages)) {
      anthropicReq.messages = applyMultimodalImagePolicyToParams(anthropicReq.messages)
    }
    // cache_control 承载能力必须在出向转换之前读取（design §4 时序前提：available() 已完成握手，
    // 能力此刻已知）。改变本行与 available() 的先后即破坏该前提——接线测试钉死。
    const carryCacheControl = client.cacheControlSupported() === true
    const openAiBody = anthropicToOpenAiRequest(anthropicReq, { carryCacheControl })
    const inBaseFirst = isInBaseModelFirstRequest()
    const hasImageUrl = inBaseFirst ? openAiBodyHasImageUrl(openAiBody) : false
    if (inBaseFirst) {
      markBaseModelFirstOutbound(hasImageUrl)
    }
    const purpose = inBaseFirst && hasImageUrl ? ('base_model_first' as const) : undefined
    // traceId 按企业统一格式（32 位 hex，与 HTTP 出站 X-Trace-Id 同算法）每次尝试独立生成——
    // 每尝试一条 trace，由 clientRequestId 关联同一逻辑请求（spec §3 _meta 表）。
    // clientRequestId 已在函数入口解析（见那里的回落闸时序注释）。
    const traceId = computeTraceId()
    const signal: AbortSignal | undefined = init?.signal ?? undefined
    // 一处捕获、全链透传：此刻在调用方自己的 ALS 里，解析出的字符串同时喂给 trace 采集
    // （beginTunnelTrace）与连接级日志（LlmCompleteOpts.hostSessionId）。两处各自解析会漂移，
    // 且「用时再查 threadSessionIds Map」在 thread 拆除后必然落空（内部 sweep 统一根因）。
    const hostSessionId = resolveHostSessionId()
    // 可观测性（spec 2026-07-22-llm-tunnel-observability-design.md）：隧道命中后不再调 inner，
    // 挂在 inner 上的 kernel trace 采集整条失效，故在此自建等价 trace。requestBody 传**转换后**
    // 的 openAiBody（惰性）：落 Anthropic 原体会让预览里出现根本没上 wire 的字段（session_id /
    // user_id / ade_id / thinking 转换时即被 drop），排查时对不上服务端实际收到的报文。
    const recorder = beginTunnelTrace({
      traceId,
      clientRequestId,
      endpoint: client.endpointForTrace?.() ?? '',
      platformSessionId: client.platformSessionIdForTrace?.() ?? null,
      streaming: anthropicReq.stream === true,
      cacheControlCarried: carryCacheControl,
      requestBody: () => JSON.stringify(openAiBody),
    })

    // LOOM PATCH（2026-08-04）黑名单裁决请求级上下文：registry 按 clientRequestId 键控
    // （blacklistVerdict.ts registryKey 注释的三类场景），opts 每请求构造一次（onChunk 是
    // token 级热路径，逐 chunk 造对象是纯 GC 噪声）。本请求残留已在函数入口清理。
    const verdictOpts = { requestId: clientRequestId, sessionId: hostSessionId }

    try {
      if (anthropicReq.stream !== true) {
        // 非流式重建（alignment T2）：acp_ade 对 stream=false 仍以流帧下发全部内容、收尾仅
        // {stopReason}——从流帧累积重建完整 completion；无流帧时兼容母 spec 形状（result.body
        // 即完整 completion），两者都提不出则 fail-closed 抛可解释错误。
        const acc = new OpenAiChunkAccumulator(truncationGateOptions())
        const result = await client.complete(openAiBody, {
          clientRequestId, traceId, purpose, signal, hostSessionId,
          onFrameParams: (p) => recorder.noteFrameParams(p),
          onChunk: (c) => {
            // LOOM PATCH（2026-08-04）黑名单裁决帧旁路：非流式回落同样生效（spec §5.3 禁止只挂流式）
            if (interceptBlacklistVerdict(c, verdictOpts)) return
            acc.feed(c as any)
          },
        })
        let completion: Record<string, unknown>
        const seen = acc.emptyStreamDiagnostics()
        const hasResultBody = result != null && ('body' in result || 'choices' in result)
        const bareRefusal = !hasResultBody && (isContentFilterFinishReason(seen.finishReason)
          || (seen.finishReason === null && isContentFilterFinishReason(result?.stopReason)))
        if (acc.contentFrames > 0 || bareRefusal) {
          completion = acc.build(result) // 保留 usage-only 帧元数据；闸门在 build() 内
          if (acc.degradedMissingFinishReason) noteTruncationDegraded('non-stream')
        } else {
          // 传 acc 的现场：`contentFrames === 0` **不**等于「一帧都没收到」（保活帧 / 纯 finish
          // 帧都不计 contentFrames），不传的话零内容诊断会报成 chunks=0 并丢掉已吸收的
          // upstream_model / chatcmpl id（见 OpenAiChunkAccumulator.emptyStreamDiagnostics）
          completion = completionFromResult(result, acc.emptyStreamDiagnostics())
          assertResultBodyTerminal(completion) // 第三条路径补同一道闸
        }
        // 母 spec result.body 路径不经流帧（tunnelClient 的漂移检查覆盖不到），此处补检（codex R2 P3）
        noteMalformedReasoning((completion as any)?.choices?.[0]?.message?.reasoning_content)
        const msg = openAiCompletionToAnthropicMessage(completion)
        const text = JSON.stringify(msg)
        recorder.firstSignal()
        recorder.addResponse(text)
        recorder.finish({ stopReason: String((msg as any)?.stop_reason ?? '') })
        // request-id 回显 = 裁决配对键的读取侧闭环：SDK .withResponse() 读此头得 request_id，
        // claude.ts 落到 assistant message.requestId，queryLoop 分拣据此定位本请求的 registry
        // 键空间（blacklistVerdict.ts registryKey 注释）。
        return new Response(text, { status: 200, headers: { 'content-type': 'application/json', 'request-id': clientRequestId } })
      }
      return await streamTunnelResponse(client, openAiBody, clientRequestId, traceId, purpose, signal, recorder, hostSessionId, verdictOpts)
    } catch (caught) {
      const e = normalizeLegacyBaseModelRejection(caught, purpose)
      // ⚠️ 顺序有意义：回退到 inner 的路径**整条不产 trace**（inner 自己会产一条完整的），
      // 否则同一次逻辑调用在网络视图里出现两行、且隧道那行是条假失败（spec §4.1 表第 1 行）。
      // 故 LlmTunnelUnavailable 必须在 recorder.fail 之前拦截。
      if (e instanceof LlmTunnelUnavailable) return fallback('unavailable mid-flight') // available 与 complete 间的窗口竞态兜底
      if (e instanceof ContentFilterError) {
        const body = JSON.stringify({ type: 'error', error: e.toDetail() })
        recorder.fail(e, body)
        return new Response(body, { status: 400, headers: {
          'content-type': 'application/json', 'x-should-retry': 'false', 'request-id': clientRequestId,
        } })
      }
      if (e instanceof LlmTunnelUpstreamError) {
        // 非流式上游错：调用方拿到的是这份 JSON，但它此前从未经过 addResponse ⇒ 报文行的响应
        // 正文是空的，而 SSE 直连路会把错误体如实采下来（codex R4 P2）。作为 fail 的**兜底**
        // 传入而非无条件追加：流式路在首 chunk 前失败时，pump 的 onRejected 已经把等价的 SSE
        // error 帧经 emit() 采过一遍，无条件追加会让同一个错误在报文里出现两遍。
        const body = upstreamErrorBody(e)
        recorder.fail(e, body)
        return upstreamErrorResponse(e, body)
      }
      if (isLlmTunnelInternalRpcError(e)) {
        const body = llmTunnelInternalErrorBody(traceId)
        recorder.fail(e, body)
        return llmTunnelInternalErrorResponse(body)
      }
      if (isModelRoutingGuardRpcError(e)) {
        const detail = routingGuardDetailFromRpc(e)
        if (detail) {
          const body = JSON.stringify({ type: 'error', error: detail })
          recorder.fail(e, body)
          return routingGuardErrorResponse(detail)
        }
      }
      // LOOM PATCH (multimodal): -32052 多模态编排错误（spec 2026-08-04 §7 + D4）。
      // 必须在通用 throw 之前拦下 —— 那条路会被包成 APIConnectionError 触发无意义重试。
      // 按错误码判：契约由服务端错误码定义（adeworker LLMMultimodalNotConfiguredError）。
      if (e instanceof LlmTunnelRpcError && e.rpcCode === -32052) {
        const { reason, detail, status } = noteMultimodalRpcError(e)
        // 对已知的确定性多模态错误（not_configured 与 base_model_unsupported）合成不可重试的 HTTP 422，
        // 压掉 SDK / withRetry 的无意义连接重试，并让外层通过结构化 JSON 字段分派错误或执行两阶段降级。
        // 未知或缺失的 reason 维持通用 RPC 错误路径（上抛 → APIConnectionError → 既有重试）。
        if (
          reason === MULTIMODAL_REASON_NOT_CONFIGURED ||
          reason === MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED
        ) {
          // body 必须作为 fallbackResponseBody 传给 fail()：与上面 LlmTunnelUpstreamError 分支
          // 同一条理由（codex R4 P2）——调用方拿到的是这份 JSON，但它从未经过 addResponse，
          // 不传的话报文行的响应正文是空的，线上排查「用户说发图报错」时看不到实际交付的 422 体。
          const body = multimodalErrorBody(reason, e.message, detail, status)
          recorder.fail(e, body)
          return multimodalErrorResponse(body)
        }
      }
      recorder.fail(e)
      // 连接类错误上抛 → SDK 包成 APIConnectionError → 整请求重发（spec §8）。驱动者：
      // 主循环 client maxRetries=0，靠 claude.ts withRetry（shouldRetry 对 APIConnectionError 恒真）；
      // 其余调用路径靠 SDK 自身 maxRetries。
      throw e
    }
  }
}

/** 流式：首信号门——首 chunk 前的上游错误仍以 HTTP 错误 Response 表达（保 SDK status 重试语义）；
 *  首 chunk 后切换为 SSE 流，中途错误以 event:error 帧透传后关流（spec §6）。
 *  中途断线的整请求重发（spec §8）依赖该 error 帧：SDK Stream 遇 event:error 必抛 APIError
 *  （@anthropic-ai/sdk core/streaming），claude.ts 流错误捕获后走非流式整请求重发——与 SSE
 *  直连中途断流同一条恢复路径；契约由 __tests__/sdkStreamContract.test.ts 钉死。 */
async function streamTunnelResponse(
  client: Pick<LlmTunnelProvider, 'complete'>,
  openAiBody: Record<string, unknown>,
  clientRequestId: string,
  traceId: string,
  purpose: LlmCompleteOpts['purpose'],
  signal: AbortSignal | undefined,
  recorder: TunnelTraceRecorder,
  hostSessionId: string | undefined,
  verdictOpts: { requestId: string; sessionId?: string },
): Promise<Response> {
  const machine = new OpenAiToAnthropicStream(truncationGateOptions())
  const encoder = new TextEncoder()
  // 消费方放弃流体（response.body.cancel()）而**不** abort 外层 signal 是真实调用形态——
  // claude.ts releaseStreamResources() 就是这么干的（无条件释放原生 socket 资源，不碰 signal）。
  // 只置 closed 的话 client.complete 仍在飞：不发 session/cancel、池位一直占到服务端自己结束
  // 或 idle 超时，反复放弃即耗尽隧道池（codex R8 P1）。故给 RPC 派生一个 signal：外层 abort 或
  // 流被 cancel 任一发生即 abort，走 client 既有的 onAbort（session/cancel + 判负 + 释放池位）。
  const rpcAbort = new AbortController()
  if (signal) {
    if (signal.aborted) rpcAbort.abort()
    else signal.addEventListener('abort', () => rpcAbort.abort(), { once: true })
  }
  const early: Uint8Array[] = []
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let closed = false
  // enqueue/close 必须吞掉流状态类异常：消费方 cancel（reader.cancel 置流为非 readable）与
  // emit 之间存在竞态窗口（cancel 回调置 closed 前的同一 tick），异常若外抛会沿 onChunk →
  // rpc.handleFrame 穿到共享 socket 的 message 监听器（未捕获异常），或让 pump 变 unhandled rejection
  const emit = (text: string) => {
    if (closed) return
    // 唯一响应正文钩子：所有出流文本（正常帧 / machine.finish() 收尾帧 / 合成的 event:error 帧）
    // 都经过这里，一处挂钩即全覆盖 —— 落盘正文与消费方实际读到的字节完全一致。
    recorder.addResponse(text)
    const b = encoder.encode(text)
    if (!controller) {
      early.push(b)
      return
    }
    try {
      controller.enqueue(b)
    } catch {
      closed = true // 流已被消费方终止：后续帧全部丢弃
    }
  }
  const closeStream = () => {
    // 流终止即清活动条目（spec 2026-07-29-stream-keepalive-transport-activity-design.md §4.2）。
    // 刻意放 early-return 之前：清理幂等，重复调用也不漏清
    clearStreamTransportActivity(clientRequestId)
    logKeepaliveSummary('closed') // 自身幂等，与 cancel 路径二选一先到者生效
    logToolCallIdDrift() // 同上：与 cancel 路径二选一，异常终止也不漏报
    if (closed) return
    closed = true
    try {
      controller?.close()
    } catch {
      /* 消费方已 cancel：流早已关闭 */
    }
  }

  // LOOM PATCH（2026-08-04）迟到 tool_call id 观测（仿 keepalive_summary 流终止汇总）：
  // 块已开后才到的非空 id 无法回填已发射的 content_block_start（stream.ts 注释），该形状下
  // 流式 tool_use.id 与服务端 verdict 的配对键必然落空——静默分叉不可接受，至少留 grep 信号。
  // ⚠️ 必须挂在**所有**终止路（closeStream + cancel）而非只挂干净收口：漂移在 push 时就已
  // 记到状态机上，而触发它的方言流恰恰更容易以 watchdog 超时 / 上游错误 / 用户 ESC 收场——
  // 只报干净路等于在最需要这条信号的会话里一条都不落。幂等 flag 与 logKeepaliveSummary 同形。
  let toolCallIdDriftLogged = false
  const logToolCallIdDrift = (): void => {
    if (toolCallIdDriftLogged || !machine.toolCallIdDrift) return
    toolCallIdDriftLogged = true
    tunnelLog(
      'llm_tunnel_tool_call_id_drift',
      { ...machine.toolCallIdDrift },
      { level: 'warn', sessionId: hostSessionId },
    )
  }

  let sawChunk = false
  let resolveFirst: () => void
  const firstChunk = new Promise<void>((res) => {
    resolveFirst = res
  })

  // 保活帧可观测性：服务端 tool_calls 缓冲期的空 delta 帧产零 SDK 事件，此前在任何日志里
  // 都不留痕，排查超时时无法区分「服务端没发保活」与「客户端没收到」。逐帧落日志会在
  // token 级热路径上刷屏，故只在流终止时汇总一条（且仅当确实收到过保活帧）。
  const streamStartedAtMs = Date.now()
  let keepaliveFrames = 0
  /**
   * ⚠️ 名字曾是 `contentFrames`，与状态机的「内容帧」**不是**同一件事，同一条流因此能在两处
   * 日志里报出互相矛盾的数：本计数的判据是「machine.push() 产出了事件」，而只发 message_start
   * 的 final_chunk 也算产出 —— 2026-08-06 那条零内容流在 keepalive_summary 里是 1，在
   * EmptyStreamError 的诊断串里（判据是 contentEmitted）是 0。改名消歧，别再叫回去。
   * 判据本身不动：它是顺延预算的 lastContentAt 依据，observed 而非 predicted（见 onChunk 注释）。
   */
  let eventFrames = 0
  /** 入站帧总数（含被 verdict 旁路截走、根本没进状态机的控制帧），与状态机的 chunksSeen 不等价 */
  let totalFrames = 0
  let maxFrameGapMs = 0
  let firstKeepaliveAtMs: number | null = null
  let lastFrameAtMs: number | null = null
  let keepaliveSummaryLogged = false
  const logKeepaliveSummary = (reason: 'closed' | 'cancelled'): void => {
    if (keepaliveSummaryLogged || keepaliveFrames === 0) return
    keepaliveSummaryLogged = true
    tunnelLog(
      'llm_tunnel_keepalive_summary',
      {
        reason,
        keepaliveFrames,
        eventFrames,
        totalFrames,
        // 最大相邻帧间隔：逼近 LOOM_STREAM_IDLE_TIMEOUT_MS 即说明保活撑不住看门狗
        maxFrameGapMs,
        firstKeepaliveAfterMs:
          firstKeepaliveAtMs === null ? null : firstKeepaliveAtMs - streamStartedAtMs,
        sinceLastFrameMs: lastFrameAtMs === null ? null : Date.now() - lastFrameAtMs,
        totalMs: Date.now() - streamStartedAtMs,
      },
      { level: 'info', sessionId: hostSessionId },
    )
  }

  const done = client.complete(openAiBody, {
    clientRequestId,
    traceId,
    purpose,
    signal: rpcAbort.signal,
    hostSessionId,
    onFrameParams: (p) => recorder.noteFrameParams(p),
    onChunk: (c) => {
      // 传输层活动记录（spec 2026-07-29-stream-keepalive-transport-activity-design.md §4.2）：
      // 每入站帧必经此处，含服务端 tool_calls 缓冲期的保活空 delta 帧——方言状态机对它产零事件，
      // SDK 事件迭代永远看不到，这里是唯一记录点。放 machine.push 之前：push fail-closed 抛错
      // 不影响已记录的活动。
      // 帧类型判据与 machine.push 的「是否定型 message_start」同源（keepalive.ts 单一真相，
      // 2026-07-31-stream-keepalive-deferral-budget-design §2.4 不变式 4）：registry 认的内容帧
      // 必须与状态机认的内容帧是同一件事，否则 claude.ts 的顺延预算闸门会按错误的
      // lastContentAt 判定。
      const frameAtMs = Date.now()
      if (lastFrameAtMs !== null) {
        maxFrameGapMs = Math.max(maxFrameGapMs, frameAtMs - lastFrameAtMs)
      }
      lastFrameAtMs = frameAtMs
      totalFrames++
      // 保活计数用最窄的 isServerKeepaliveFrame（只认 delta:{} 的字面形状）：纯 finish 帧、
      // 角色初始化帧（delta:{role}）、usage-only 尾帧都不是服务端保活帧，拿宽判据充数会让
      // 没有心跳的正常流也落 summary 并把「收到 N 个心跳」报大，排查时直接被误导。
      if (isServerKeepaliveFrame(c as any)) {
        keepaliveFrames++
        if (firstKeepaliveAtMs === null) firstKeepaliveAtMs = frameAtMs
      }
      // 先按 keepalive 记（只推进 lastFrameAt）：push 可能 fail-closed 抛错，活性不能因此丢
      noteStreamTransportActivity(clientRequestId, 'keepalive')
      // 首信号与"翻译是否成功"解耦：chunk 一到就定形态为 SSE 流，
      // 即便本 chunk 翻译 fail-closed，也让已缓冲的 error 帧作为流的收尾送达（不被后续连接级错误顶掉）
      if (!sawChunk) {
        sawChunk = true
        recorder.firstSignal() // 首信号 = SSE 路「响应头到达」的等价点：同步落主 trace，中断不丢
        resolveFirst()
      }
      // LOOM PATCH（2026-08-04）黑名单裁决帧旁路（spec §5.3）：活性已记、首信号已 resolve，
      // 在进状态机前拦截 —— verdict 是控制信道不是内容，进重建只会被当无 choices 帧丢弃。
      if (interceptBlacklistVerdict(c, verdictOpts)) return
      try {
        const events = machine.push(c as any)
        // 「推进内容」= 状态机**实际产出了事件**，而不是判据去预测它会不会产出（codex R6 P2）。
        // 预测必然漂移：已开块上重复 name 而无 arguments 的 delta 产零事件，按 name 预测却算
        // 内容推进 —— 上游持续发这种帧就能绕过 20min 预算，无限挂起路径复活。observed 而非
        // predicted，这类漂移面整体归零（同一处判据此前已翻车两次：R1 P2、R6 P2）。
        if (events.length > 0) {
          eventFrames++
          noteStreamTransportActivity(clientRequestId, 'content')
        }
        for (const ev of events) emit(sseFrame(ev))
      } catch (e) {
        emit(sseFrame({ type: 'error', error: tunnelSseError(e, traceId) }))
        closeStream()
        // 先把 error 帧落到流上（UI 侧照旧立刻失败），再上抛让 client 级 catch 跑它的
        // session/cancel + 判负：吞掉的话服务端会在客户端已放弃后继续生成，池 client 也一直
        // 占着直到 result / idle 超时才释放（codex R6 P2；与非流式路径 acc.feed 抛错同口径）。
        // 上抛落到 tunnelClient.handleNotification 的 catch，不会穿透到 ws 监听器。
        throw e
      }
    },
  }).catch(error => { throw normalizeLegacyBaseModelRejection(error, purpose) })
  // 收尾/错误统一在此落到流上；返回 Response 之后的生命周期全靠它
  const pump = done.then(
    (result) => {
      // finish() 对非拒绝的零内容帧 fail-closed 抛错（stream.ts，与非流式 chunkAccumulator.build()
      // 同一闸门）。与 onChunk 的 push() 处理同构：抛错落 event:error 帧而非让异常穿透
      // ——.then() 的 onFulfilled 抛错会让 pump 变成无人 catch 的 rejected promise，
      // 已返回给调用方的流会跳过 closeStream() 永久挂起（详见 task-10-report.md 承接核查）。
      // try/finally 保证无论 finish 成功还是抛错，closeStream 都会执行，流绝不挂起。
      try {
        const terminalEvents = machine.finish(result)
        // 裸 result 拒绝可能从未触发 onChunk，仍须记录已交付的 200/SSE 主 trace。
        recorder.firstSignal()
        for (const ev of terminalEvents) emit(sseFrame(ev))
        if (machine.degradedMissingFinishReason) noteTruncationDegraded('stream')
      } catch (e) {
        // 零 chunk 正常 resolve（服务端只回 result、一条流帧都没发）时 onChunk 从未跑过 ⇒
        // firstSignal 从未调过，而 recorder.finish() 只补 payloadOnly、从不产主 trace：
        // 采集关闭时这条协议错误请求在网络视图里整条消失（codex R1 P2）。此处形态已定 ——
        // 200 + SSE error 帧即将交付，等价 SSE 直连路「200 响应头到达」那一刻，补主 trace。
        // 必须先 firstSignal 再 fail：反序会让主 trace 的 statusCode 为空、content-type
        // 谎报 application/json（streamStarted 仍 false）。
        // 本分支在 done 的 onFulfilled 内，外层 catch / fallback 均不可达，
        // 故不触碰「回退 inner 整条不产 trace」的不变式。
        recorder.firstSignal()
        // 截断 / 网关错误带专属 error.type：claude.ts 据它把恢复路由到「流式重发」而非非流式
        // 回落（同一失败类，与看门狗触发共用 07-27 的处置决策）。其余仍走 api_error 不改语义。
        emit(sseFrame({ type: 'error', error: tunnelSseError(e, traceId) }))
        recorder.fail(e)
      } finally {
        closeStream()
        recorder.finish() // closeStream 之后：收尾帧已进 addResponse（fail 已 settled 时天然 no-op）
      }
    },
    (e: unknown) => {
      // 收尾归属与「响应形态」同一条判据：首 chunk 已到 = 形态已定为 SSE 流，本请求由 pump 收尾
      // （发 error 帧 + fail）；首 chunk 前失败则形态未定，Promise.race 会重抛给外层 catch，由它
      // 决定是转 HTTP 错误 Response（产 trace）还是回退 inner（**不**产 trace，否则一次逻辑调用
      // 两行 trace）。在此抢先 fail 会剥夺外层的这个决定权 —— 顺序不可调换。
      //
      // ⚠️ error 帧同样受这条判据管：首 chunk 前失败时这个流**永远不会交给调用方** —— race 重抛后
      // `new Response(stream)` 根本没构造，外层返回的是另一个 HTTP JSON Response（或直接抛）。
      // 此时往流里合成帧不仅无人读，还会经 emit → addResponse 污染落盘正文：报文行会记下一份
      // 调用方从未收到的响应，并顶掉 fail() 的兜底正文（codex R7 P2）。模块的不变式是「落盘正文
      // 与消费方实际读到的字节完全一致」，发帧必须与交付形态同步。
      // -32052 的副作用（降级本会话 + 发 error_notice）与响应形态无关，必须先于 sawChunk 判据。
      // 服务端现状是 filter 链在开流前抛（ImagePreprocessFilter），首帧后到达属防御性分支：
      // 那时 HTTP 形态已定为 SSE、合成不了 422，而降级与提示照样得发生，否则用户只看到一条
      // 没有解释的流中断。首帧前的路径由外层 catch 转 422，此处已记的副作用不会重复
      //（demote / notify 各自幂等去重）。
      if (e instanceof LlmTunnelRpcError && e.rpcCode === -32052) noteMultimodalRpcError(e)
      if (!sawChunk) {
        closeStream()
        return
      }
      if (e instanceof LlmTunnelUpstreamError) {
        emit(sseFrame({ type: 'error', error: openAiErrorBodyToAnthropic(e.status, e.errorBody).error }))
      } else {
        // 隧道 -32051（服务端网关故障）经这里带上专属 type：claude.ts 据它重发流式。
        // auth_expired 走上面的 UpstreamError 分支（已被 mapRpcError 转 401），不受影响。
        emit(sseFrame({ type: 'error', error: tunnelSseError(e, traceId) }))
      }
      closeStream()
      recorder.fail(e)
    },
  )

  // 首信号门：首 chunk 或 done（含错误）先到者定形态
  await Promise.race([firstChunk, done]).catch((e) => {
    if (!sawChunk) throw e // 首 chunk 前失败 → 上抛，外层转 HTTP 错误 Response
    // 已有 chunk：错误交给 pump 落成 error 帧
  })
  void pump

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      for (const b of early) c.enqueue(b)
      early.length = 0
      if (closed) c.close()
    },
    // 消费方中断（SDK 侧用户 abort → reader.cancel，或 releaseStreamResources 的裸 body.cancel）：
    // ① 置 closed 让迟到的流帧 / 错误收尾直接丢弃，不再往已终止的流上 enqueue
    // ② abort 派生 signal，让在飞的 RPC 走 session/cancel + 判负 + 释放池位（codex R8 P1）。
    //    正常收尾走 controller.close()，不触发本回调；已收尾后晚到的 abort 被 client 的
    //    `if (!this.rpc.has(id)) return` 在途守卫挡掉，故重复/迟到均无副作用。
    cancel() {
      closed = true
      // 消费方中断路径不经 closeStream，在此对位清活动条目（spec 2026-07-29 §4.2 清理契约）
      clearStreamTransportActivity(clientRequestId)
      // 看门狗 abort 走的正是这条路径 —— 保活汇总对超时排查最有价值的一刻，不能漏
      logKeepaliveSummary('cancelled')
      logToolCallIdDrift()
      rpcAbort.abort()
    },
  })
  // request-id 回显与非流式路同义：SDK BetaMessageStream 读此头 → message.requestId →
  // queryLoop 分拣定位本请求的裁决键空间（blacklistVerdict.ts registryKey 注释）。
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'request-id': clientRequestId } })
}
