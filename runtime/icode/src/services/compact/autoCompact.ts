import { feature } from 'bun:bundle'
import { matchContextLengthMessage } from '../../../../../src/errors.js'
import { markPostCompaction } from 'src/bootstrap/state.js'
import { getSdkBetas } from '../../bootstrap/state.js'
import { currentThreadId } from '../../bootstrap/threadContext.js'
import { getDirectProviderThreadState, isDirectProviderMode } from '../../cli/directProviderState.js'
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolUseContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'
import { getGlobalConfig } from '../../utils/config.js'
import { getContextWindowForModel } from '../../utils/context.js'
import { logForDebugging } from '../../utils/debug.js'
import { isAppServerDaemon, isEnvTruthy, isPrintMode } from '../../utils/envUtils.js'
import { enqueueSdkEvent } from '../../utils/sdkEventQueue.js'
import { hasExactErrorMessage } from '../../utils/errors.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { logError } from '../../utils/log.js'
import { findLastCompactBoundaryIndex } from '../../utils/messages.js'
import {
  getInputTokenCountFromUsage,
  getTokenCountFromUsage,
  getTokenUsage,
  inputTokenCountFromLastAPIResponse,
  tokenCountWithEstimation,
} from '../../utils/tokens.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'
import { getMaxOutputTokensForModel } from '../api/claude.js'
import { fileDocumentUsageFingerprint, prepareFileDocumentReferences } from '../api/fileDocumentReferences.js'
import { notifyCompaction } from '../api/promptCacheBreakDetection.js'
import { setLastSummarizedMessageId } from '../SessionMemory/sessionMemoryUtils.js'
import { roughTokenCountEstimationForMessages } from '../tokenEstimation.js'
import {
  type CompactionResult,
  compactConversation,
  ERROR_MESSAGE_USER_ABORT,
  type RecompactionInfo,
} from './compact.js'
import { runPostCompactCleanup } from './postCompactCleanup.js'
import { trySessionMemoryCompaction } from './sessionMemoryCompact.js'

// Reserve this many tokens for output during compaction
// Based on p99.99 of compact summary output being 17,387 tokens.
const MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20_000

// Returns the context window size minus the max output tokens for the model
export function getEffectiveContextWindowSize(model: string): number {
  const reservedTokensForSummary = Math.min(
    getMaxOutputTokensForModel(model),
    MAX_OUTPUT_TOKENS_FOR_SUMMARY,
  )
  let contextWindow = getContextWindowForModel(model, getSdkBetas())

  const autoCompactWindow = process.env.LOOM_AUTO_COMPACT_WINDOW
  if (autoCompactWindow) {
    const parsed = parseInt(autoCompactWindow, 10)
    if (!isNaN(parsed) && parsed > 0) {
      contextWindow = Math.min(contextWindow, parsed)
    }
  }

  return contextWindow - reservedTokensForSummary
}

export type AutoCompactTrackingState = {
  compacted: boolean
  turnCounter: number
  // Unique ID per turn
  turnId: string
  // Consecutive autocompact failures. Reset on success.
  // Used as a circuit breaker to stop retrying when the context is
  // irrecoverably over the limit (e.g., prompt_too_long).
  consecutiveFailures?: number
}

export const AUTOCOMPACT_BUFFER_TOKENS = 13_000
export const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
export const ERROR_THRESHOLD_BUFFER_TOKENS = 20_000
export const MANUAL_COMPACT_BUFFER_TOKENS = 3_000

// LBS / openai-compatible 代理不返回 usage.input_tokens 时，tokenCountWithEstimation
// 走 roughTokenCountEstimationForMessages 兜底。这种模式下把 buffer 放大，让
// autocompact 在估算值更小时就触发，避免真实 token 数已接近上限但估算值还远低于阈值。
//
// ⚠️ **这个数值当初是按「中文场景估算偏低 2-3×」定的，而那条偏差已经在
// `roughTokenCountEstimation` 上治掉了**（除数名为 bytesPerToken、被除数却是
// `content.length`，改成 `Buffer.byteLength` 后中文不再低估；见 tokenEstimation.ts）。
// 也就是说 80k 里为「语言系数」留的那部分现在是**双重计数**：中文会话在真实约
// eff−80k token 处就触发 autocompact，而不是设计意图的「接近上限」。
//
// 本 MR **有意不动这个数**：残留的低估还有一份真实来源（估算只数 messages，不含
// system prompt / tool 定义），量级需要在真实 LBS 通道上实测才知道；而误差方向是
// fail-safe（压得太早只是多花几次 compact，压得太晚就是本 MR 在治的那场事故）。
// 重新校准要拿实测数据，不是换一个 magic number。见 spec 未闭环项 M。
export const ESTIMATION_FALLBACK_BUFFER_TOKENS = 80_000

// fallback 阈值的比例下限。固定减 80k 是按 ~200k 窗口设计的；ADE 注入的小窗口
// （LOOM_MAX_CONTEXT_TOKENS ≤ ~100k）会把 effectiveWindow − 80k 算成
// 接近 0 甚至负数，shouldAutoCompact 恒为 true → 每轮都跑一次完整 compact
// 调用且永不收敛（compact 成功不计入失败熔断）。下限取 effectiveWindow / 3：
// 估算偏低 2-3× 的设计意图改用比例表达——估算值到 1/3 时真实值约已达窗口上限。
// ⚠️ 与 ESTIMATION_FALLBACK_BUFFER_TOKENS 同一条注意事项：那个「2-3×」的前提已经
// 被 tokenEstimation.ts 的字节口径修复消掉，本常量同样偏保守、待实测校准（spec 未闭环
// 项 M）。调参时两个比例常量（本常量 + AUTOCOMPACT_BASE_MIN_THRESHOLD_RATIO）一起核。
// 2026-06-12 线上实锤：85k 窗口 + usage 全 0 的 glm 模型死循环，每轮多付 40-90s。
export const ESTIMATION_FALLBACK_MIN_THRESHOLD_RATIO = 1 / 3

// base 阈值（usage 正常路径）的比例下限，防 eff − 13k 在 ≤ ~26k 窗口算成 ≤0。
// base 语义是"接近窗口才压缩"，比 fallback 的 1/3 晚触发。
export const AUTOCOMPACT_BASE_MIN_THRESHOLD_RATIO = 1 / 2

// 窗口配置不自洽（effectiveWindow ≤ 0）时的"autocompact 已禁用"哨兵。
// 仅限阈值函数内部与消费方判等使用，不得进入 wire 格式：token_usage emit
// 处归一为 0（webview ContextMeter 对 ≤0 显示不可用占位），analyzeContext 按判等跳过
// Reserved 类目。
export const AUTOCOMPACT_DISABLED_THRESHOLD = Number.MAX_SAFE_INTEGER

/**
 * 最近一次 API response 的 usage 输入侧（input + cache，不含 output）为 0 =
 * LBS / openai-compatible 代理不返回 input_tokens 的特征。这种模式下
 * tokenCountWithEstimation 走完整 messages estimate。
 *
 * 判据只看输入侧：GLM 类代理会给 {input:0, cache:0, output:>0}，若用「总 token
 * （含 output）」会被非 0 的 output 掩盖 → 误判为非 fallback、阈值不加宽（与
 * tokenCountWithEstimation 的兜底判据是同一根因的同构面）。
 */
export function isTokenCountEstimationFallback(
  messages: readonly Message[],
): boolean {
  return inputTokenCountFromLastAPIResponse(messages) === 0
}

/**
 * fallback 模式下放大 buffer，让阈值变小，提前触发 autocompact 抵消估算偏差。
 */
export function getAutoCompactThresholdForMessages(
  messages: readonly Message[],
  model: string,
): number {
  const baseThreshold = getAutoCompactThreshold(model)
  if (isTokenCountEstimationFallback(messages)) {
    const effectiveWindow = getEffectiveContextWindowSize(model)
    if (effectiveWindow <= 0) {
      // 窗口配置不自洽（contextWindow ≤ 摘要预留），见 getAutoCompactThreshold 同款守卫
      return baseThreshold
    }
    // 比例下限防小窗口算出 ≤0 的阈值（见 ESTIMATION_FALLBACK_MIN_THRESHOLD_RATIO）
    const fallbackThreshold = Math.max(
      effectiveWindow - ESTIMATION_FALLBACK_BUFFER_TOKENS,
      Math.floor(effectiveWindow * ESTIMATION_FALLBACK_MIN_THRESHOLD_RATIO),
    )
    return Math.min(baseThreshold, fallbackThreshold)
  }
  return baseThreshold
}

export type TokenUsageSnapshot = {
  sessionId: string
  current: number
  threshold: number
  warning?: 'approaching' | 'critical'
  model: string
}

export function buildTokenUsageSnapshot(
  messages: readonly Message[],
  model: string,
  sessionId: string,
): TokenUsageSnapshot {
  const tokenUsage = tokenCountWithEstimation(messages)
  const threshold = getAutoCompactThresholdForMessages(messages, model)

  const warning =
    tokenUsage >= threshold * 0.95
      ? 'critical'
      : tokenUsage >= threshold * 0.85
        ? 'approaching'
        : undefined

  // 禁用哨兵不进 wire/SDK 格式：归一为 0，三宿主共享的 ContextMeter 对 ≤0
  // 显示不可用状态，避免 IntelliJ/VS 渲染 current/MAX_SAFE_INTEGER ≈ 0% 的假象
  const emittedThreshold =
    threshold === AUTOCOMPACT_DISABLED_THRESHOLD ? 0 : threshold

  return {
    sessionId,
    current: tokenUsage,
    threshold: emittedThreshold,
    ...(warning && { warning }),
    model,
  }
}

/**
 * token_usage 帧语义标记：
 * - pre_call：即将发起一次 model call（timing 类消费方可作为 ModelCall 起点信号）
 * - turn_end：turn 末 / compact 后的纯 context 快照，后面不跟 model call——
 *   消费方只能更新 context snapshot，绝不能开启新 ModelCall（否则每轮末尾多一条
 *   totalMs≈0/outputChars=0 的幽灵 ModelCall，被 result 立即关闭，污染 timing 统计）
 * 旧 binary 不带 phase：消费方按 pre_call 处理（即旧行为，向后兼容）。
 */
export type TokenUsagePhase = 'pre_call' | 'post_compact' | 'turn_end'

/**
 * wire 格式的扁平 token_usage 帧（顶层 current/threshold）。
 * SDK messageNormalizer 与 AppServerNormalizer 都只读顶层字段——嵌套 {type,data}
 * 会被归一成 current=0/threshold=0（compact 分支曾实锤过一次该形状 bug）。
 * 所有发帧点（pre-call stdout 直写 / QueryEngine compact 分支与 turn 末 /
 * daemon turnRunner）必须经本函数构造，不要再手搓字面量。
 */
export function buildTokenUsageFrame(
  messages: readonly Message[],
  model: string,
  sessionId: string,
  phase: TokenUsagePhase,
): { type: 'token_usage'; phase: TokenUsagePhase } & TokenUsageSnapshot {
  return { type: 'token_usage', phase, ...buildTokenUsageSnapshot(messages, model, sessionId) }
}

/**
 * 压缩刚完成时的上下文水位帧：compact_boundary 入队瞬间 summaryMessages 尚未进入 mutableMessages，
 * 因此以 compactMetadata.postTokens（已知的精确压缩后估算值）与模型常规阈值直接构造，避免瞬时跌落为 0。
 */
export function buildPostCompactTokenUsageFrame(
  postTokens: number,
  model: string,
  sessionId: string,
): { type: 'token_usage'; phase: 'post_compact' } & TokenUsageSnapshot {
  const threshold = getAutoCompactThreshold(model)
  const emittedThreshold =
    threshold === AUTOCOMPACT_DISABLED_THRESHOLD ? 0 : threshold
  const warning =
    emittedThreshold > 0 && postTokens >= emittedThreshold * 0.95
      ? 'critical'
      : emittedThreshold > 0 && postTokens >= emittedThreshold * 0.85
        ? 'approaching'
        : undefined
  return {
    type: 'token_usage',
    phase: 'post_compact',
    sessionId,
    current: postTokens,
    threshold: emittedThreshold,
    ...(warning && { warning }),
    model,
  }
}

/**
 * 把「进入本 ModelCall 前的上下文快照」发给宿主 ContextMeter，每个 model call 前调一次
 * （autoCompactIfNeeded 在 query 循环顶部，per model call）。两条产品线路：
 * - `--print` / SDK：stdout 直写 JSON（REPL/TUI 不 emit，binary 自带 ink ContextMeter，
 *   直写会污染终端）。
 * - app-server daemon（LOOM_APP_SERVER=1，无 --print）：走 SDK 事件队列，daemon
 *   flushThreadSdkEvents 逐轮 drain → AppServerNormalizer 归一化。这条使 daemon 宿主的
 *   ContextMeter 在 turn 内（持续工作中）也随每次 model call 更新，而非只在 turn 末。
 * 扁平形状（顶层 current/threshold）对齐两端 normalizer；emit 失败吞掉不阻塞压缩主流程。
 */
export function emitTokenUsageSnapshot(
  messages: readonly Message[],
  model: string,
  sessionId: string,
): void {
  const printMode = isPrintMode()
  const isAppServer = isAppServerDaemon()
  if (!printMode && !isAppServer) return
  try {
    const frame = buildTokenUsageFrame(messages, model, sessionId, 'pre_call')
    if (printMode) {
      process.stdout.write(JSON.stringify(frame) + '\n')
    } else {
      // enqueueSdkEvent 自带 getIsNonInteractiveSession() 门槛与 ALS threadId 路由
      enqueueSdkEvent(frame)
    }
  } catch (err) {
    // emit 失败不阻塞 auto-compact 主流程
    logError(err)
  }
}

// Stop trying autocompact after this many consecutive failures.
// BQ 2026-03-10: 1,279 sessions had 50+ consecutive failures (up to 3,272)
// in a single session, wasting ~250K API calls/day globally.
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3

export function getAutoCompactThreshold(model: string): number {
  const effectiveContextWindow = getEffectiveContextWindowSize(model)

  // 窗口配置不自洽（contextWindow ≤ 摘要预留 20k，eff ≤ 0）：任何阈值都会让
  // autocompact 恒触发且压缩永不收敛（隐形死循环、每轮多付一次完整摘要调用）。
  // 宁可禁用 autocompact 让超窗错误在 API 层可见，也不进隐形死循环。
  if (effectiveContextWindow <= 0) {
    return AUTOCOMPACT_DISABLED_THRESHOLD
  }

  // 与 fallback 阈值同根因的下限保护：固定减 13k 在 ≤ ~33k 的小窗口下
  // 会算出 ≤0 的阈值，autocompact 恒触发。
  const autocompactThreshold = Math.max(
    effectiveContextWindow - AUTOCOMPACT_BUFFER_TOKENS,
    Math.floor(effectiveContextWindow * AUTOCOMPACT_BASE_MIN_THRESHOLD_RATIO),
  )

  // Override for easier testing of autocompact
  const envPercent = process.env.LOOM_AUTOCOMPACT_PCT_OVERRIDE
  if (envPercent) {
    const parsed = parseFloat(envPercent)
    if (!isNaN(parsed) && parsed > 0 && parsed <= 100) {
      const percentageThreshold = Math.floor(
        effectiveContextWindow * (parsed / 100),
      )
      return Math.min(percentageThreshold, autocompactThreshold)
    }
  }

  return autocompactThreshold
}

export function calculateTokenWarningState(
  tokenUsage: number,
  model: string,
): {
  percentLeft: number
  isAboveWarningThreshold: boolean
  isAboveErrorThreshold: boolean
  isAboveAutoCompactThreshold: boolean
  isAtBlockingLimit: boolean
} {
  const autoCompactThreshold = getAutoCompactThreshold(model)
  const threshold = isAutoCompactEnabled()
    ? autoCompactThreshold
    : getEffectiveContextWindowSize(model)

  const percentLeft = Math.max(
    0,
    Math.round(((threshold - tokenUsage) / threshold) * 100),
  )

  const warningThreshold = threshold - WARNING_THRESHOLD_BUFFER_TOKENS
  const errorThreshold = threshold - ERROR_THRESHOLD_BUFFER_TOKENS

  const isAboveWarningThreshold = tokenUsage >= warningThreshold
  const isAboveErrorThreshold = tokenUsage >= errorThreshold

  const isAboveAutoCompactThreshold =
    isAutoCompactEnabled() && tokenUsage >= autoCompactThreshold

  const actualContextWindow = getEffectiveContextWindowSize(model)
  const defaultBlockingLimit =
    actualContextWindow - MANUAL_COMPACT_BUFFER_TOKENS

  // Allow override for testing
  const blockingLimitOverride = process.env.LOOM_BLOCKING_LIMIT_OVERRIDE
  const parsedOverride = blockingLimitOverride
    ? parseInt(blockingLimitOverride, 10)
    : NaN
  const blockingLimit =
    !isNaN(parsedOverride) && parsedOverride > 0
      ? parsedOverride
      : defaultBlockingLimit

  const isAtBlockingLimit = tokenUsage >= blockingLimit

  return {
    percentLeft,
    isAboveWarningThreshold,
    isAboveErrorThreshold,
    isAboveAutoCompactThreshold,
    isAtBlockingLimit,
  }
}

export function isAutoCompactEnabled(): boolean {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return false
  }
  // Allow disabling just auto-compact (keeps manual /compact working)
  if (isEnvTruthy(process.env.DISABLE_AUTO_COMPACT)) {
    return false
  }
  // Check if user has disabled auto-compact in their settings
  const userConfig = getGlobalConfig()
  return userConfig.autoCompactEnabled
}

function canDeferDocumentRecompaction(
  messages: Message[],
  model: string,
  tokenCount: number,
): boolean {
  if (!isDirectProviderMode() || calculateTokenWarningState(tokenCount, model).isAtBlockingLimit) return false

  const boundaryIndex = findLastCompactBoundaryIndex(messages)
  const metadata = messages[boundaryIndex]?.compactMetadata as { documentFingerprint?: string } | undefined
  const fingerprint = metadata?.documentFingerprint
  const providerScope = getDirectProviderThreadState(currentThreadId())?.documentProviderScope
  if (!fingerprint || !providerScope) return false

  const history = prepareFileDocumentReferences(messages.slice(boundaryIndex + 1), providerScope)
  if (fileDocumentUsageFingerprint(history) !== fingerprint) return false

  for (const [index, message] of history.entries()) {
    const usage = getTokenUsage(message)
    if (!usage || getInputTokenCountFromUsage(usage) <= 0) continue
    if (message.type !== 'assistant' || message.loomFileDocumentUsageFingerprint !== fingerprint) return false

    const baselineTokens = getTokenCountFromUsage(usage)
    // The first response measured the already compacted context with these
    // files. Crossing the threshold by a few tokens still leaves little to compact.
    const recentTokens = roughTokenCountEstimationForMessages(history.slice(index + 1))
    const growth = Math.max(tokenCount - baselineTokens, recentTokens)
    return growth < MANUAL_COMPACT_BUFFER_TOKENS
  }
  return false
}

export async function shouldAutoCompact(
  messages: Message[],
  model: string,
  querySource?: QuerySource,
  // Snip removes messages but the surviving assistant's usage still reflects
  // pre-snip context, so tokenCountWithEstimation can't see the savings.
  // Subtract the rough-delta that snip already computed.
  snipTokensFreed = 0,
): Promise<boolean> {
  // Recursion guards. session_memory and compact are forked agents that
  // would deadlock.
  if (querySource === 'session_memory' || querySource === 'compact') {
    return false
  }
  // marble_origami is the ctx-agent — if ITS context blows up and
  // autocompact fires, runPostCompactCleanup calls resetContextCollapse()
  // which destroys the MAIN thread's committed log (module-level state
  // shared across forks). Inside feature() so the string DCEs from
  // external builds (it's in excluded-strings.txt).
  if (feature('CONTEXT_COLLAPSE')) {
    if (querySource === 'marble_origami') {
      return false
    }
  }

  if (!isAutoCompactEnabled()) {
    return false
  }

  // Reactive-only mode: suppress proactive autocompact, let reactive compact
  // catch the API's prompt-too-long. feature() wrapper keeps the flag string
  // out of external builds (REACTIVE_COMPACT is ant-only).
  // Note: returning false here also means autoCompactIfNeeded never reaches
  // trySessionMemoryCompaction in the query loop — the /compact call site
  // still tries session memory first. Revisit if reactive-only graduates.
  if (feature('REACTIVE_COMPACT')) {
    if (getFeatureValue_CACHED_MAY_BE_STALE('tengu_cobalt_raccoon', false)) {
      return false
    }
  }

  // Context-collapse mode: same suppression. Collapse IS the context
  // management system when it's on — the 90% commit / 95% blocking-spawn
  // flow owns the headroom problem. Autocompact firing at effective-13k
  // (~93% of effective) sits right between collapse's commit-start (90%)
  // and blocking (95%), so it would race collapse and usually win, nuking
  // granular context that collapse was about to save. Gating here rather
  // than in isAutoCompactEnabled() keeps reactiveCompact alive as the 413
  // fallback (it consults isAutoCompactEnabled directly) and leaves
  // sessionMemory + manual /compact working.
  //
  // Consult isContextCollapseEnabled (not the raw gate) so the
  // LOOM_CONTEXT_COLLAPSE env override is honored here too. require()
  // inside the block breaks the init-time cycle (this file exports
  // getEffectiveContextWindowSize which collapse's index imports).
  if (feature('CONTEXT_COLLAPSE')) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { isContextCollapseEnabled } =
      require('../contextCollapse/index.js') as typeof import('../contextCollapse/index.js')
    /* eslint-enable @typescript-eslint/no-require-imports */
    if (isContextCollapseEnabled()) {
      return false
    }
  }

  const tokenCount = tokenCountWithEstimation(messages) - snipTokensFreed
  const threshold = getAutoCompactThresholdForMessages(messages, model)
  const effectiveWindow = getEffectiveContextWindowSize(model)

  logForDebugging(
    `autocompact: tokens=${tokenCount} threshold=${threshold} effectiveWindow=${effectiveWindow}${snipTokensFreed > 0 ? ` snipFreed=${snipTokensFreed}` : ''}`,
  )

  return tokenCount >= threshold && !canDeferDocumentRecompaction(messages, model, tokenCount)
}

export async function autoCompactIfNeeded(
  messages: Message[],
  toolUseContext: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  querySource?: QuerySource,
  tracking?: AutoCompactTrackingState,
  snipTokensFreed?: number,
): Promise<{
  wasCompacted: boolean
  compactionResult?: CompactionResult
  consecutiveFailures?: number
}> {
  // 每个 model call 前把上下文快照发给宿主 ContextMeter（--print/SDK 走 stdout，
  // app-server daemon 走 SDK 事件队列 → mid-turn 更新）。REPL/TUI 不 emit。见 emitTokenUsageSnapshot。
  emitTokenUsageSnapshot(
    messages,
    toolUseContext.options.mainLoopModel,
    toolUseContext.agentId ?? 'unknown',
  )

  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return { wasCompacted: false }
  }

  // Circuit breaker: stop retrying after N consecutive failures.
  // Without this, sessions where context is irrecoverably over the limit
  // hammer the API with doomed compaction attempts on every turn.
  const model = toolUseContext.options.mainLoopModel
  if (
    tracking?.consecutiveFailures !== undefined &&
    tracking.consecutiveFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
  ) {
    if (isDirectProviderMode()) {
      const dpState = getDirectProviderThreadState(currentThreadId())
      if (
        dpState &&
        !dpState.compactionCircuitBreakerNotifiedThisTurn &&
        (await shouldAutoCompact(messages, model, querySource, snipTokensFreed))
      ) {
        dpState.compactionCircuitBreakerNotifiedThisTurn = true
        dpState.emit?.({
          type: 'compaction_status',
          phase: 'skipped',
          trigger: 'auto',
          preTokens: tokenCountWithEstimation(messages),
          reason: 'circuit_breaker_open',
          consecutiveFailures: tracking.consecutiveFailures,
          circuitBroken: true,
        })
      }
    }
    return { wasCompacted: false }
  }

  const shouldCompact = await shouldAutoCompact(
    messages,
    model,
    querySource,
    snipTokensFreed,
  )

  if (!shouldCompact) {
    return { wasCompacted: false }
  }

  const recompactionInfo: RecompactionInfo = {
    isRecompactionInChain: tracking?.compacted === true,
    turnsSincePreviousCompact: tracking?.turnCounter ?? -1,
    previousCompactTurnId: tracking?.turnId,
    autoCompactThreshold: getAutoCompactThreshold(model),
    querySource,
  }

  // EXPERIMENT: Try session memory compaction first
  const sessionMemoryResult = await trySessionMemoryCompaction(
    messages,
    toolUseContext.agentId,
    recompactionInfo.autoCompactThreshold,
  )
  if (sessionMemoryResult) {
    // Reset lastSummarizedMessageId since session memory compaction prunes messages
    // and the old message UUID will no longer exist after the REPL replaces messages
    setLastSummarizedMessageId(undefined)
    runPostCompactCleanup(querySource)
    // Reset cache read baseline so the post-compact drop isn't flagged as a
    // break. compactConversation does this internally; SM-compact doesn't.
    // BQ 2026-03-01: missing this made 20% of tengu_prompt_cache_break events
    // false positives (systemPromptChanged=true, timeSinceLastAssistantMsg=-1).
    if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
      notifyCompaction(querySource ?? 'compact', toolUseContext.agentId)
    }
    markPostCompaction()
    return {
      wasCompacted: true,
      compactionResult: sessionMemoryResult,
    }
  }

  try {
    const compactionResult = await compactConversation(
      messages,
      toolUseContext,
      cacheSafeParams,
      true, // Suppress user questions for autocompact
      undefined, // No custom instructions for autocompact
      true, // isAutoCompact
      recompactionInfo,
    )

    // Reset lastSummarizedMessageId since legacy compaction replaces all messages
    // and the old message UUID will no longer exist in the new messages array
    setLastSummarizedMessageId(undefined)
    runPostCompactCleanup(querySource)

    return {
      wasCompacted: true,
      compactionResult,
      // Reset failure count on success
      consecutiveFailures: 0,
    }
  } catch (error) {
    const isAborted =
      hasExactErrorMessage(error, ERROR_MESSAGE_USER_ABORT) ||
      toolUseContext.abortController.signal.aborted ||
      (error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'APIUserAbortError'))
    if (!isAborted) {
      logError(error)
    }
    // Increment consecutive failure count for circuit breaker.
    // The caller threads this through autoCompactTracking so the
    // next query loop iteration can skip futile retry attempts.
    const prevFailures = tracking?.consecutiveFailures ?? 0
    const nextFailures = isAborted ? prevFailures : prevFailures + 1
    const circuitBroken = nextFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
    if (circuitBroken) {
      logForDebugging(
        `autocompact: circuit breaker tripped after ${nextFailures} consecutive failures — skipping future attempts this session`,
        { level: 'warn' },
      )
    }
    if (isDirectProviderMode()) {
      const errMsg = error instanceof Error ? error.message : String(error)
      const lower = errMsg.toLowerCase()
      const errorCode =
        matchContextLengthMessage(lower)
          ? 'context_length_exceeded'
          : lower.includes('compaction interrupted') ||
              lower.includes('incomplete response') ||
              lower.includes('stream ended') ||
              lower.includes('econnreset')
            ? 'stream_interrupted'
            : /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*401\b/.test(lower) ||
                lower.includes('authentication') ||
                lower.includes('invalid api key')
              ? 'model_auth_error'
              : /(?:api error:|http(?:\s+status)?|status(?:\s+code)?[:=]?)\s*429\b/.test(lower) ||
                  lower.includes('rate limit')
                ? 'model_rate_limited'
                : lower.includes('timeout') || lower.includes('timed out')
                  ? 'model_timeout'
                  : 'api_error'
      getDirectProviderThreadState(currentThreadId())?.emit?.({
        type: 'compaction_status',
        phase: isAborted ? 'skipped' : 'failed',
        trigger: 'auto',
        preTokens: tokenCountWithEstimation(messages),
        ...(isAborted
          ? { reason: 'cancelled' }
          : { errorCode, errorMessage: errMsg }),
        consecutiveFailures: nextFailures,
        circuitBroken,
      })
    }
    return { wasCompacted: false, consecutiveFailures: nextFailures }
  }
}
