// Guards for the main-conversation streaming request's "waiting for the
// model" window, plus the single home for API_TIMEOUT_MS parsing:
//
//   1. TTFB timeout (getStreamingTtfbTimeoutMs): per-attempt cap on
//      time-to-response-headers for the streaming call. The SDK request
//      timeout only covers up to response headers (cleared once fetch
//      resolves), so the old 600s default let a black-holed gateway stall
//      each attempt for 10min with zero user-visible signal. Timeouts
//      surface as APIConnectionTimeoutError → withRetry's existing retry +
//      api_retry emission path; a timed-out request was never processed
//      upstream, so retrying is side-effect free.
//   2. Stream idle watchdog gate (isStreamWatchdogEnabled): once headers
//      arrive, claude.ts's idle watchdog guards established-stream
//      stalls (SSE ping frames do not reset it — the SDK swallows pings).
//
// Why the CLI must self-guard: host idle watchdogs are kept alive by the
// 15s keep_alive heartbeat and the host wall-clock backstop was removed.
// Full root-cause chain: docs/plans/2026-06-12-model-wait-unbounded-fix.md.

import { isEnvDefinedFalsy, isEnvTruthy } from '../../utils/envUtils.js'

export const DEFAULT_API_TIMEOUT_MS = 600_000

/**
 * 服务端链条每一跳的 per-read / chunk 间隔容忍度（2026-07-28 核实于 adeworker）：
 * ACP 新路 httpx.Timeout(300) / loomweb agent stream_chunk_timeout=300 / 老 HTTP 路
 * http.client timeout=300。⚠️ 跨仓耦合：服务端这组 300s 调整时必须同步本常量
 * （cross-host-ssots.md 有登记，spec 2026-07-28-stream-timeout-server-alignment §2）。
 */
export const SERVER_CHAIN_TOLERANCE_MS = 300_000

/**
 * 客户端超时窗口统一取值 = 服务端容忍度 + 30s 传播余量（330s）。
 *
 * 为什么严格大于而不是同值：客户端窗口 < 300s 会掐死服务端链条认为健康的请求
 * （实测 TTFT/头延迟可达 173s，旧 TTFB 180s 余量仅 7s、旧 idle 90s 直接误杀）；
 * 同值则与服务端赛跑，谁先触发看运气。+30s 保证服务端自己的超时（带可解释
 * 错误体）永远先触发（server-first ordering），客户端看门狗降级为
 * 「服务端超时也失灵时的最后防线」。
 *
 * 三个消费点同一根因共用本常量：流式 TTFB 默认 / 流空闲看门狗默认 /
 * 非流式回落超时（claude.ts，仅界定到响应头，见 getNonstreamingFallbackTimeoutMs
 * 注释）。LLM 隧道 idle 用 TUNNEL_IDLE_TIMEOUT_MS（再 +30s，层间排序见下）。
 */
export const SERVER_ALIGNED_TIMEOUT_MS = SERVER_CHAIN_TOLERANCE_MS + 30_000

/**
 * LLM 隧道 idle = 内核看门狗 + 30s（360s）。层间排序不变式（review 2026-07-28
 * CONFIRMED）：隧道 onChunk 的 armIdle 先于 SDK 迭代器的 resetStreamIdleTimer，
 * 同值时隧道**结构性先到期**，settle 出的是泛型 Error → streamIdleAborted 保持
 * false → 看门狗重发流式 + api_retry 可见性整条失效，退回「直落非流式」旧病灶。
 * 完整排序：服务端 300s < 内核看门狗 330s < 隧道 idle 360s ——内核看门狗必须是
 * 客户端侧第一响应层（它带重发与可观测性），隧道 idle 是它失灵时的下一道防线。
 *
 * 保活模式下排序仍成立（spec 2026-07-29-stream-keepalive-transport-activity）：
 * streamTransportActivity 的时间戳与隧道 armIdle 同帧同刻记录（tunnelClient
 * 的 onChunk 包装先 armIdle 再回调 tunnelFetch），看门狗惰性重臂后的 deadline
 * 恒为 lastAt+330s，结构性早于隧道的 lastAt+360s——保活停发后仍是内核看门狗
 * 先触发、重发链路不被隧道 idle 抢跑。
 */
export const TUNNEL_IDLE_TIMEOUT_MS = SERVER_ALIGNED_TIMEOUT_MS + 30_000

/**
 * LOOM_REMOTE 会话的流式窗口默认值（TTFB / 流空闲共用）。
 * CCR 容器有 ~5min idle-kill：客户端窗口必须显著小于它，让挂死后端表现为
 * 干净的 APIConnectionTimeoutError / watchdog abort 而不是容器 SIGKILL
 * （unexpected exit）。与非流式回落的 remote 120s 分支同一不变式
 * （claude.ts getNonstreamingFallbackTimeoutMs）——330s 默认在 remote 下
 * 会反超容器 kill 窗（review 2026-07-28 CONFIRMED），故 remote 单独收窄。
 */
export const REMOTE_STREAM_TIMEOUT_MS = 120_000

export const DEFAULT_STREAM_TTFB_TIMEOUT_MS = SERVER_ALIGNED_TIMEOUT_MS
/** 流空闲看门狗默认值（getStreamIdleTimeoutMs 缺省回落）。宿主不再注入具体值
 *  （2026-07-28 review 后收缩：注入会盖掉用户 export 的回滚 env），内核默认是
 *  唯一取值点，host-spawn-env-parity.test.ts 钉「三宿主均不硬编码注入」。 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = SERVER_ALIGNED_TIMEOUT_MS
/** 看门狗重发预算：窗口 90s→330s 后每次重发的最坏代价同步变大，默认从 2 降 1
 *  （2026-07-28 spec §5.2）；env 逃生口语义不变。 */
export const DEFAULT_STREAM_WATCHDOG_MAX_RETRIES = 1
/**
 * 瞬态隧道服务错误（-32051 / -32603）的**独立**流式重发预算
 * （沿用历史 gateway 命名；2026-08-01 会话 acdbaa21 事故）。
 *
 * 为什么不与 watchdog 共用：两类失败的重发成本差三个数量级。gateway error 重发失败
 * 当场就返回（现场实测 455 / 605 / 642 / 833ms），而看门狗停推的重发最坏要再赔一个
 * 完整的 330s 窗口 —— DEFAULT_STREAM_WATCHDOG_MAX_RETRIES=1 正是按后者的代价定的。
 * 共用一个名额的实际后果：一次廉价的 gateway 重发把昂贵失败的唯一保险丝烧掉，重发
 * 出去的那条流随后 330s 零帧、看门狗触发时预算已是 0 → 直落非流式 → 330s 超时 +
 * 297s 重试 = 629s 白等（正是本类修复要避开的路径，只是被推后了一步）。
 *
 * 取 3：网关成片抖动时最坏多花 ~2.4s 才回落，代价可忽略；显式 0 退回「gateway error
 * 直落非流式」，与 watchdog 预算同款逃生口语义。
 */
export const DEFAULT_STREAM_GATEWAY_MAX_RETRIES = 3

/**
 * 隧道零内容流（EmptyStreamError）的**第三本独立**流式重发预算（2026-08-06 会话 e840dca1）。
 *
 * 为什么既不能借 gateway 那本、也不能借 watchdog 那本：
 * - 借 gateway 的 3 次：本类已知存在确定性成因（服务端过滤掉上游推理块，见
 *   llmTunnel/emptyStream.ts 模块头），明知确定性还赔三遍；
 * - 借 watchdog 的 1 次：**这正是 DEFAULT_STREAM_GATEWAY_MAX_RETRIES 那段注释描述的
 *   acdbaa21 形态**。零内容是廉价快失败（现场 15.7s），花掉 watchdog 名额后，同一条逻辑
 *   请求里随后真正的停推就只剩 retriesLeft=0 → 直落非流式 → 再赔一个完整生成窗口。
 *   「廉价失败不得烧掉昂贵失败的保险丝」这条不变式对第三类同样成立。
 *
 * 取 1：重发只买「这次到底是不是瞬态（模型这次采样出不出 text）」这一个判据，代价最坏
 * 一个 watchdog 窗口。显式 0 退回「零内容直落非流式回落」，与另两本同款逃生口语义。
 */
export const DEFAULT_STREAM_EMPTY_MAX_RETRIES = 1

/**
 * 流式输出重复死循环（StreamRepetitionError）的**第四本独立**流式重发预算（2026-10-19 Issue #1778）。
 *
 * 为什么独立：
 * - 默认检查主对话中的持续重复，检测延迟取决于字符阈值、流速和分块；重发一次流式验证能否恢复。
 * - 若重发后仍然复现（预算耗尽），不回落无法逐块检测的非流式请求。
 *   上层 query.ts 直接报告错误，保留正常压缩策略，不因复读另启恢复预算。
 */
export const DEFAULT_STREAM_REPETITION_MAX_RETRIES = 1

/**
 * 「这次 gateway 失败算廉价失败」的耗时上界（codex R2 P1）。
 *
 * -32051 有两种成本截然不同的 reason：`gateway_unreachable` 当场返回（现场实测
 * 455/605/642/833ms），`upstream_timeout` 要熬满服务端 ~300s 容忍度才判负。上面那本
 * 预算是按前者定的，套到后者身上就是「再等三个完整超时窗口」——与它自己的成本假设正相反。
 *
 * 判据用**本次尝试实际耗时**而不是 reason：reason 活不过 SSE error 帧 → SDK APIError
 * 这道边界（只有 type 与 message 过得去），而耗时是客户端自己量的，任何包装形态下都在。
 * 30s 的取法：远高于实测快失败（<1s，含一次慢握手也够），远低于服务端 300s 容忍度。
 */
export const GATEWAY_FAST_FAILURE_MS = 30_000

/**
 * 整串必须是十进制整数才接受（codex 第 5 轮 P2）。
 *
 * `parseInt` 是**前缀**解析：'0.5' → 0、'0ms' → 0、'0x10' → 0、'1e5' → 1。畸形配置
 * 因此会静默变成一个「合法但危险」的值，而不是回落默认：
 *   - `LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS=0.5` → 0 = 不设限 ⇒ 无限挂起路径复活
 *   - `LOOM_STREAM_IDLE_TIMEOUT_MS=1e5` → 1ms 窗口 ⇒ 每个流建立即被掐
 * 后者与 2026-07-28 review 修过的「'-1' 穿透成即时触发窗口」是同一根因，当时只堵了
 * 负数没堵畸形后缀。运行时边界的解析失败一律回落最保守分支（默认值），不放行。
 */
const DECIMAL_INT_RE = /^[+-]?\d+$/

function parsePositiveIntEnv(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!DECIMAL_INT_RE.test(trimmed)) return undefined
  const n = parseInt(trimmed, 10)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * Same as parsePositiveIntEnv but 0 is a meaningful value, not a rejection —
 * used where "0 = feature off" is part of the contract.
 */
function parseNonNegativeIntEnv(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  // 同 parsePositiveIntEnv 的整串校验：这里的 "0 = feature off" 语义让前缀解析更危险
  // ——'0.5' 会静默变成「关掉预算 / 关掉重发」，而用户写的明明是个非零值
  if (!DECIMAL_INT_RE.test(trimmed)) return undefined
  const n = parseInt(trimmed, 10)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

/**
 * API_TIMEOUT_MS when explicitly set to a valid positive integer, else
 * undefined. Single parse for the three consumers (SDK client default,
 * non-streaming fallback, streaming TTFB) — they previously had three
 * diverging copies (NaN passed through to the SDK / negatives accepted).
 */
export function getExplicitApiTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  return parsePositiveIntEnv(env.API_TIMEOUT_MS)
}

/**
 * Per-attempt time-to-first-byte (response headers) timeout for the main
 * streaming request, in milliseconds. Specific-wins fallback chain:
 *
 *   API_STREAM_TTFB_TIMEOUT_MS ?? API_TIMEOUT_MS (explicit) ?? (remote ? 120s : 330s)
 *
 * An explicit API_TIMEOUT_MS keeps working as the historical escape hatch
 * for slow gateways (it loosens TTFB too). 默认值取 SERVER_ALIGNED_TIMEOUT_MS：
 * 老路网关拿到上游响应头才 flush 客户端头，头延迟实测可达 173s，旧 180s
 * 默认余量仅 7s。Remote（CCR）取 REMOTE_STREAM_TIMEOUT_MS 见其注释。
 * The per-request timeout overrides the SDK client-level default, so no
 * ceiling clamp applies.
 */
export function getStreamingTtfbTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    parsePositiveIntEnv(env.API_STREAM_TTFB_TIMEOUT_MS) ??
    getExplicitApiTimeoutMs(env) ??
    (isEnvTruthy(env.LOOM_REMOTE)
      ? REMOTE_STREAM_TIMEOUT_MS
      : DEFAULT_STREAM_TTFB_TIMEOUT_MS)
  )
}

/**
 * 流空闲看门狗窗口，in milliseconds. Specific-wins fallback chain:
 *
 *   LOOM_STREAM_IDLE_TIMEOUT_MS ?? (remote ? 120s : 330s)
 *
 * 经 parsePositiveIntEnv 硬化：负数 / NaN / 空串一律回落默认——此前 claude.ts
 * 的裸 `parseInt(...) ||` 会让 "-1" 穿透成即时触发窗口（每个流建立即被掐，
 * review 2026-07-28 CONFIRMED）。"0" 回落默认而非关闭：关闭语义只走
 * isStreamWatchdogEnabled（LOOM_ENABLE_STREAM_WATCHDOG）。
 * 注意本 env 不吃 API_TIMEOUT_MS 总闸门：idle 是 chunk 间隔预算，与
 * 「整请求等多久」语义不同，历史上也从未挂在总闸门下。
 */
export function getStreamIdleTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    parsePositiveIntEnv(env.LOOM_STREAM_IDLE_TIMEOUT_MS) ??
    (isEnvTruthy(env.LOOM_REMOTE)
      ? REMOTE_STREAM_TIMEOUT_MS
      : DEFAULT_STREAM_IDLE_TIMEOUT_MS)
  )
}

/**
 * How many times a watchdog-aborted stream may be re-sent AS A STREAM before
 * falling back to non-streaming.
 *
 *   LOOM_STREAM_WATCHDOG_MAX_RETRIES ?? 1
 *
 * The watchdog fires on "stream established, then the server stopped pushing
 * frames without a closing frame". Falling straight back to non-streaming
 * there is a poor trade: same backend that just dropped the request, and
 * non-streaming cannot return anything until generation finishes (its 330s
 * timeout also only bounds response headers, not the body). Re-sending the
 * stream gives an independent shot with incremental output. 2026-07-28 起两窗
 * 同为 330s，原「90s vs 300s 不对称」论据失效，重发的剩余价值 = 流式可中途出
 * 字 + 独立连接机会，代价 = 每次最坏再等一个看门狗窗口（故预算降为 1）。
 *
 * Explicit 0 disables re-sending (watchdog falls back to non-streaming
 * immediately — the pre-2026-07-27 behavior) and is the escape hatch if
 * re-sending ever proves worse on some backend. Invalid values (negative,
 * NaN, empty) fall to the default rather than silently disabling.
 */
export function getStreamWatchdogMaxRetries(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    parseNonNegativeIntEnv(env.LOOM_STREAM_WATCHDOG_MAX_RETRIES) ??
    DEFAULT_STREAM_WATCHDOG_MAX_RETRIES
  )
}

/**
 * 瞬态隧道服务错误的重发预算（`LOOM_STREAM_GATEWAY_MAX_RETRIES ?? 3`，env 名保留历史兼容）。解析口径与
 * getStreamWatchdogMaxRetries 完全一致：显式 0 = 关掉重发（直落非流式），
 * 畸形值（负数 / NaN / 空串 / '0.5'）回落默认而非静默关掉。
 *
 * ⚠️ 未显式配置本变量时继承 `LOOM_STREAM_WATCHDOG_MAX_RETRIES=0`（codex R2 P2）：
 * 拆预算之前两类失败共用那一本，设 0 的用户是**同时**关掉了 gateway 的重发；拆完若
 * 无条件用默认 3，等于把他显式关掉的东西悄悄放开，还多发三次流式请求。逃生口不得被
 * 重构静默失效——显式配置新变量时以新变量为准（含在老变量为 0 时显式打开）。
 */
export function getStreamGatewayMaxRetries(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const explicit = parseNonNegativeIntEnv(env.LOOM_STREAM_GATEWAY_MAX_RETRIES)
  if (explicit !== undefined) return explicit
  if (parseNonNegativeIntEnv(env.LOOM_STREAM_WATCHDOG_MAX_RETRIES) === 0) {
    return 0
  }
  return DEFAULT_STREAM_GATEWAY_MAX_RETRIES
}

/**
 * 零内容流的重发预算（`LOOM_STREAM_EMPTY_MAX_RETRIES ?? 1`）。解析口径与另两本完全一致：
 * 显式 0 = 关掉重发，畸形值回落默认而非静默关掉。
 *
 * ⚠️ 未显式配置本变量时继承 `LOOM_STREAM_WATCHDOG_MAX_RETRIES=0`（与
 * getStreamGatewayMaxRetries 同一条理由）：设 0 的用户表达的是「别再替我重发流式」，拆出
 * 第三本预算不得把他关掉的东西悄悄放开。这条继承同时保住了老逃生口的**文档语义**——
 * getStreamWatchdogMaxRetries 的 doc 写的是「显式 0 = 直落非流式回落」，故 claude.ts 的
 * 「零内容不回落非流式」出口也必须以本函数 > 0 为前提（见那里的 disableFallback）。
 */
export function getStreamEmptyMaxRetries(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const explicit = parseNonNegativeIntEnv(env.LOOM_STREAM_EMPTY_MAX_RETRIES)
  if (explicit !== undefined) return explicit
  if (parseNonNegativeIntEnv(env.LOOM_STREAM_WATCHDOG_MAX_RETRIES) === 0) {
    return 0
  }
  return DEFAULT_STREAM_EMPTY_MAX_RETRIES
}

/**
 * 流式重复死循环的重发预算（`LOOM_STREAM_REPETITION_MAX_RETRIES ?? 1`）。
 * 未显式配置时继承 `LOOM_STREAM_WATCHDOG_MAX_RETRIES=0` 逃生口。
 */
export function getStreamRepetitionMaxRetries(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const explicit = parseNonNegativeIntEnv(
    env.LOOM_STREAM_REPETITION_MAX_RETRIES,
  )
  if (explicit !== undefined) return explicit
  if (parseNonNegativeIntEnv(env.LOOM_STREAM_WATCHDOG_MAX_RETRIES) === 0) {
    return 0
  }
  return DEFAULT_STREAM_REPETITION_MAX_RETRIES
}

/**
 * 本次流式失败该花哪个预算 —— 与 shouldRetryStreamAfterWatchdog 配对使用：
 * 先挑预算，再判能不能重发，最后**只**递减挑中的那个（调用点 claude.ts）。
 *
 * 四本预算互不相扣，判据按「贵的优先」自上而下：
 * - 只要命中 watchdog / truncated，或 gateway 慢失败，一律走最贵的 watchdog 预算
 *   （fail-safe：别拿廉价预算买一次最坏 330s 的重发；`elapsedMs` 不是有限数时同样按贵的算）；
 * - 纯瞬态隧道服务错误（-32051 / -32603）**且**失败得快 → gateway 预算
 *   （历史命名，3 次，重发廉价且命中率高）；
 * - 纯 empty → **它自己那本**（DEFAULT_STREAM_EMPTY_MAX_RETRIES）。⚠️ 别退回「让 empty 借
 *   watchdog 那本」：零内容是廉价快失败（现场 15.7s），花掉 watchdog 名额后同一条逻辑请求里
 *   随后真正的停推就只剩 0 次可用 → 直落非流式，正是 2026-08-01 拆 gateway 预算时治的
 *   acdbaa21 形态（见 DEFAULT_STREAM_GATEWAY_MAX_RETRIES 注释）。
 * - 纯 repetition → **它自己那本**（DEFAULT_STREAM_REPETITION_MAX_RETRIES）。
 * - 全没命中时返回 watchdog 预算：该情形下 shouldRetryStreamAfterWatchdog 恒 false，
 *   取哪个都不重发，返回值只是不做无意义的分支。
 */
export function pickStreamRetryBudget(input: {
  streamIdleAborted: boolean
  streamTruncated?: boolean
  /** 瞬态隧道服务错误（-32051 / -32603；字段名保留历史兼容） */
  streamGatewayError?: boolean
  /** 隧道判定的「干净收口但零内容」——独立预算，见本函数 doc 与 DEFAULT_STREAM_EMPTY_MAX_RETRIES */
  streamEmptyStream?: boolean
  /** 客户端实时判定的流式重复死循环——独立预算，见 DEFAULT_STREAM_REPETITION_MAX_RETRIES */
  streamRepetition?: boolean
  /** 本次失败尝试的实际耗时（调用点 `Date.now() - start`），分辨廉价 / 昂贵失败用 */
  elapsedMs: number
  watchdogRetriesLeft: number
  gatewayRetriesLeft: number
  emptyRetriesLeft?: number
  repetitionRetriesLeft?: number
}): {
  kind: 'watchdog' | 'gateway' | 'empty' | 'repetition'
  retriesLeft: number
} {
  const failedFast =
    Number.isFinite(input.elapsedMs) && input.elapsedMs <= GATEWAY_FAST_FAILURE_MS
  const expensive = input.streamIdleAborted || input.streamTruncated === true
  const gatewayOnly =
    input.streamGatewayError === true && !expensive && failedFast
  if (gatewayOnly) {
    return { kind: 'gateway', retriesLeft: input.gatewayRetriesLeft }
  }
  const emptyOnly =
    input.streamEmptyStream === true &&
    !expensive &&
    input.streamGatewayError !== true
  if (emptyOnly) {
    return { kind: 'empty', retriesLeft: input.emptyRetriesLeft ?? 0 }
  }
  const repetitionOnly =
    input.streamRepetition === true &&
    !expensive &&
    input.streamGatewayError !== true &&
    input.streamEmptyStream !== true
  if (repetitionOnly) {
    return {
      kind: 'repetition',
      retriesLeft: input.repetitionRetriesLeft ?? 0,
    }
  }
  return { kind: 'watchdog', retriesLeft: input.watchdogRetriesLeft }
}

/**
 * Whether a failed streaming attempt should be re-sent AS A STREAM rather than
 * falling back to non-streaming. All three conditions are load-bearing:
 *
 * - `streamIdleAborted` / `streamTruncated` / `streamGatewayError` / `streamEmptyStream` / `streamRepetition`:
 *   六种「流式交付失败」的表面形态 —— 空闲超时被看门狗掐断；服务端干净关流但从未发
 *   终结帧（隧道 TruncatedStreamError，2026-07-30 事故形态）；服务端以 -32051 判负
 *   （隧道网关不可达 / 上游超时，2026-08-01 事故形态）；服务端以 -32603 判负；
 *   服务端干净收口但一个内容帧都没给（隧道 EmptyStreamError，2026-08-06 事故形态）；
 *   模型生成陷入重复死循环被客户端实时掐断（StreamRepetitionError，2026-10-19 Issue #1778）。
 *   同一处置：重发流式 —— 重发买得到一次独立机会，而回落非流式要等**完整生成**才有首字节
 *   （实测 20000 output tokens 需 529s，而非流式窗口只有 330s ⇒ 必然超时）。
 *
 *   ⚠️ 前四类是「瞬态故障」，empty 与 repetition 则可能持续复现，故各自只默认重发 1 次。
 *   repetition 预算为零或耗尽都直接失败，不回落非流式，也不通过压缩重置预算；
 *   empty 保留原有的零预算回落语义。
 *
 *   ⚠️ 别把 SDK 层的 zero events 并进来（此前这里写的是「zero events 不属此类，重发买不到
 *   东西」，2026-08-06 归错类的根源）。两者判据本就不同，别互相顶替：
 *   - SDK 层那条（claude.ts 的 `!partialMessage || (newMessages.length === 0 && !stopReason)`
 *     → tengu_stream_no_events）带 `!stopReason` 合取项，即「零内容但有 stop_reason」被它当
 *     **合法空回复**放行 —— structured output 轮次（模型上一轮调 StructuredOutput 工具、这轮
 *     以 end_turn 收尾）就是这个真实形态。它命中的是「非 SSE body / 流断在收尾前」，仍走
 *     非流式回落，不归本函数管。
 *   - 隧道的 streamEmptyStream 不看 finish_reason：**有** finish_reason 的零内容同样 fail-closed。
 *     严格度差异是有意的 —— 它面对的服务端已知会丢内容（见 emptyStream.ts 模块头），而 SDK
 *     那条面对的是不会丢内容的官方 API。
 * - `retriesLeft > 0`: budget from pickStreamRetryBudget（四本之一）. At 0 the
 *   caller falls back to non-streaming (or throws when disableFallback is active).
 * - `!signalAborted`: the user pressed ESC while the watchdog was firing.
 *   Re-sending would resurrect a turn they just cancelled.
 */
export function shouldRetryStreamAfterWatchdog(input: {
  streamIdleAborted: boolean
  /** 隧道判定的「有内容但无终结帧」——与 streamIdleAborted 同权，缺省 false 保持既有调用点语义 */
  streamTruncated?: boolean
  /** 隧道判定的瞬态服务错误（-32051 / -32603；字段名保留历史兼容）——同权，缺省 false */
  streamGatewayError?: boolean
  /** 隧道判定的「干净收口但零内容」——同权进重发，但预算与耗尽后的处置更保守（见本函数 doc） */
  streamEmptyStream?: boolean
  /** 客户端实时判定的流式重复死循环——同权进流式重发，耗尽后不回落非流式 */
  streamRepetition?: boolean
  retriesLeft: number
  signalAborted: boolean
}): boolean {
  return (
    (input.streamIdleAborted ||
      input.streamTruncated === true ||
      input.streamGatewayError === true ||
      input.streamEmptyStream === true ||
      input.streamRepetition === true) &&
    input.retriesLeft > 0 &&
    !input.signalAborted
  )
}

/**
 * 流事件是否算「生成信号」（模型已开始出字）——仅用于看门狗触发时的诊断分型
 * （phase: first_content / mid_stream），不影响看门狗行为本身。
 *
 * message_start 不算：网关可在读到上游首字节前就合成它（adeworker
 * _stream_openai_to_anthropic 在读上游首行前 yield 合成 message_start，usage 全 0），
 * 拿它当信号会让「模型还没出字」被误分型为 mid_stream。ping 帧被 SDK 吞掉，
 * 天然不进事件循环。
 */
export function isGenerationSignalEvent(eventType: string): boolean {
  return eventType.startsWith('content_block_') || eventType === 'message_delta'
}

/**
 * LOOM_ENABLE_STREAM_WATCHDOG is opt-out (default on): hosts inject "1"
 * today, but a host that forgets the env (or a bare binary run) must not
 * silently lose the only guard against established-stream stalls. Explicit
 * 0/false/no/off disables; any other value (including legacy "1") enables.
 * Note: LOOM_STREAM_IDLE_TIMEOUT_MS=0 does NOT disable — it falls back to
 * the default (getStreamIdleTimeoutMs, 330s / remote 120s); disabling goes
 * through this gate only.
 */
export function isStreamWatchdogEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return !isEnvDefinedFalsy(env.LOOM_ENABLE_STREAM_WATCHDOG)
}

/**
 * 看门狗到期时刻的传输层活动检查（spec 2026-07-29-stream-keepalive-transport-activity
 * §4.2）：窗口内有活动返回应重臂的剩余毫秒数，否则 null（走既有真超时逻辑）。
 *
 * 语义要点：
 * - lastAt undefined = 本请求从未有传输层记录（SSE 直连 / 回退 inner / 非流式）
 *   ——恒 null，看门狗行为逐字节保持现状（不变式 3）。
 * - deadline 恒为 lastAt + windowMs：lastAt 停更（服务端保活停发 = 真悬挂）后
 *   重臂回路有限步收敛到真超时，「重臂」不会续命（不变式 1）。
 * - clamp 到 windowMs：时钟回拨让 silentMs 为负时单次顺延仍有界。
 */
export function transportDeferralMs(
  lastAt: number | undefined,
  nowMs: number,
  windowMs: number,
): number | null {
  if (lastAt === undefined) return null
  const silentMs = nowMs - lastAt
  if (silentMs >= windowMs) return null
  return Math.min(windowMs, windowMs - silentMs)
}

/**
 * 顺延总预算默认值（spec docs/specs/2026-07-31-stream-keepalive-deferral-budget-design.md §2.3）。
 *
 * 只有顺延判据、没有预算时，一个「持续发保活帧但永不产内容」的服务端可以让客户端
 * 无限挂起（onIdleExpiry 每次都重臂，直到用户 ESC）。这不是假想：adeworker
 * llm_call_engine 的 index_buffered 一旦置位就在整个 _stream_call 生命周期内不再清空，
 * 上游只要还在吐 chunk（哪怕是不收敛的 arguments）保活就一直发。
 *
 * 20min 的取值依据：正常长 tool_call 生成的「无内容推进」时长远低于此（服务端链条
 * 自身 300s 就会先超时并回可解释错误），而真实空转会稳定越界。
 */
export const DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS = 1_200_000

/**
 * 顺延总预算，in milliseconds：
 *
 *   LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS ?? 20min
 *
 * "0" = 不设限（回到 2026-07-29 的无预算行为），是免发版逃生口——故用
 * parseNonNegativeIntEnv 而非 parsePositiveIntEnv。负数 / NaN / 空串回落默认。
 */
export function getTransportDeferralBudgetMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    parseNonNegativeIntEnv(env.LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS) ??
    DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS
  )
}

/**
 * 顺延预算闸门 + 重臂量钳制（spec 2026-07-31 §2.3）：把本次重臂延迟收进剩余预算内，
 * 预算已耗尽则返回 null（调用方走真超时）。
 *
 * 判据取 lastContentAt 而非 lastFrameAt 是本闸门的全部意义（同 spec §2.4 不变式 1）：
 * 后者被保活帧刷新，拿它判等于让保活帧自己给自己续命，闸门恒不触发。
 *
 * ⚠️ 钳制不可省（codex 第 1 轮 P1）：只判耗尽、按完整 windowMs 重臂的话，超时实际发生在
 * 「预算 + 最多一个窗口」处——默认 330s 窗口下超出最多 330s，而把 LOOM_STREAM_IDLE_TIMEOUT_MS
 * 合法调大到 1h 时，纯保活流会挂满 1h，「预算封顶」形同虚设。钳到剩余预算后，
 * 最坏收敛点恒为 lastContentAt + budgetMs。
 *
 * budgetMs <= 0 表示不设限（env 逃生口语义），此时原样返回 deferMs。
 */
export function clampDeferralToBudget(
  deferMs: number,
  lastContentAt: number,
  nowMs: number,
  budgetMs: number,
): number | null {
  if (budgetMs <= 0) return deferMs
  const remaining = budgetMs - (nowMs - lastContentAt)
  if (remaining <= 0) return null
  return Math.min(deferMs, remaining)
}

/**
 * 空闲 deadline 的三态结果（消费方按 kind 各自解释，避免 null 的多义性）。
 */
export type IdleDeadline =
  /** 非隧道路径 / 首帧未到：registry 无条目，调用方按原窗口处理 */
  | { kind: 'untracked' }
  /** 帧窗口或内容预算已到期：调用方立即走真超时 */
  | { kind: 'expired' }
  /** 还需再等 ms 毫秒 */
  | { kind: 'defer'; ms: number }

/**
 * 空闲 deadline = `min(lastFrameAt + windowMs, lastContentAt + budgetMs)`，统一算一处。
 *
 * ⚠️ 两个 arm 点（`resetStreamIdleTimer` 的初始 arm、`onIdleExpiry` 的到期重臂）必须
 * 走本函数。分开各写一遍已经踩过两次：codex R2 P1（初始 arm 漏钳预算，窗口 > 预算时
 * 预算不封顶）、R4 P2（初始 arm 漏扣自 lastFrameAt 起已过的静默，长暂停恢复后多等一个
 * 完整窗口）。同一条式子只留一个实现。
 */
export function resolveIdleDeadline(
  activity: { lastFrameAt: number; lastContentAt: number } | undefined,
  nowMs: number,
  windowMs: number,
  budgetMs: number,
): IdleDeadline {
  if (!activity) return { kind: 'untracked' }
  const frameWindowLeft = transportDeferralMs(activity.lastFrameAt, nowMs, windowMs)
  if (frameWindowLeft === null) return { kind: 'expired' }
  const clamped = clampDeferralToBudget(
    frameWindowLeft,
    activity.lastContentAt,
    nowMs,
    budgetMs,
  )
  if (clamped === null) return { kind: 'expired' }
  return { kind: 'defer', ms: clamped }
}

/**
 * 传输层活动检查开关，opt-out 默认开（与 isStreamWatchdogEnabled 同款语义）。
 * 显式 0/false/no/off 关闭 ⇒ claude.ts 到期检查整段跳过、行为回到现状；
 * registry 写入无害保留（无读取方即无语义）。
 */
export function isStreamTransportCheckEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return !isEnvDefinedFalsy(env.LOOM_ENABLE_STREAM_TRANSPORT_CHECK)
}
