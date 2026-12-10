// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import type {
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/index.mjs'
import type { CanUseToolFn } from './types/canUseTool.js'
import { FallbackTriggeredError } from './services/api/withRetry.js'
import { createEditFileContentResolver } from './services/api/editRepetitionContext.js'
import {
  calculateTokenWarningState,
  isAutoCompactEnabled,
  type AutoCompactTrackingState,
} from './services/compact/autoCompact.js'
import { buildPostCompactMessages, preserveDocumentsAfterCompact } from './services/compact/compact.js'
import { planCompactedHistoryWithoutDocuments } from './services/api/fileDocumentReferences.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const reactiveCompact = feature('REACTIVE_COMPACT')
  ? (require('./services/compact/reactiveCompact.js') as typeof import('./services/compact/reactiveCompact.js'))
  : null
const contextCollapse = feature('CONTEXT_COLLAPSE')
  ? (require('./services/contextCollapse/index.js') as typeof import('./services/contextCollapse/index.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  logEvent,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from 'src/services/analytics/index.js'
import { sanitizeToolNameForAnalytics } from './services/analytics/metadata.js'
import { logOTelEvent } from './utils/telemetry/events.js'
import { shouldInjectInterruptMarker } from './utils/abortReason.js'
import { isTaskNotificationSuppressed } from './utils/taskContinuationContext.js'
import { logPermissionDecision } from './utils/permissions/permissionLogging.js'
import type { UUID } from 'crypto'
import { ImageSizeError } from './utils/imageValidation.js'
import { ImageResizeError } from './utils/imageResizer.js'
import { findToolByName, type ToolUseContext } from './Tool.js'
import type { SystemPrompt } from './utils/systemPromptType.js'
import { appendIdentitySystemPrompt } from './utils/identitySystemPrompt.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  Message,
  RequestStartEvent,
  StreamEvent,
  ToolUseSummaryMessage,
  UserMessage,
  TombstoneMessage,
} from './types/message.js'
import { logError } from './utils/log.js'
import {
  API_ERROR_MESSAGE_PREFIX,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  isMultimodalBaseModelUnsupportedMessage,
  isPromptTooLongMessage,
  isStreamRepetitionMessage,
} from './services/api/errors.js'
import { logAntError, logForDebugging } from './utils/debug.js'
import {
  createUserMessage,
  createAssistantMessage,
  createUserInterruptionMessage,
  normalizeMessagesForAPI,
  createSystemMessage,
  createAssistantAPIErrorMessage,
  getMessagesAfterCompactBoundary,
  createToolUseSummaryMessage,
  createMicrocompactBoundaryMessage,
  stripSignatureBlocks,
} from './utils/messages.js'
import { generateToolUseSummary } from './services/toolUseSummary/toolUseSummaryGenerator.js'
import { prependUserContext, appendSystemContext } from './utils/api.js'
import {
  createAttachmentMessage,
  filterDuplicateMemoryAttachments,
  getAttachmentMessages,
  startRelevantMemoryPrefetch,
} from './utils/attachments.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const skillPrefetch = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (require('./services/skillSearch/prefetch.js') as typeof import('./services/skillSearch/prefetch.js'))
  : null
const jobClassifier = feature('TEMPLATES')
  ? (require('./jobs/classifier.js') as typeof import('./jobs/classifier.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  remove as removeFromQueue,
  getCommandsByMaxPriority,
  isSlashCommand,
} from './utils/messageQueueManager.js'
import { notifyCommandLifecycle } from './utils/commandLifecycle.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import {
  getRuntimeMainLoopModel,
  renderModelName,
} from './utils/model/model.js'
import {
  doesMostRecentAssistantMessageExceed200k,
  finalContextTokensFromLastResponse,
  tokenCountWithEstimation,
} from './utils/tokens.js'
import { ESCALATED_MAX_TOKENS } from './utils/context.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from './services/analytics/growthbook.js'
import { SLEEP_TOOL_NAME } from './tools/SleepTool/prompt.js'
import { SUBMIT_RESULT_TOOL_NAME } from './tools/SubmitResultTool/SubmitResultTool.js'
import { executePostSamplingHooks } from './utils/hooks/postSamplingHooks.js'
import { executeStopFailureHooks } from './utils/hooks.js'
import type { QuerySource } from './constants/querySource.js'
import { createDumpPromptsFetch } from './services/api/dumpPrompts.js'
import { StreamingToolExecutor } from './services/tools/StreamingToolExecutor.js'
import { queryCheckpoint } from './utils/queryProfiler.js'
import { findOwningAssistantMessage, runTools } from './services/tools/toolOrchestration.js'
import {
  isBlacklistVerdictCapabilityEnabled,
  partitionBlockedToolUses,
} from './services/llmTunnel/blacklistVerdict.js'
import {
  formatBlacklistRules,
  shellBlacklistBlockedNotice,
  streamRepetitionNotice,
} from './services/api/errorNotice.js'
import { prepareImagesForOutbound } from './services/multimodal/orchestrator.js'
import {
  markBaseModelImageUnsupported,
  shouldAttemptDirectBaseModel,
} from './services/multimodal/capability.js'
import {
  isMultimodalApiError,
  MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED,
} from './services/multimodal/errorContract.js'
import {
  createBaseModelFirstContext,
  wrapGeneratorInBaseModelFirstRequest,
  type BaseModelFirstContext,
} from './services/multimodal/parseRequestContext.js'
import { emitUserNotice } from './utils/userNotice.js'
import { applyToolResultBudget } from './utils/toolResultStorage.js'
import { recordContentReplacement } from './utils/sessionStorage.js'
import {
  messageHasRawImageBlocks,
  messageHasRawImages,
} from './services/multimodal/imageOps.js'
import { handleStopHooks } from './query/stopHooks.js'
import { buildQueryConfig } from './query/config.js'
import { productionDeps, type QueryDeps } from './query/deps.js'
import { maxTurnsStop } from './query/maxTurns.js'
import { ExternalDiscoveryGuard, EXTERNAL_DISCOVERY_STOP_MESSAGE } from './query/externalDiscoveryGuard.js'
import type { Terminal, Continue } from './query/transitions.js'
import { feature } from 'bun:bundle'
import {
  getCurrentTurnTokenBudget,
  getTurnOutputTokens,
  incrementBudgetContinuationCount,
} from './bootstrap/state.js'
import { createBudgetTracker, checkTokenBudget } from './query/tokenBudget.js'
import { count } from './utils/array.js'
import { currentThreadId } from './bootstrap/threadContext.js'
import { getDirectProviderThreadState, isDirectProviderMode } from './cli/directProviderState.js'
import { buildEmptyResponseRecoveryPrompt } from './services/api/directProviderRequest.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const snipModule = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipCompact.js') as typeof import('./services/compact/snipCompact.js'))
  : null
const taskSummaryModule = feature('BG_SESSIONS')
  ? (require('./utils/taskSummary.js') as typeof import('./utils/taskSummary.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * LOOM PATCH（2026-08-04）query.ts 内 error tool_result 的统一构造点（形状与 toolExecution
 * 的 deny/校验失败分支同惯例；toolExecution / StreamingToolExecutor 各自仍有内联构造，
 * kernel 级并非只此一处——改形状时先 grep `is_error: true` 全量核对）。
 *
 * sourceToolAssistantUUID 必须是**包含该 tool_use 的那条** assistant 消息：流式路径每个
 * content_block_stop 产一条单块 assistant 消息（claude.ts），sessionStorage 据此把每条
 * tool_result 的 parentUuid 指向各自的 assistant；取「最后一条」会让并行 tool_use 场景
 * 除末块外全部错挂，破坏 transcript DAG。
 */
function buildErrorToolResultMessage(
  toolUseId: string,
  errorMessage: string,
  assistantUuid: UUID | undefined,
): UserMessage {
  return createUserMessage({
    content: [
      {
        type: 'tool_result',
        content: errorMessage,
        is_error: true,
        tool_use_id: toolUseId,
      },
    ],
    toolUseResult: errorMessage,
    sourceToolAssistantUUID: assistantUuid,
  })
}

function* yieldMissingToolResultBlocks(
  assistantMessages: AssistantMessage[],
  errorMessage: string,
) {
  for (const assistantMessage of assistantMessages) {
    // Extract all tool use blocks from this assistant message
    const toolUseBlocks = assistantMessage.message.content.filter(
      content => content.type === 'tool_use',
    ) as ToolUseBlock[]

    // Emit an interruption message for each tool use
    // LOOM PATCH（2026-08-04）内联构造抽到 buildErrorToolResultMessage（黑名单拦截 result 复用同形状）
    for (const toolUse of toolUseBlocks) {
      yield buildErrorToolResultMessage(
        toolUse.id,
        errorMessage,
        assistantMessage.uuid,
      )
    }
  }
}

/**
 * LOOM PATCH（2026-08-04）黑名单裁决拦截结果（spec docs/specs/2026-08-04-blacklist-verdict-
 * passthrough-design §5.4）。文案落会话历史，模型后续轮可见拦截事实。
 */
export function buildBlockedToolResultMessage(
  block: ToolUseBlock,
  entry: { matchedRule: string },
  assistantUuid: UUID | undefined,
): UserMessage {
  return buildErrorToolResultMessage(
    block.id,
    // formatBlacklistRules 兜空串（服务端对缺字段兜底产空串，CR §3.2）——直接内插会渲染出
    // 「（规则：）」这种残缺文案
    `该命令命中企业命令黑名单（规则：${formatBlacklistRules([entry.matchedRule])}），已被拦截。`,
    assistantUuid,
  )
}

/**
 * The rules of thinking are lengthy and fortuitous. They require plenty of thinking
 * of most long duration and deep meditation for a wizard to wrap one's noggin around.
 *
 * The rules follow:
 * 1. A message that contains a thinking or redacted_thinking block must be part of a query whose max_thinking_length > 0
 * 2. A thinking block may not be the last message in a block
 * 3. Thinking blocks must be preserved for the duration of an assistant trajectory (a single turn, or if that turn includes a tool_use block then also its subsequent tool_result and the following assistant message)
 *
 * Heed these rules well, young wizard. For they are the rules of thinking, and
 * the rules of thinking are the rules of the universe. If ye does not heed these
 * rules, ye will be punished with an entire day of debugging and hair pulling.
 */
const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3
const MAX_EMPTY_RESPONSE_RECOVERY_LIMIT = 1

function hasVisibleAssistantText(messages: readonly AssistantMessage[]): boolean {
  return messages.some(
    msg =>
      !msg.isApiErrorMessage &&
      Array.isArray(msg.message?.content) &&
      msg.message.content.some(
        block =>
          block.type === 'text' &&
          typeof block.text === 'string' &&
          block.text.trim().length > 0,
      ),
  )
}

function hasOnlyThinkingAssistantBlocks(messages: readonly AssistantMessage[]): boolean {
  let sawThinking = false
  for (const msg of messages) {
    if (!Array.isArray(msg.message?.content)) continue
    for (const block of msg.message.content) {
      if (block.type === 'thinking' || block.type === 'redacted_thinking') {
        sawThinking = true
      } else if (
        (block.type === 'text' &&
          typeof block.text === 'string' &&
          block.text.trim().length > 0) ||
        block.type === 'tool_use'
      ) {
        return false
      }
    }
  }
  return sawThinking
}

/**
 * Is this a max_output_tokens error message? If so, the streaming loop should
 * withhold it from SDK callers until we know whether the recovery loop can
 * continue. Yielding early leaks an intermediate error to SDK callers (e.g.
 * cowork/desktop) that terminate the session on any `error` field — the
 * recovery loop keeps running but nobody is listening.
 *
 * Mirrors reactiveCompact.isWithheldPromptTooLong.
 */
function isWithheldMaxOutputTokens(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  return msg?.type === 'assistant' && msg.apiError === 'max_output_tokens'
}

function isWithheldStreamRepetition(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  return msg?.type === 'assistant' && isStreamRepetitionMessage(msg)
}

function isModelOutputBlock(value: unknown): boolean {
  const block = value as { type?: string; text?: string; thinking?: string; partial_json?: string } | undefined
  switch (block?.type) {
    case 'text':
    case 'text_delta':
      return Boolean(block.text)
    case 'thinking':
    case 'thinking_delta':
      return Boolean(block.thinking)
    case 'input_json_delta':
      return Boolean(block.partial_json)
    case 'signature_delta':
    case undefined:
      return false
    default:
      return true
  }
}

export type QueryParams = {
  messages: Message[]
  activeDocumentPromptUuid?: string
  onHistoricalDocumentsOmitted?: (replacements: ReadonlyMap<string, UserMessage>) => void
  systemPrompt: SystemPrompt
  userContext: { [k: string]: string }
  turnUserContext?: { [k: string]: string }
  systemContext: { [k: string]: string }
  canUseTool: CanUseToolFn
  toolUseContext: ToolUseContext
  fallbackModel?: string
  querySource: QuerySource
  maxOutputTokensOverride?: number
  maxTurns?: number
  skipCacheWrite?: boolean
  // API task_budget (output_config.task_budget, beta task-budgets-2026-03-13).
  // Distinct from the tokenBudget +500k auto-continue feature. `total` is the
  // budget for the whole agentic turn; `remaining` is computed per iteration
  // from cumulative API usage. See configureTaskBudgetParams in claude.ts.
  taskBudget?: { total: number }
  deps?: QueryDeps
}

// -- query loop state

// Mutable state carried between loop iterations
type State = {
  messages: Message[]
  toolUseContext: ToolUseContext
  autoCompactTracking: AutoCompactTrackingState | undefined
  maxOutputTokensRecoveryCount: number
  hasAttemptedReactiveCompact: boolean
  hasAttemptedMultimodalBaseFallback?: boolean
  maxOutputTokensOverride: number | undefined
  pendingToolUseSummary: Promise<ToolUseSummaryMessage | null> | undefined
  stopHookActive: boolean | undefined
  turnCount: number
  // Why the previous iteration continued. Undefined on first iteration.
  // Lets tests assert recovery paths fired without inspecting message contents.
  transition: Continue | undefined
}

export async function* query(
  params: QueryParams,
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  const consumedCommandUuids: string[] = []
  const terminal = yield* queryLoop(params, consumedCommandUuids)
  // Only reached if queryLoop returned normally. Skipped on throw (error
  // propagates through yield*) and on .return() (Return completion closes
  // both generators). This gives the same asymmetric started-without-completed
  // signal as print.ts's drainCommandQueue when the turn fails.
  for (const uuid of consumedCommandUuids) {
    notifyCommandLifecycle(uuid, 'completed')
  }
  return terminal
}

async function* queryLoop(
  params: QueryParams,
  consumedCommandUuids: string[],
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  // Immutable params — never reassigned during the query loop.
  const {
    systemPrompt,
    userContext,
    systemContext,
    canUseTool,
    fallbackModel,
    querySource,
    maxTurns,
    skipCacheWrite,
  } = params
  const deps = params.deps ?? productionDeps()
  const reportDocumentCompactionReady = querySource === 'sdk' && isDirectProviderMode()

  // Mutable cross-iteration state. The loop body destructures this at the top
  // of each iteration so reads stay bare-name (`messages`, `toolUseContext`).
  // Continue sites write `state = { ... }` instead of 9 separate assignments.
  let state: State = {
    messages: params.messages,
    toolUseContext: params.toolUseContext,
    maxOutputTokensOverride: params.maxOutputTokensOverride,
    autoCompactTracking: undefined,
    stopHookActive: undefined,
    maxOutputTokensRecoveryCount: 0,
    hasAttemptedReactiveCompact: false,
    turnCount: 1,
    pendingToolUseSummary: undefined,
    transition: undefined,
  }
  const budgetTracker = feature('TOKEN_BUDGET') ? createBudgetTracker() : null
  const externalDiscoveryGuard = new ExternalDiscoveryGuard(params.toolUseContext.options.tools)

  // task_budget.remaining tracking across compaction boundaries. Undefined
  // until first compact fires — while context is uncompacted the server can
  // see the full history and handles the countdown from {total} itself (see
  // api/api/sampling/prompt/renderer.py:292). After a compact, the server sees
  // only the summary and would under-count spend; remaining tells it the
  // pre-compact final window that got summarized away. Cumulative across
  // multiple compacts: each subtracts the final context at that compact's
  // trigger point. Loop-local (not on State) to avoid touching the 7 continue
  // sites.
  let taskBudgetRemaining: number | undefined = undefined
  // Direct-provider empty-response recovery tracking (loop-local, bounded across the whole run).
  let emptyResponseRecoveryCount = 0
  let attemptedHistoricalDocumentRetry = false
  let lastToolBatchSubmittedValidResult = false
  let executedToolsInRun = false

  // Snapshot immutable env/statsig/session state once at entry. See QueryConfig
  // for what's included and why feature() gates are intentionally excluded.
  const config = buildQueryConfig()

  // Fired once per user turn — the prompt is invariant across loop iterations,
  // so per-iteration firing would ask sideQuery the same question N times.
  // Consume point polls settledAt (never blocks). `using` disposes on all
  // generator exit paths — see MemoryPrefetch for dispose/telemetry semantics.
  using pendingMemoryPrefetch = startRelevantMemoryPrefetch(
    state.messages,
    state.toolUseContext,
  )

  // eslint-disable-next-line no-constant-condition
  while (true) {
    // Destructure state at the top of each iteration. toolUseContext alone
    // is reassigned within an iteration (queryTracking, messages updates);
    // the rest are read-only between continue sites.
    let { toolUseContext } = state
    const {
      messages,
      autoCompactTracking,
      maxOutputTokensRecoveryCount,
      hasAttemptedReactiveCompact,
      hasAttemptedMultimodalBaseFallback = false,
      maxOutputTokensOverride,
      pendingToolUseSummary,
      stopHookActive,
      turnCount,
    } = state

    // Skill discovery prefetch — per-iteration (uses findWritePivot guard
    // that returns early on non-write iterations). Discovery runs while the
    // model streams and tools execute; awaited post-tools alongside the
    // memory prefetch consume. Replaces the blocking assistant_turn path
    // that ran inside getAttachmentMessages (97% of those calls found
    // nothing in prod). Turn-0 user-input discovery still blocks in
    // userInputAttachments — that's the one signal where there's no prior
    // work to hide under.
    const pendingSkillPrefetch = skillPrefetch?.startSkillDiscoveryPrefetch(
      null,
      messages,
      toolUseContext,
    )

    yield { type: 'stream_request_start' }

    queryCheckpoint('query_fn_entry')

    // Record query start for headless latency tracking (skip for subagents)
    if (!toolUseContext.agentId) {
      headlessProfilerCheckpoint('query_started')
    }

    // Initialize or increment query chain tracking
    const queryTracking = toolUseContext.queryTracking
      ? {
          chainId: toolUseContext.queryTracking.chainId,
          depth: toolUseContext.queryTracking.depth + 1,
        }
      : {
          chainId: deps.uuid(),
          depth: 0,
        }

    const queryChainIdForAnalytics =
      queryTracking.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

    toolUseContext = {
      ...toolUseContext,
      queryTracking,
    }

    let messagesForQuery = [...getMessagesAfterCompactBoundary(messages)]

    let tracking = autoCompactTracking

    // Enforce per-message budget on aggregate tool result size. Runs BEFORE
    // microcompact — cached MC operates purely by tool_use_id (never inspects
    // content), so content replacement is invisible to it and the two compose
    // cleanly. No-ops when contentReplacementState is undefined (feature off).
    // Persist only for querySources that read records back on resume: agentId
    // routes to sidechain file (AgentTool resume) or session file (/resume).
    // Ephemeral runForkedAgent callers (agent_summary etc.) don't persist.
    const persistReplacements =
      querySource.startsWith('agent:') ||
      querySource.startsWith('repl_main_thread')
    messagesForQuery = await applyToolResultBudget(
      messagesForQuery,
      toolUseContext.contentReplacementState,
      persistReplacements
        ? records =>
            void recordContentReplacement(
              records,
              toolUseContext.agentId,
            ).catch(logError)
        : undefined,
      new Set(
        toolUseContext.options.tools
          .filter(t => !Number.isFinite(t.maxResultSizeChars))
          .map(t => t.name),
      ),
    )

    // LOOM PATCH (multimodal two-phase): 图片两阶段编排（spec 2026-08-05 §4.6）。
    //
    // 位置有五个约束，动它之前先读全：
    // 1) 在 while(true) **循环体内**，不是 turn 起点。本轮工具执行新产生的 tool_result 图
    //    （`Read screenshot.png`）要靠下一次进入循环体时被解析；只在 turn 起点跑一次会漏掉它们。
    // 2) 在重试循环（attemptWithFallback）**之外**：解析一次，后续重试/回退带的都是已拼接的
    //    纯文本。
    // 3) 在**全部 token 记账之前**。图占的 token 远大于它的解析文本，而下面四处都按
    //    `messagesForQuery` 现状算：snip / microcompact / autocompact 三处压缩判据，以及
    //    isAtBlockingLimit。放在它们之后，「恢复一个多图老会话」第一轮就会按含图的那份记账 ——
    //    轻则触发一次本不必要的自动压缩（把真实上下文压掉），重则被误判超上下文上限而拒发，
    //    而实际出站的那份根本没有图。⚠️ 只挪到 isAtBlockingLimit 之前是不够的（本分支的第一版
    //    就是那样，review 抓到）。
    // 4) 在 applyToolResultBudget **之后**：那一步按 tool_use_id 做内容替换，先跑它才不会把
    //    已被预算裁掉的 tool_result 拿去解析。
    // 5) `messagesForQuery` 是数组浅拷贝、消息对象与会话历史同引用，所以就地替换会落进历史，
    //    重入时已无 raw 图可解析，天然幂等。
    //
    // 模型与下方 query_setup 的 currentModel 对齐（使用 getRuntimeMainLoopModel）：
    // plan 模式下 opusplan / haiku 的运行时模型与 options.mainLoopModel 不同，
    // 两侧必须使用同一个 runtime 模型名，确保 direct_base 判定、markBaseModelImageUnsupported
    // 与重入后的 prepareImagesForOutbound 命中同一条路由键。doesMostRecentAssistantMessageExceed200k
    // 仅读取最近一条 assistant 消息的 usage，不受当前未解析 user 图片影响。
    const prepPermissionMode =
      toolUseContext.getAppState().toolPermissionContext.mode
    const prepRuntimeModel = getRuntimeMainLoopModel({
      permissionMode: prepPermissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens:
        prepPermissionMode === 'plan' &&
        doesMostRecentAssistantMessageExceed200k(messagesForQuery),
    })
    const pendingImageMessages = messagesForQuery.filter(messageHasRawImages)
    const imagePrep = await prepareImagesForOutbound(messagesForQuery, {
      model: prepRuntimeModel,
      signal: toolUseContext.abortController.signal,
    })
    // 工具预算压缩可能复制消息对象；同步回会话源，避免下一轮再次解析原图。
    for (const prepared of pendingImageMessages) {
      if (messageHasRawImages(prepared) || prepared.type !== 'user') continue
      const original = messages.find(m => m.uuid === prepared.uuid)
      if (original?.type === 'user') original.message.content = prepared.message.content
    }
    if ((persistReplacements || querySource === 'sdk') && pendingImageMessages.length > 0) {
      const replacements = pendingImageMessages
        .filter(m => !messageHasRawImages(m) && m.type === 'user' && Array.isArray(m.message.content))
        .map(m => ({ kind: 'image-context' as const, messageUuid: m.uuid, content: (m as UserMessage).message.content as unknown[] }))
      if (replacements.length > 0) await recordContentReplacement(replacements, toolUseContext.agentId).catch(logError)
    }
    if (imagePrep.abortTurn) {
      // parse_failed 首次：不发主请求 —— 带着"没看到图"去问模型只会得到一个自信的错误答案。
      // 用户可见的诊断已由编排器发的 error_notice 承担，这里给一条终止本轮的 assistant 消息，
      // 让时间线上留下持久痕迹（error_notice 是 10s 自动消失的 transient）。
      // 失败附件已从待发送上下文移除，后续文字不会自动重试它。
      yield createAssistantAPIErrorMessage({
        content: '图片解析失败，本轮已中止；请重试，或移除图片后重新发送。',
      })
      return { reason: 'multimodal_parse_failed' }
    }

    // Apply snip before microcompact (both may run — they are not mutually exclusive).
    // snipTokensFreed is plumbed to autocompact so its threshold check reflects
    // what snip removed; tokenCountWithEstimation alone can't see it (reads usage
    // from the protected-tail assistant, which survives snip unchanged).
    let snipTokensFreed = 0
    if (feature('HISTORY_SNIP')) {
      queryCheckpoint('query_snip_start')
      const snipResult = snipModule!.snipCompactIfNeeded(messagesForQuery)
      messagesForQuery = snipResult.messages
      snipTokensFreed = snipResult.tokensFreed
      if (snipResult.boundaryMessage) {
        yield snipResult.boundaryMessage
      }
      queryCheckpoint('query_snip_end')
    }

    // Apply microcompact before autocompact
    queryCheckpoint('query_microcompact_start')
    const microcompactResult = await deps.microcompact(
      messagesForQuery,
      toolUseContext,
      querySource,
    )
    messagesForQuery = microcompactResult.messages
    // For cached microcompact (cache editing), defer boundary message until after
    // the API response so we can use actual cache_deleted_input_tokens.
    // Gated behind feature() so the string is eliminated from external builds.
    const pendingCacheEdits = feature('CACHED_MICROCOMPACT')
      ? microcompactResult.compactionInfo?.pendingCacheEdits
      : undefined
    queryCheckpoint('query_microcompact_end')

    // Project the collapsed context view and maybe commit more collapses.
    // Runs BEFORE autocompact so that if collapse gets us under the
    // autocompact threshold, autocompact is a no-op and we keep granular
    // context instead of a single summary.
    //
    // Nothing is yielded — the collapsed view is a read-time projection
    // over the REPL's full history. Summary messages live in the collapse
    // store, not the REPL array. This is what makes collapses persist
    // across turns: projectView() replays the commit log on every entry.
    // Within a turn, the view flows forward via state.messages at the
    // continue site (query.ts:1192), and the next projectView() no-ops
    // because the archived messages are already gone from its input.
    if (feature('CONTEXT_COLLAPSE') && contextCollapse) {
      const collapseResult = await contextCollapse.applyCollapsesIfNeeded(
        messagesForQuery,
        toolUseContext,
        querySource,
      )
      messagesForQuery = collapseResult.messages
    }

    // systemContext（含 git status / commit subject 等仓库可控文本）在真正出站前才追加。
    // 身份策略必须在这一最终边界重新去重并置尾，不能只保证中间 builder 的顺序。
    const fullSystemPrompt = appendIdentitySystemPrompt(
      appendSystemContext(systemPrompt, systemContext),
      toolUseContext.options.identitySystemPrompt,
    )

    queryCheckpoint('query_autocompact_start')
    const { compactionResult, consecutiveFailures } = await deps.autocompact(
      messagesForQuery,
      toolUseContext,
      {
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        forkContextMessages: messagesForQuery,
      },
      querySource,
      tracking,
      snipTokensFreed,
    )
    queryCheckpoint('query_autocompact_end')

    let pendingDocumentCompaction: { retry?: () => Message[] } | undefined
    if (compactionResult) {
      const { compacted, withoutHistoricalDocuments } = preserveDocumentsAfterCompact(
        compactionResult, messagesForQuery, params.activeDocumentPromptUuid,
      )
      const {
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionUsage,
      } = compacted

      logEvent('tengu_auto_compact_succeeded', {
        originalMessageCount: messages.length,
        compactedMessageCount:
          compacted.summaryMessages.length +
          (compacted.messagesToKeep?.length ?? 0) +
          compacted.attachments.length +
          compacted.hookResults.length,
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionInputTokens: compactionUsage?.input_tokens,
        compactionOutputTokens: compactionUsage?.output_tokens,
        compactionCacheReadTokens:
          compactionUsage?.cache_read_input_tokens ?? 0,
        compactionCacheCreationTokens:
          compactionUsage?.cache_creation_input_tokens ?? 0,
        compactionTotalTokens: compactionUsage
          ? compactionUsage.input_tokens +
            (compactionUsage.cache_creation_input_tokens ?? 0) +
            (compactionUsage.cache_read_input_tokens ?? 0) +
            compactionUsage.output_tokens
          : 0,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // task_budget: capture pre-compact final context window before
      // messagesForQuery is replaced with postCompactMessages below.
      // iterations[-1] is the authoritative final window (post server tool
      // loops); see #304930.
      if (params.taskBudget) {
        const preCompactContext =
          finalContextTokensFromLastResponse(messagesForQuery)
        taskBudgetRemaining = Math.max(
          0,
          (taskBudgetRemaining ?? params.taskBudget.total) - preCompactContext,
        )
      }

      // Reset on every compact so turnCounter/turnId reflect the MOST RECENT
      // compact. recompactionInfo (autoCompact.ts:190) already captured the
      // old values for turnsSincePreviousCompact/previousCompactTurnId before
      // the call, so this reset doesn't lose those.
      tracking = {
        compacted: true,
        turnId: deps.uuid(),
        turnCounter: 0,
        consecutiveFailures: 0,
      }

      const postCompactMessages = buildPostCompactMessages(compacted)

      if (withoutHistoricalDocuments) {
        // Announce completion now and publish only the context used for generation.
        if (reportDocumentCompactionReady) {
          yield { ...compacted.boundaryMarker, subtype: 'compact_ready' }
        }
        pendingDocumentCompaction = { retry: () => buildPostCompactMessages(withoutHistoricalDocuments()) }
      } else {
        yield* postCompactMessages
      }

      // Continue on with the current query call using the post compact messages
      messagesForQuery = postCompactMessages
    } else if (consecutiveFailures !== undefined) {
      // Autocompact failed — propagate failure count so the circuit breaker
      // can stop retrying on the next iteration.
      tracking = {
        ...(tracking ?? { compacted: false, turnId: '', turnCounter: 0 }),
        consecutiveFailures,
      }
    }

    //TODO: no need to set toolUseContext.messages during set-up since it is updated here
    toolUseContext = {
      ...toolUseContext,
      messages: messagesForQuery,
    }

    const assistantMessages: AssistantMessage[] = []
    const toolResults: (UserMessage | AttachmentMessage)[] = []
    // @see https://docs.claude.com/en/docs/build-with-claude/tool-use
    // Note: stop_reason === 'tool_use' is unreliable -- it's not always set correctly.
    // Set during streaming whenever a tool_use block arrives — the sole
    // loop-exit signal. If false after streaming, we're done (modulo stop-hook retry).
    const toolUseBlocks: ToolUseBlock[] = []
    let needsFollowUp = false

    queryCheckpoint('query_setup_start')
    // LOOM PATCH（2026-08-04）verdict 能力启用时禁用边流边执行（spec §5.4-6）：黑名单裁决帧
    // 流尾才到，流中执行会击穿拦截。gate 是 GrowthBook 远程可开项，必须在此静态互斥而非赌它不开。
    const useStreamingToolExecution =
      config.gates.streamingToolExecution && !isBlacklistVerdictCapabilityEnabled()
    let streamingToolExecutor = useStreamingToolExecution
      ? new StreamingToolExecutor(
          toolUseContext.options.tools,
          canUseTool,
          toolUseContext,
        )
      : null

    const appState = toolUseContext.getAppState()
    const permissionMode = appState.toolPermissionContext.mode
    let currentModel = getRuntimeMainLoopModel({
      permissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens:
        permissionMode === 'plan' &&
        doesMostRecentAssistantMessageExceed200k(messagesForQuery),
    })

    queryCheckpoint('query_setup_end')

    // Create fetch wrapper once per query session to avoid memory retention.
    // Each call to createDumpPromptsFetch creates a closure that captures the request body.
    // Creating it once means only the latest request body is retained (~700KB),
    // instead of all request bodies from the session (~500MB for long sessions).
    // Note: agentId is effectively constant during a query() call - it only changes
    // between queries (e.g., /clear command or session resume).
    const dumpPromptsFetch = config.gates.isAnt
      ? createDumpPromptsFetch(toolUseContext.agentId ?? config.sessionId)
      : undefined

    // Block if we've hit the hard blocking limit (only applies when auto-compact is OFF)
    // This reserves space so users can still run /compact manually
    // Skip this check if compaction just happened - the compaction result is already
    // validated to be under the threshold, and tokenCountWithEstimation would use
    // stale input_tokens from kept messages that reflect pre-compaction context size.
    // Same staleness applies to snip: subtract snipTokensFreed (otherwise we'd
    // falsely block in the window where snip brought us under autocompact threshold
    // but the stale usage is still above blocking limit — before this PR that
    // window never existed because autocompact always fired on the stale count).
    // Also skip for compact/session_memory queries — these are forked agents that
    // inherit the full conversation and would deadlock if blocked here (the compact
    // agent needs to run to REDUCE the token count).
    // Also skip when reactive compact is enabled and automatic compaction is
    // allowed — the preempt's synthetic error returns before the API call,
    // so reactive compact would never see a prompt-too-long to react to.
    // Widened to walrus so RC can act as fallback when proactive fails.
    //
    // Same skip for context-collapse: its recoverFromOverflow drains
    // staged collapses on a REAL API 413, then falls through to
    // reactiveCompact. A synthetic preempt here would return before the
    // API call and starve both recovery paths. The isAutoCompactEnabled()
    // conjunct preserves the user's explicit "no automatic anything"
    // config — if they set DISABLE_AUTO_COMPACT, they get the preempt.
    let collapseOwnsIt = false
    if (feature('CONTEXT_COLLAPSE')) {
      collapseOwnsIt =
        (contextCollapse?.isContextCollapseEnabled() ?? false) &&
        isAutoCompactEnabled()
    }
    // Hoist media-recovery gate once per turn. Withholding (inside the
    // stream loop) and recovery (after) must agree; CACHED_MAY_BE_STALE can
    // flip during the 5-30s stream, and withhold-without-recover would eat
    // the message. PTL doesn't hoist because its withholding is ungated —
    // it predates the experiment and is already the control-arm baseline.
    const mediaRecoveryEnabled =
      reactiveCompact?.isReactiveCompactEnabled() ?? false
    if (
      !compactionResult &&
      querySource !== 'compact' &&
      querySource !== 'session_memory' &&
      !(
        reactiveCompact?.isReactiveCompactEnabled() && isAutoCompactEnabled()
      ) &&
      !collapseOwnsIt
    ) {
      const { isAtBlockingLimit } = calculateTokenWarningState(
        tokenCountWithEstimation(messagesForQuery, { forBlockingLimit: true }) - snipTokensFreed,
        toolUseContext.options.mainLoopModel,
      )
      if (isAtBlockingLimit) {
        yield createAssistantAPIErrorMessage({
          content: PROMPT_TOO_LONG_ERROR_MESSAGE,
          error: 'invalid_request',
        })
        return { reason: 'blocking_limit' }
      }
    }

    let attemptWithFallback = true
    let withheldMultimodalBaseFallback = false
    let streamStopReason: string | null = null

    queryCheckpoint('query_api_loop_start')
    try {
      while (attemptWithFallback) {
        attemptWithFallback = false
        withheldMultimodalBaseFallback = false
        streamStopReason = null
        try {
          let streamingFallbackOccured = false
          let hasEmittedSemanticOutput = false
          let hasDocumentRetryOutput = false
          let activeStreamUpstreamId: string | undefined
          const hasRawImagesInAttempt = messagesForQuery.some(
            messageHasRawImageBlocks,
          )
          const attemptDirectBase =
            !hasAttemptedMultimodalBaseFallback &&
            hasRawImagesInAttempt &&
            shouldAttemptDirectBaseModel(currentModel)
          const baseFirstCtx: BaseModelFirstContext | undefined =
            attemptDirectBase ? createBaseModelFirstContext() : undefined
          queryCheckpoint('query_api_streaming_start')
          const callModelParams = {
            messages: prependUserContext(messagesForQuery, userContext, params.turnUserContext),
            systemPrompt: fullSystemPrompt,
            thinkingConfig: toolUseContext.options.thinkingConfig,
            tools: toolUseContext.options.tools,
            signal: toolUseContext.abortController.signal,
            options: {
              async getToolPermissionContext() {
                const appState = toolUseContext.getAppState()
                return appState.toolPermissionContext
              },
              model: currentModel,
              ...(config.gates.fastModeEnabled && {
                fastMode: appState.fastMode,
              }),
              toolChoice: undefined,
              isNonInteractiveSession:
                toolUseContext.options.isNonInteractiveSession,
              fallbackModel,
              onStreamingFallback: () => {
                streamingFallbackOccured = true
              },
              getEditFileContent: createEditFileContentResolver(toolUseContext.readFileState),
              querySource,
              agents: toolUseContext.options.agentDefinitions.activeAgents,
              allowedAgentTypes:
                toolUseContext.options.agentDefinitions.allowedAgentTypes,
              hasAppendSystemPrompt:
                !!toolUseContext.options.appendSystemPrompt,
              maxOutputTokensOverride,
              fetchOverride: dumpPromptsFetch,
              mcpTools: appState.mcp.tools,
              hasPendingMcpServers: appState.mcp.clients.some(
                c => c.type === 'pending',
              ),
              queryTracking,
              effortValue: appState.effortValue,
              advisorModel: appState.advisorModel,
              identitySystemPrompt: toolUseContext.options.identitySystemPrompt,
              skipCacheWrite,
              agentId: toolUseContext.agentId,
              addNotification: toolUseContext.addNotification,
              ...(params.taskBudget && {
                taskBudget: {
                  total: params.taskBudget.total,
                  ...(taskBudgetRemaining !== undefined && {
                    remaining: taskBudgetRemaining,
                  }),
                },
              }),
            },
          }
          const modelStream = baseFirstCtx
            ? wrapGeneratorInBaseModelFirstRequest(
                () => deps.callModel(callModelParams),
                baseFirstCtx,
              )
            : deps.callModel(callModelParams)
          for await (const message of modelStream) {
            const responseFrame = message.type === 'stream_event' ? message.event as {
              type?: string; content_block?: unknown; delta?: unknown
            } | undefined : undefined
            const modelOutput = isModelOutputBlock(responseFrame?.content_block) || isModelOutputBlock(responseFrame?.delta) ||
              (message.type === 'assistant' && !message.isApiErrorMessage &&
                Array.isArray(message.message.content) && message.message.content.some(isModelOutputBlock))
            hasDocumentRetryOutput ||= modelOutput
            const overflow = message.type === 'assistant' && isPromptTooLongMessage(message)
            if (overflow && !attemptedHistoricalDocumentRetry && !hasDocumentRetryOutput &&
                !toolUseContext.abortController.signal.aborted) {
              const onOmitted = params.onHistoricalDocumentsOmitted
              const providerScope = onOmitted ? getDirectProviderThreadState(currentThreadId())?.documentProviderScope : undefined
              const replacements = !pendingDocumentCompaction && providerScope
                ? planCompactedHistoryWithoutDocuments(messagesForQuery, providerScope, params.activeDocumentPromptUuid)
                : undefined
              const retry = pendingDocumentCompaction?.retry
              if (retry || replacements) {
                if (retry) {
                  messagesForQuery = retry()
                  const boundary = messagesForQuery[0]
                  if (reportDocumentCompactionReady && boundary?.type === 'system' && boundary.subtype === 'compact_boundary') {
                    yield { ...boundary, subtype: 'compact_ready' }
                  }
                } else if (replacements) {
                  messagesForQuery = messagesForQuery.map(item => (item.uuid && replacements.get(item.uuid)) || item)
                  onOmitted?.(replacements)
                }
                attemptedHistoricalDocumentRetry = true
                for (const empty of assistantMessages) yield { type: 'tombstone', message: empty }
                assistantMessages.length = 0
                toolUseContext = { ...toolUseContext, messages: messagesForQuery }
                attemptWithFallback = true
                break
              }
            }
            if (pendingDocumentCompaction && (
              modelOutput || responseFrame?.type === 'message_stop' || (message.type === 'assistant' && message.isApiErrorMessage)
            )) {
              yield* messagesForQuery
              pendingDocumentCompaction = undefined
            }
            // We won't use the tool_calls from the first attempt
            // We could.. but then we'd have to merge assistant messages
            // with different ids and double up on full the tool_results
            // 内容拒绝和多模态错误是终态：即使 VCR 已缓冲整条流，也不能把先前收集的工具送入 runTools/续轮。
            // 只清工具候选；纯文字拒绝仍保留已收到的正文。
            const rejectedToolCandidates = message.type === 'assistant'
              && message.isApiErrorMessage
              && (message.message.stop_reason === 'refusal'
                || isMultimodalApiError({ message: message.errorDetails }))
              && toolUseBlocks.length > 0
            if (streamingFallbackOccured || rejectedToolCandidates) {
              // Yield tombstones for orphaned messages so they're removed from UI and transcript.
              // These partial messages (especially thinking blocks) have invalid signatures
              // that would cause "thinking blocks cannot be modified" API errors.
              const discardReason = streamingFallbackOccured ? 'stream_retry' : 'content_refusal'
              const tombstonedUpstreamIds = new Set<string>()
              for (const msg of assistantMessages) {
                if (typeof msg.message?.id === 'string' && msg.message.id) {
                  tombstonedUpstreamIds.add(msg.message.id)
                }
                yield {
                  type: 'tombstone' as const,
                  message: msg,
                  discardReason,
                } as unknown as Message
              }
              if (
                isDirectProviderMode() &&
                activeStreamUpstreamId &&
                !tombstonedUpstreamIds.has(activeStreamUpstreamId)
              ) {
                // Single-block stream retried/terminated before content_block_stop:
                // partial_assistant_text was already emitted to the host under activeStreamUpstreamId
                // even though no completed AssistantMessage reached assistantMessages yet.
                yield {
                  type: 'tombstone' as const,
                  message: {
                    type: 'assistant' as const,
                    message: { id: activeStreamUpstreamId },
                  },
                  discardReason,
                } as unknown as Message
              }
              activeStreamUpstreamId = undefined
              logEvent('tengu_orphaned_messages_tombstoned', {
                orphanedMessageCount: assistantMessages.length,
                queryChainId: queryChainIdForAnalytics,
                queryDepth: queryTracking.depth,
              })

              assistantMessages.length = 0
              toolResults.length = 0
              toolUseBlocks.length = 0
              needsFollowUp = false
              // 只有重发会作废上一尝试的输出。终态错误清工具后仍须保留语义输出记录，
              // 避免把已发出 tool_use 的拒图错误误判为零输出，再自动进入两阶段回退。
              if (streamingFallbackOccured) hasEmittedSemanticOutput = false
              withheldMultimodalBaseFallback = false

              // Discard pending results from the failed streaming attempt and create
              // a fresh executor. This prevents orphan tool_results (with old tool_use_ids)
              // from being yielded after the fallback response arrives.
              if (streamingToolExecutor) {
                streamingToolExecutor.discard()
                streamingToolExecutor = new StreamingToolExecutor(
                  toolUseContext.options.tools,
                  canUseTool,
                  toolUseContext,
                )
              }

              // LOOM PATCH（2026-07-27）：一次性语义 —— 这个分支作废的是「上一次
              // 尝试的产出」，只该在恢复后的第一条消息上跑一次。不重置的话它会对
              // 后续每一条消息重复清空 toolResults / toolUseBlocks 并重建 executor，
              // 把恢复尝试自己正在收集的工具状态一起清掉。
              // 之所以此前没暴露：非流式回落只 yield 一条 assistant message，分支
              // 天然只执行一次；看门狗重发流式会 yield 一整串消息，第二条起就踩到。
              streamingFallbackOccured = false
            }
            if (message.type === 'stream_event') {
              const streamEv = message.event as {
                type?: string
                message?: { id?: string }
                delta?: { stop_reason?: unknown }
              } | undefined
              const evType = streamEv?.type
              if (evType === 'message_start' && typeof streamEv?.message?.id === 'string' && streamEv.message.id) {
                activeStreamUpstreamId = streamEv.message.id
              } else if (evType === 'message_delta' && typeof streamEv?.delta?.stop_reason === 'string') {
                streamStopReason = streamEv.delta.stop_reason
              } else if (evType === 'message_stop') {
                activeStreamUpstreamId = undefined
              }
              if (
                evType === 'content_block_start' ||
                evType === 'content_block_delta' ||
                evType === 'content_block_stop'
              ) {
                hasEmittedSemanticOutput = true
              }
            } else if (
              message.type === 'assistant' &&
              !message.isApiErrorMessage &&
              Array.isArray(message.message?.content) &&
              message.message.content.length > 0
            ) {
              hasEmittedSemanticOutput = true
            }
            // Backfill tool_use inputs on a cloned message before yield so
            // SDK stream output and transcript serialization see legacy/derived
            // fields. The original `message` is left untouched for
            // assistantMessages.push below — it flows back to the API and
            // mutating it would break prompt caching (byte mismatch).
            let yieldMessage: typeof message = message
            if (message.type === 'assistant') {
              let clonedContent: typeof message.message.content | undefined
              for (let i = 0; i < message.message.content.length; i++) {
                const block = message.message.content[i]!
                if (
                  block.type === 'tool_use' &&
                  typeof block.input === 'object' &&
                  block.input !== null
                ) {
                  const tool = findToolByName(
                    toolUseContext.options.tools,
                    block.name,
                  )
                  if (tool?.backfillObservableInput) {
                    const originalInput = block.input as Record<string, unknown>
                    const inputCopy = { ...originalInput }
                    tool.backfillObservableInput(inputCopy)
                    // Only yield a clone when backfill ADDED fields; skip if
                    // it only OVERWROTE existing ones (e.g. file tools
                    // expanding file_path). Overwrites change the serialized
                    // transcript and break VCR fixture hashes on resume,
                    // while adding nothing the SDK stream needs — hooks get
                    // the expanded path via toolExecution.ts separately.
                    const addedFields = Object.keys(inputCopy).some(
                      k => !(k in originalInput),
                    )
                    if (addedFields) {
                      clonedContent ??= [...message.message.content]
                      clonedContent[i] = { ...block, input: inputCopy }
                    }
                  }
                }
              }
              if (clonedContent) {
                yieldMessage = {
                  ...message,
                  message: { ...message.message, content: clonedContent },
                }
              }
            }
            // Withhold recoverable errors (prompt-too-long, max-output-tokens)
            // until we know whether recovery (collapse drain / reactive
            // compact / truncation retry) can succeed. Still pushed to
            // assistantMessages so the recovery checks below find them.
            // Either subsystem's withhold is sufficient — they're
            // independent so turning one off doesn't break the other's
            // recovery path.
            //
            // feature() only works in if/ternary conditions (bun:bundle
            // tree-shaking constraint), so the collapse check is nested
            // rather than composed.
            let withheld = false
            if (feature('CONTEXT_COLLAPSE')) {
              if (
                contextCollapse?.isWithheldPromptTooLong(
                  message,
                  isPromptTooLongMessage,
                  querySource,
                )
              ) {
                withheld = true
              }
            }
            if (reactiveCompact?.isWithheldPromptTooLong(message)) {
              withheld = true
            }
            if (
              mediaRecoveryEnabled &&
              reactiveCompact?.isWithheldMediaSizeError(message)
            ) {
              withheld = true
            }
            if (isWithheldMaxOutputTokens(message)) {
              withheld = true
            }
            if (isWithheldStreamRepetition(message)) {
              withheld = true
            }
            const requestCarriedOutboundImages =
              baseFirstCtx !== undefined &&
              (baseFirstCtx.outboundChecked
                ? baseFirstCtx.carriedImages
                : hasRawImagesInAttempt)
            const isBaseModelUnsupportedError =
              message.type === 'assistant' &&
              Boolean(message.isApiErrorMessage) &&
              (baseFirstCtx?.error?.reason ===
                MULTIMODAL_REASON_BASE_MODEL_UNSUPPORTED ||
                isMultimodalBaseModelUnsupportedMessage(message))
            if (
              attemptDirectBase &&
              requestCarriedOutboundImages &&
              isBaseModelUnsupportedError
            ) {
              // 只要确认是 direct_base 含图请求触发了基座拒图，无论当前轮是否因已产生部分输出而无法
              // 无感重入，都立即将该模型路由切为 fallback_two_phase，避免后续轮次继续重复失败首试。
              markBaseModelImageUnsupported(currentModel)
              if (
                !hasAttemptedMultimodalBaseFallback &&
                !hasEmittedSemanticOutput &&
                toolUseBlocks.length === 0 &&
                toolResults.length === 0 &&
                !toolUseContext.abortController.signal.aborted
              ) {
                withheld = true
                withheldMultimodalBaseFallback = true
              }
            }
            if (!withheld) {
              yield yieldMessage
            }
            if (message.type === 'assistant') {
              assistantMessages.push(message)

              const msgToolUseBlocks = message.message.content.filter(
                content => content.type === 'tool_use',
              ) as ToolUseBlock[]
              if (msgToolUseBlocks.length > 0) {
                toolUseBlocks.push(...msgToolUseBlocks)
                needsFollowUp = true
              }

              if (
                streamingToolExecutor &&
                !toolUseContext.abortController.signal.aborted
              ) {
                for (const toolBlock of msgToolUseBlocks) {
                  streamingToolExecutor.addTool(toolBlock, message)
                }
              }
            }

            if (
              streamingToolExecutor &&
              !toolUseContext.abortController.signal.aborted
            ) {
              for (const result of streamingToolExecutor.getCompletedResults()) {
                if (result.message) {
                  yield result.message
                  toolResults.push(
                    ...normalizeMessagesForAPI(
                      [result.message],
                      toolUseContext.options.tools,
                    ).filter(_ => _.type === 'user'),
                  )
                }
              }
            }
          }
          queryCheckpoint('query_api_streaming_end')
          if (attemptWithFallback) continue

          // Yield deferred microcompact boundary message using actual API-reported
          // token deletion count instead of client-side estimates.
          // Entire block gated behind feature() so the excluded string
          // is eliminated from external builds.
          if (feature('CACHED_MICROCOMPACT') && pendingCacheEdits) {
            const lastAssistant = assistantMessages.at(-1)
            // The API field is cumulative/sticky across requests, so we
            // subtract the baseline captured before this request to get the delta.
            const usage = lastAssistant?.message.usage
            const cumulativeDeleted = usage
              ? ((usage as unknown as Record<string, number>)
                  .cache_deleted_input_tokens ?? 0)
              : 0
            const deletedTokens = Math.max(
              0,
              cumulativeDeleted - pendingCacheEdits.baselineCacheDeletedTokens,
            )
            if (deletedTokens > 0) {
              yield createMicrocompactBoundaryMessage(
                pendingCacheEdits.trigger,
                0,
                deletedTokens,
                pendingCacheEdits.deletedToolIds,
                [],
              )
            }
          }
        } catch (innerError) {
          if (innerError instanceof FallbackTriggeredError && fallbackModel) {
            // Fallback was triggered - switch model and retry
            currentModel = fallbackModel
            attemptWithFallback = true

            // Clear assistant messages since we'll retry the entire request
            yield* yieldMissingToolResultBlocks(
              assistantMessages,
              'Model fallback triggered',
            )
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false

            // Discard pending results from the failed attempt and create a
            // fresh executor. This prevents orphan tool_results (with old
            // tool_use_ids) from leaking into the retry.
            if (streamingToolExecutor) {
              streamingToolExecutor.discard()
              streamingToolExecutor = new StreamingToolExecutor(
                toolUseContext.options.tools,
                canUseTool,
                toolUseContext,
              )
            }

            // Update tool use context with new model
            toolUseContext.options.mainLoopModel = fallbackModel

            // Thinking signatures are model-bound: replaying a protected-thinking
            // block (e.g. capybara) to an unprotected fallback (e.g. opus) 400s.
            // Strip before retry so the fallback model gets clean history.
            if (process.env.USER_TYPE === 'ant') {
              messagesForQuery = stripSignatureBlocks(messagesForQuery)
            }

            // Log the fallback event
            logEvent('tengu_model_fallback_triggered', {
              original_model:
                innerError.originalModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              fallback_model:
                fallbackModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              entrypoint:
                'cli' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              queryChainId: queryChainIdForAnalytics,
              queryDepth: queryTracking.depth,
            })

            // Yield system message about fallback — use 'warning' level so
            // users see the notification without needing verbose mode
            yield createSystemMessage(
              `Switched to ${renderModelName(innerError.fallbackModel)} due to high demand for ${renderModelName(innerError.originalModel)}`,
              'warning',
            )

            continue
          }
          throw innerError
        }
      }
    } catch (error) {
      if (pendingDocumentCompaction) yield* messagesForQuery
      logError(error)
      const errorMessage =
        error instanceof Error ? error.message : String(error)
      logEvent('tengu_query_error', {
        assistantMessages: assistantMessages.length,
        toolUses: assistantMessages.flatMap(_ =>
          _.message.content.filter(content => content.type === 'tool_use'),
        ).length,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // Handle image size/resize errors with user-friendly messages
      if (
        error instanceof ImageSizeError ||
        error instanceof ImageResizeError
      ) {
        yield createAssistantAPIErrorMessage({
          content: error.message,
        })
        return { reason: 'image_error' }
      }

      // Generally queryModelWithStreaming should not throw errors but instead
      // yield them as synthetic assistant messages. However if it does throw
      // due to a bug, we may end up in a state where we have already emitted
      // a tool_use block but will stop before emitting the tool_result.
      yield* yieldMissingToolResultBlocks(assistantMessages, errorMessage)

      // Surface the real error instead of a misleading "[Request interrupted
      // by user]" — this path is a model/runtime failure, not a user action.
      // SDK consumers were seeing phantom interrupts on e.g. Node 18's missing
      // Array.prototype.with(), masking the actual cause.
      yield createAssistantAPIErrorMessage({
        content: errorMessage,
      })

      // To help track down bugs, log loudly for ants
      logAntError('Query error', error)
      return { reason: 'model_error', error }
    }
    if (pendingDocumentCompaction) yield* messagesForQuery

    // Execute post-sampling hooks after model response is complete
    if (assistantMessages.length > 0 && !withheldMultimodalBaseFallback) {
      void executePostSamplingHooks(
        [...messagesForQuery, ...assistantMessages],
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
      )
    }

    // We need to handle a streaming abort before anything else.
    // When using streamingToolExecutor, we must consume getRemainingResults() so the
    // executor can generate synthetic tool_result blocks for queued/in-progress tools.
    // Without this, tool_use blocks would lack matching tool_result blocks.
    if (toolUseContext.abortController.signal.aborted) {
      if (streamingToolExecutor) {
        // Consume remaining results - executor generates synthetic tool_results for
        // aborted tools since it checks the abort signal in executeTool()
        for await (const update of streamingToolExecutor.getRemainingResults()) {
          if (update.message) {
            yield update.message
          }
        }
      } else {
        yield* yieldMissingToolResultBlocks(
          assistantMessages,
          'Interrupted by user',
        )
      }
      // M1.5 stub: computerUse cleanup removed (ANT-only, CHICAGO_MCP feature)

      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      //
      // LOOM PATCH（spec 2026-08-14-background-task-intent-and-stop-entry-design §5.5）：
      // 只有「转向」跳过注入（用户紧接着发了新消息，标记是噪声）；「停止 / 拆除」照常注入 ——
      // 那之后什么都没有，缺了标记下一轮模型按错误的停止原因行动。
      // 注入不再意味着产 error_during_execution：那个捆绑已由 queryHelpers 的 carve-out 解开。
      if (shouldInjectInterruptMarker(toolUseContext.abortController.signal.reason)) {
        yield createUserInterruptionMessage({
          toolUse: false,
        })
      }
      return { reason: 'aborted_streaming' }
    }

    // Yield tool use summary from previous turn — haiku (~1s) resolved during model streaming (5-30s)
    if (pendingToolUseSummary) {
      const summary = await pendingToolUseSummary
      if (summary) {
        yield summary
      }
    }

    if (!needsFollowUp) {
      const lastMessage = assistantMessages.at(-1)

      // LOOM PATCH (multimodal base-first, spec 2026-11-09 §4.3):
      // 当 direct_base 首次尝试因基座模型不支持图片返回 -32052 (reason="base_model_unsupported")、
      // 且尚未产出任何有效语义内容（text/thinking/tool_use）、未执行工具、signal 未取消、且本逻辑
      // 请求尚未执行过此降级时，扣留该错误消息并标记当前模型路由切入 fallback_two_phase，
      // 重新进入循环顶部走 prepareImagesForOutbound（阶段一图片解析 + 阶段二纯文本主请求）。
      if (withheldMultimodalBaseFallback && lastMessage) {
        if (
          !hasAttemptedMultimodalBaseFallback &&
          toolUseBlocks.length === 0 &&
          toolResults.length === 0 &&
          !toolUseContext.abortController.signal.aborted
        ) {
          markBaseModelImageUnsupported(currentModel)
          const next: State = {
            messages: compactionResult ? messagesForQuery : messages,
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact,
            hasAttemptedMultimodalBaseFallback: true,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: {
              reason: 'multimodal_base_fallback',
            } as unknown as Continue,
          }
          state = next
          continue
        }
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'image_error' }
      }

      // Prompt-too-long recovery: the streaming loop withheld the error
      // (see withheldByCollapse / withheldByReactive above). Try collapse
      // drain first (cheap, keeps granular context), then reactive compact
      // (full summary). Single-shot on each — if a retry still 413's,
      // the next stage handles it or the error surfaces.
      const isWithheld413 =
        lastMessage?.type === 'assistant' &&
        lastMessage.isApiErrorMessage &&
        isPromptTooLongMessage(lastMessage)
      // Media-size rejections (image/PDF/many-image) are recoverable via
      // reactive compact's strip-retry. Unlike PTL, media errors skip the
      // collapse drain — collapse doesn't strip images. mediaRecoveryEnabled
      // is the hoisted gate from before the stream loop (same value as the
      // withholding check — these two must agree or a withheld message is
      // lost). If the oversized media is in the preserved tail, the
      // post-compact turn will media-error again; hasAttemptedReactiveCompact
      // prevents a spiral and the error surfaces.
      const isWithheldMedia =
        mediaRecoveryEnabled &&
        reactiveCompact?.isWithheldMediaSizeError(lastMessage)
      if (isWithheld413) {
        // First: drain all staged context-collapses. Gated on the PREVIOUS
        // transition not being collapse_drain_retry — if we already drained
        // and the retry still 413'd, fall through to reactive compact.
        if (
          feature('CONTEXT_COLLAPSE') &&
          contextCollapse &&
          state.transition?.reason !== 'collapse_drain_retry'
        ) {
          const drained = contextCollapse.recoverFromOverflow(
            messagesForQuery,
            querySource,
          )
          if (drained.committed > 0) {
            const next: State = {
              messages: drained.messages,
              toolUseContext,
              autoCompactTracking: tracking,
              maxOutputTokensRecoveryCount,
              hasAttemptedReactiveCompact,
              hasAttemptedMultimodalBaseFallback,
              maxOutputTokensOverride: undefined,
              pendingToolUseSummary: undefined,
              stopHookActive: undefined,
              turnCount,
              transition: {
                reason: 'collapse_drain_retry',
                committed: drained.committed,
              },
            }
            state = next
            continue
          }
        }
      }
      if ((isWithheld413 || isWithheldMedia) && reactiveCompact) {
        const compacted = await reactiveCompact.tryReactiveCompact({
          hasAttempted: hasAttemptedReactiveCompact,
          querySource,
          aborted: toolUseContext.abortController.signal.aborted,
          messages: messagesForQuery,
          cacheSafeParams: {
            systemPrompt,
            userContext,
            systemContext,
            toolUseContext,
            forkContextMessages: messagesForQuery,
          },
        })

        if (compacted) {
          // task_budget: same carryover as the proactive path above.
          // messagesForQuery still holds the pre-compact array here (the
          // 413-failed attempt's input).
          if (params.taskBudget) {
            const preCompactContext =
              finalContextTokensFromLastResponse(messagesForQuery)
            taskBudgetRemaining = Math.max(
              0,
              (taskBudgetRemaining ?? params.taskBudget.total) -
                preCompactContext,
            )
          }

          const postCompactMessages = buildPostCompactMessages(
            preserveDocumentsAfterCompact(compacted, messagesForQuery, params.activeDocumentPromptUuid).compacted,
          )
          for (const msg of postCompactMessages) {
            yield msg
          }
          const next: State = {
            messages: postCompactMessages,
            toolUseContext,
            autoCompactTracking: undefined,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact: true,
            hasAttemptedMultimodalBaseFallback,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'reactive_compact_retry' },
          }
          state = next
          continue
        }

        // No recovery — surface the withheld error and exit. Do NOT fall
        // through to stop hooks: the model never produced a valid response,
        // so hooks have nothing meaningful to evaluate. Running stop hooks
        // on prompt-too-long creates a death spiral: error → hook blocking
        // → retry → error → … (the hook injects more tokens each cycle).
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: isWithheldMedia ? 'image_error' : 'prompt_too_long' }
      } else if (feature('CONTEXT_COLLAPSE') && isWithheld413) {
        // reactiveCompact compiled out but contextCollapse withheld and
        // couldn't recover (staged queue empty/stale). Surface. Same
        // early-return rationale — don't fall through to stop hooks.
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'prompt_too_long' }
      }

      // Repetition alone does not establish context pressure. Keep the normal
      // pre-request compaction policy; never reset exhausted retries by compacting.
      if (isWithheldStreamRepetition(lastMessage)) {
        yield streamRepetitionNotice()
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'completed' }
      }

      // Check for max_output_tokens and inject recovery message. The error
      // was withheld from the stream above; only surface it if recovery
      // exhausts.
      if (isWithheldMaxOutputTokens(lastMessage)) {
        // Escalating retry: if we used the capped 8k default and hit the
        // limit, retry the SAME request at 64k — no meta message, no
        // multi-turn dance. This fires once per turn (guarded by the
        // override check), then falls through to multi-turn recovery if
        // 64k also hits the cap.
        // 3P default: false (not validated on Bedrock/Vertex)
        const capEnabled = getFeatureValue_CACHED_MAY_BE_STALE(
          'tengu_otk_slot_v1',
          false,
        )
        if (
          capEnabled &&
          maxOutputTokensOverride === undefined &&
          !process.env.LOOM_MAX_OUTPUT_TOKENS
        ) {
          logEvent('tengu_max_tokens_escalate', {
            escalatedTo: ESCALATED_MAX_TOKENS,
          })
          const next: State = {
            messages: messagesForQuery,
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact,
            hasAttemptedMultimodalBaseFallback,
            maxOutputTokensOverride: ESCALATED_MAX_TOKENS,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'max_output_tokens_escalate' },
          }
          state = next
          continue
        }

        if (maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
          if (isDirectProviderMode()) {
            getDirectProviderThreadState(currentThreadId())?.emit?.({
              type: 'run_recovery',
              kind: 'max_output_tokens',
              attempt: maxOutputTokensRecoveryCount + 1,
              maxAttempts: MAX_OUTPUT_TOKENS_RECOVERY_LIMIT,
            })
          }
          const recoveryMessage = createUserMessage({
            content:
              `Output token limit hit. Resume directly — no apology, no recap of what you were doing. ` +
              `Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.`,
            isMeta: true,
          })

          const next: State = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              recoveryMessage,
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
            hasAttemptedReactiveCompact,
            hasAttemptedMultimodalBaseFallback,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: {
              reason: 'max_output_tokens_recovery',
              attempt: maxOutputTokensRecoveryCount + 1,
            },
          }
          state = next
          continue
        }

        // Recovery exhausted — surface the withheld error now.
        yield lastMessage
      }

      // Skip stop hooks when the last message is an API error (rate limit,
      // prompt-too-long, auth failure, etc.). The model never produced a
      // real response — hooks evaluating it create a death spiral:
      // error → hook blocking → retry → error → …
      if (lastMessage?.isApiErrorMessage) {
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'completed' }
      }

      // LOOM PATCH: Direct-provider empty-response guard & bounded self-recovery.
      // When the model ends the turn (needsFollowUp === false) without emitting any
      // visible non-whitespace text block (0 content blocks, empty/whitespace text,
      // or thinking-only), recover once with a meta prompt and fail closed as
      // stream_interrupted if still empty — unless the immediately preceding tool
      // batch was exclusively a valid submit_result submission.
      if (
        isDirectProviderMode() &&
        !toolUseContext.abortController.signal.aborted &&
        !hasVisibleAssistantText(assistantMessages) &&
        !lastToolBatchSubmittedValidResult
      ) {
        for (const msg of assistantMessages) {
          yield {
            type: 'tombstone' as const,
            message: msg,
            discardReason: 'stream_retry',
          } as unknown as Message
        }
        const dpState = getDirectProviderThreadState(currentThreadId())
        if (emptyResponseRecoveryCount < MAX_EMPTY_RESPONSE_RECOVERY_LIMIT) {
          emptyResponseRecoveryCount += 1
          dpState?.emit?.({
            type: 'run_recovery',
            kind: 'empty_response',
            attempt: emptyResponseRecoveryCount,
            maxAttempts: MAX_EMPTY_RESPONSE_RECOVERY_LIMIT,
          })
          const recoveryPrompt = buildEmptyResponseRecoveryPrompt(executedToolsInRun)
          const recoveryMessage = createUserMessage({
            content: recoveryPrompt,
            isMeta: true,
          })
          lastToolBatchSubmittedValidResult = false
          const next: State = {
            messages: [...messagesForQuery, recoveryMessage],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact,
            hasAttemptedMultimodalBaseFallback,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: {
              reason: 'empty_response_recovery',
              attempt: emptyResponseRecoveryCount,
            } as unknown as Continue,
          }
          state = next
          continue
        }
        const stopDiag = streamStopReason ?? lastMessage?.message?.stop_reason ?? 'none'
        const shapeDiag =
          assistantMessages.length === 0
            ? 'no_content_blocks'
            : hasOnlyThinkingAssistantBlocks(assistantMessages)
              ? 'thinking_only'
              : 'blank_text'
        const emptyErrorMessage = createAssistantAPIErrorMessage({
          content: `${API_ERROR_MESSAGE_PREFIX}: Model ended the turn with an empty response after recovery retry (stop_reason=${stopDiag}, shape=${shapeDiag}).`,
          apiError: 'stream_interrupted',
          error: 'unknown',
        })
        yield emptyErrorMessage
        void executeStopFailureHooks(emptyErrorMessage, toolUseContext)
        return { reason: 'completed' }
      }

      const stopHookResult = yield* handleStopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
      )

      if (stopHookResult.preventContinuation) {
        return { reason: 'stop_hook_prevented' }
      }

      if (stopHookResult.blockingErrors.length > 0) {
        const next: State = {
          messages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...stopHookResult.blockingErrors,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          // Preserve the reactive compact guard — if compact already ran and
          // couldn't recover from prompt-too-long, retrying after a stop-hook
          // blocking error will produce the same result. Resetting to false
          // here caused an infinite loop: compact → still too long → error →
          // stop hook blocking → compact → … burning thousands of API calls.
          hasAttemptedReactiveCompact,
          maxOutputTokensOverride: undefined,
          pendingToolUseSummary: undefined,
          stopHookActive: true,
          turnCount,
          transition: { reason: 'stop_hook_blocking' },
        }
        state = next
        continue
      }

      if (feature('TOKEN_BUDGET')) {
        const decision = checkTokenBudget(
          budgetTracker!,
          toolUseContext.agentId,
          getCurrentTurnTokenBudget(),
          getTurnOutputTokens(),
        )

        if (decision.action === 'continue') {
          incrementBudgetContinuationCount()
          logForDebugging(
            `Token budget continuation #${decision.continuationCount}: ${decision.pct}% (${decision.turnTokens.toLocaleString()} / ${decision.budget.toLocaleString()})`,
          )
          state = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              createUserMessage({
                content: decision.nudgeMessage,
                isMeta: true,
              }),
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            hasAttemptedReactiveCompact: false,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'token_budget_continuation' },
          }
          continue
        }

        if (decision.completionEvent) {
          if (decision.completionEvent.diminishingReturns) {
            logForDebugging(
              `Token budget early stop: diminishing returns at ${decision.completionEvent.pct}%`,
            )
          }
          logEvent('tengu_token_budget_completed', {
            ...decision.completionEvent,
            queryChainId: queryChainIdForAnalytics,
            queryDepth: queryTracking.depth,
          })
        }
      }

      return { reason: 'completed' }
    }

    let shouldPreventContinuation = false
    let updatedToolUseContext = toolUseContext

    queryCheckpoint('query_tool_execution_start')

    // LOOM PATCH（2026-08-04）黑名单裁决分流（spec §5.4）：runTools 前按 tool_use_id 消费
    // registry。部分命中 → blocked 合成拦截 result、allowed 正常执行、loop 继续；全部命中 →
    // 走正常收尾停止本轮。streamingToolExecutor 经能力互斥在 verdict 场景恒 null，故流式路不分流。
    // 配对键空间按承载消息的 requestId 定位（隧道合成 Response 回显 request-id 头 → SDK →
    // message.requestId，与写入侧 clientRequestId 字节相同；blacklistVerdict.ts registryKey 注释）。
    const { blocked: verdictBlocked, allowed: allowedToolUseBlocks } =
      partitionBlockedToolUses(
        toolUseBlocks,
        block =>
          findOwningAssistantMessage(assistantMessages, block.id)?.requestId as
            | string
            | undefined,
      )
    // 互斥不变式的运行时守卫（此前只由 useStreamingToolExecution 那行表达式「安排」，无人校验）：
    // 两侧同时成立意味着黑名单命令已经边流边执行完了，而我们正要为同一个 tool_use_id 再合成
    // 一条拦截 result —— 下一轮请求会带着重复的 tool_result 块直接 400，且历史谎称命令被拦。
    // 判据同源之后此分支不可达，留作结构性哨兵：被击穿时至少响一声，而不是静默产坏历史。
    if (streamingToolExecutor && verdictBlocked.length > 0) {
      logError(
        new Error(
          `[blacklistVerdict] streaming tool execution ran while ${verdictBlocked.length} verdict block(s) applied — mutual exclusion breached`,
        ),
      )
    }
    const blockedResultMessages: UserMessage[] = []
    for (const { block, entry } of verdictBlocked) {
      // 归属按「承载该 tool_use 的那条 assistant 消息」，与 runTools 同规则（并行 tool_use 时
      // 流式路每块一条消息，取 at(-1) 会让除末块外全部错挂 parentUuid）
      const owner = findOwningAssistantMessage(assistantMessages, block.id)
      const ownerMessageId = String(owner?.message?.id ?? '')
      const blockedMessage = buildBlockedToolResultMessage(
        block,
        entry,
        owner?.uuid as UUID | undefined,
      )
      yield blockedMessage
      blockedResultMessages.push(blockedMessage)
      // 策略 deny 与其余 deny 类（权限拒绝 / hook deny / 校验失败）走同一审计口径——
      // logPermissionDecision 是权限决策日志的唯一入口（permissionLogging.ts），一次拿到
      // tool_decision OTel、tengu_tool_use_denied_in_config（config 源看板不再少计黑名单拒绝）
      // 与 toolUseContext.toolDecisions 登记；手写双发会与它的字段形状漂移。
      const tool = findToolByName(toolUseContext.options.tools, block.name)
      const sanitizedToolName = sanitizeToolNameForAnalytics(block.name)
      if (tool) {
        logPermissionDecision(
          {
            tool,
            input: block.input,
            toolUseContext,
            messageId: ownerMessageId,
            toolUseID: block.id,
          },
          { decision: 'reject', source: 'config' },
        )
        // logPermissionDecision 顺带把决策登记进会话级 toolDecisions，而配对的清理
        // （toolExecution 的 runToolUse finally 里 delete）对被拦工具永不可达 —— 它们根本不进
        // 执行器。不补这一下，长会话里每条被拦 tool_use 都留一个永不回收的条目，且以
        // has() 判「决策在途 / 已处理」的消费方会看到永久 stale 的登记，而其他所有路径保证的
        // 是「记完即清」。
        toolUseContext.toolDecisions?.delete(block.id)
      } else {
        // 理论不可达（黑名单只拦真实注册的工具）；万一命中，至少不丢 tool_decision 审计流
        void logOTelEvent('tool_decision', {
          decision: 'reject',
          source: 'config',
          tool_name: sanitizedToolName,
        })
      }
      // 黑名单专属判别事件；messageID 对齐 toolExecution.ts 同名事件的字段形状，
      // 看板消费方可与其余拒绝行按 messageID join
      logEvent('tengu_tool_use_can_use_tool_rejected', {
        messageID:
          ownerMessageId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        toolName: sanitizedToolName,
        queryChainId:
          queryTracking.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        queryDepth: queryTracking.depth,
        blockedBy:
          'shell_blacklist' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
    }
    if (blockedResultMessages.length > 0) {
      // 批量归一化一次（normalizeMessagesForAPI 每次调用都重建工具名 Set 等前置结构，
      // 逐条调用是纯重复开销；对新构造的纯文本 tool_result 语义等价）
      toolResults.push(
        ...normalizeMessagesForAPI(
          blockedResultMessages,
          toolUseContext.options.tools,
        ).filter(_ => _.type === 'user'),
      )
    }

    if (toolUseBlocks.length > 0 && allowedToolUseBlocks.length === 0) {
      // LOOM PATCH（2026-08-04）全部命中 → 本轮不再调模型（spec §5.4-3）。所有 tool_use 均已合成
      // 拦截 result，协议上 turn 完整。
      //
      // ⚠️ 不能就地 `return { reason: 'completed' }`：那会跳过 handleStopHooks 承载的整套 turn
      // 收尾（用户 Stop/SubagentStop hooks、preventContinuation/blocking 语义、memory extraction、
      // /btw 快照）。既有的「API error 跳过 stop hooks」豁免不适用于此——那条的理由是模型没
      // 产出真实响应会形成死循环，而这里模型产出了完整响应且拦截结果已落历史。
      //
      // TOKEN_BUDGET 的预算续轮（!needsFollowUp 收尾路的 checkTokenBudget）在此**刻意不跑**：
      // 这是策略停止而非提前完成——自动续轮会让「本轮已停止」的 error_notice 变成谎言，还会
      // 推着模型对着黑名单反复撞墙重试烧预算（同 hasAttemptedReactiveCompact 注释记载的
      // 自动重试死循环教训）。预算欠费随本轮策略性终止一并接受。
      queryCheckpoint('query_tool_execution_end')

      // 用户在本轮 yield 挂起点（上面逐条 blocked result）按下中断时，abort 必须按中断收尾，
      // 不能被伪装成策略停止：否则会话历史缺「[Request interrupted by user]」标记、改呈
      // 「策略拦截，可调整后继续」，下一轮模型按错误的停止原因行动，stop-hook 副作用
      // （/btw 快照、memory extraction）也会在用户已打断后照跑。判据与形状均复刻本文件
      // 工具执行后的既有 abort 分支（转向时省略打断消息，同源）。判据见 utils/abortReason.ts
      // 的 shouldInjectInterruptMarker（比特 C）。
      if (toolUseContext.abortController.signal.aborted) {
        if (shouldInjectInterruptMarker(toolUseContext.abortController.signal.reason)) {
          yield createUserInterruptionMessage({ toolUse: true })
        }
        return { reason: 'aborted_tools' }
      }

      const blockedRules = verdictBlocked.map(({ entry }) => entry.matchedRule)

      // toolResults 作尾部消息传入：stop-hook 上下文（/btw 快照、memory extraction、转录）
      // 必须看到拦截 result，否则以悬空 tool_use 结尾，ensureToolResultPairing 会补
      // 「internal error」占位符，把拦截事实洗成伪造的内部错误
      const blockedStopResult = yield* handleStopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
        toolResults,
      )
      // 用户可见的「本轮已停止」信号必须**晚于** handleStopHooks 且只在本轮真正终止时发：
      // 早发（原实现）时 Stop hook 一旦返回 blockingErrors，loop 就带着已经送达宿主的
      // 「本轮已停止。可调整指令后继续。」横幅继续跑模型、继续执行工具——横幅当场变成谎言；
      // 重入轮再次全拦还会再发一条（链路全程无去重）。这与本分支刻意不跑 TOKEN_BUDGET 续轮
      // 的理由是同一条不变式，当时只堵了自动续轮这一个口子。
      const blockedTurnEnded =
        blockedStopResult.preventContinuation ||
        blockedStopResult.blockingErrors.length === 0
      if (blockedTurnEnded) {
        // 主会话：一条用户可见的轮级停止通知。宿主类分派在 emitUserNotice 内部完成
        // （非交互进 SDK 事件队列 → 三宿主横幅；TUI 转 warning 级 system 消息），本处不判宿主
        // —— 此前这里按 getIsNonInteractiveSession 自己分流过一次，已随
        // spec 2026-08-05-tui-error-notice-visibility 塌缩到那个唯一出口。
        //
        // 子代理：内部不发通知（该帧是全局 UI 提示，主 loop 仍在跑时弹它会误导），改发 assistant
        // 文本 —— finalizeAgentTool 只从 assistant 文本提取结果，纯 tool_use 首轮被全拦时父模型
        // 只会收到「子代理无输出」，不知道命中黑名单，多半原样重派形成空转。这条与上面那条
        // 不是同一件事：它是带回父模型的上下文载体，不是给用户看的通知。
        //
        // 两者同受 blockedTurnEnded 门控：blocking 续跑时一条都不发，否则子代理这条
        // 「任务已停止」会留在 agentMessages 里，等续跑以无文本形态中途退出时被
        // finalizeAgentTool 的反向文本扫描捡回去当最终结果，把早已越过的策略停止误报成终态。
        if (!toolUseContext.agentId) {
          emitUserNotice(shellBlacklistBlockedNotice(blockedRules))
        } else {
          yield createAssistantMessage({
            content: `子代理任务已停止：请求的命令命中企业命令黑名单（规则：${formatBlacklistRules(blockedRules)}），无法执行。请换一种不依赖该命令的方式，或告知用户该操作已被策略拦截。`,
            isVirtual: true,
          })
        }
      }
      if (blockedStopResult.preventContinuation) {
        return { reason: 'stop_hook_prevented' }
      }
      // blockingErrors 走与正常收尾同一条重入路径：Stop hook 说「还没完」时继续，
      // 但历史里已带拦截 result，模型看得到被拦的事实、不会原样重发。
      // turnCount 不递增与文本收尾路的 blocking-continue 同模板（那里也不计轮）——blocking
      // 重入的上界靠 stop_hook_active 自限位约定兜（hooks 收到该标志应自行放行），不靠 maxTurns。
      if (blockedStopResult.blockingErrors.length > 0) {
        state = {
          messages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...toolResults,
            ...blockedStopResult.blockingErrors,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          hasAttemptedReactiveCompact,
          maxOutputTokensOverride: undefined,
          pendingToolUseSummary: undefined,
          stopHookActive: true,
          turnCount,
          transition: { reason: 'stop_hook_blocking' },
        }
        continue
      }
      return { reason: 'completed' }
    }

    if (streamingToolExecutor) {
      logEvent('tengu_streaming_tool_execution_used', {
        tool_count: allowedToolUseBlocks.length,
        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    } else {
      logEvent('tengu_streaming_tool_execution_not_used', {
        // 实际交给执行器的数量（被黑名单拦截的不计）——报全量会让采样分析按虚高批量估容量
        tool_count: allowedToolUseBlocks.length,
        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    }

    const toolUpdates = streamingToolExecutor
      ? streamingToolExecutor.getRemainingResults()
      : runTools(allowedToolUseBlocks, assistantMessages, canUseTool, toolUseContext)

    for await (const update of toolUpdates) {
      if (update.message) {
        yield update.message

        if (
          update.message.type === 'attachment' &&
          update.message.attachment.type === 'hook_stopped_continuation'
        ) {
          shouldPreventContinuation = true
        }

        toolResults.push(
          ...normalizeMessagesForAPI(
            [update.message],
            toolUseContext.options.tools,
          ).filter(_ => _.type === 'user'),
        )
      }
      if (update.newContext) {
        updatedToolUseContext = {
          ...update.newContext,
          queryTracking,
        }
      }
    }
    queryCheckpoint('query_tool_execution_end')

    await externalDiscoveryGuard.recordBatch(toolUseBlocks, toolResults)

    // Generate tool use summary after tool batch completes — passed to next recursive call
    let nextPendingToolUseSummary:
      | Promise<ToolUseSummaryMessage | null>
      | undefined
    if (
      config.gates.emitToolUseSummaries &&
      !externalDiscoveryGuard.shouldStop &&
      toolUseBlocks.length > 0 &&
      !toolUseContext.abortController.signal.aborted &&
      !toolUseContext.agentId // subagents don't surface in mobile UI — skip the Haiku call
    ) {
      // Extract the last assistant text block for context
      const lastAssistantMessage = assistantMessages.at(-1)
      let lastAssistantText: string | undefined
      if (lastAssistantMessage) {
        const textBlocks = lastAssistantMessage.message.content.filter(
          block => block.type === 'text',
        )
        if (textBlocks.length > 0) {
          const lastTextBlock = textBlocks.at(-1)
          if (lastTextBlock && 'text' in lastTextBlock) {
            lastAssistantText = lastTextBlock.text
          }
        }
      }

      // Collect tool info for summary generation
      const toolUseIds = toolUseBlocks.map(block => block.id)
      const toolInfoForSummary = toolUseBlocks.map(block => {
        // Find the corresponding tool result
        const toolResult = toolResults.find(
          result =>
            result.type === 'user' &&
            Array.isArray(result.message.content) &&
            result.message.content.some(
              content =>
                content.type === 'tool_result' &&
                content.tool_use_id === block.id,
            ),
        )
        const resultContent =
          toolResult?.type === 'user' &&
          Array.isArray(toolResult.message.content)
            ? toolResult.message.content.find(
                (c): c is ToolResultBlockParam =>
                  c.type === 'tool_result' && c.tool_use_id === block.id,
              )
            : undefined
        return {
          name: block.name,
          input: block.input,
          output:
            resultContent && 'content' in resultContent
              ? resultContent.content
              : null,
        }
      })

      // Fire off summary generation without blocking the next API call
      nextPendingToolUseSummary = generateToolUseSummary({
        tools: toolInfoForSummary,
        signal: toolUseContext.abortController.signal,
        isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
        lastAssistantText,
      })
        .then(summary => {
          if (summary) {
            return createToolUseSummaryMessage(summary, toolUseIds)
          }
          return null
        })
        .catch(() => null)
    }

    // We were aborted during tool calls
    if (toolUseContext.abortController.signal.aborted) {
      // M1.5 stub: computerUse cleanup removed (ANT-only, CHICAGO_MCP feature)
      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      //
      // LOOM PATCH（spec 2026-08-14-background-task-intent-and-stop-entry-design §5.5）：
      // 只有「转向」跳过注入（用户紧接着发了新消息，标记是噪声）；「停止 / 拆除」照常注入 ——
      // 那之后什么都没有，缺了标记下一轮模型按错误的停止原因行动。
      // 注入不再意味着产 error_during_execution：那个捆绑已由 queryHelpers 的 carve-out 解开。
      if (shouldInjectInterruptMarker(toolUseContext.abortController.signal.reason)) {
        yield createUserInterruptionMessage({
          toolUse: true,
        })
      }
      // Check maxTurns before returning when aborted
      const abortStop = maxTurnsStop(turnCount, maxTurns)
      if (abortStop) {
        yield createAttachmentMessage({
          type: 'max_turns_reached',
          ...abortStop,
        })
      }
      return { reason: 'aborted_tools' }
    }

    // If a hook indicated to prevent continuation, stop here
    if (shouldPreventContinuation) {
      return { reason: 'hook_stopped' }
    }

    if (tracking?.compacted) {
      tracking.turnCounter++
      logEvent('tengu_post_autocompact_turn', {
        turnId:
          tracking.turnId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        turnCounter: tracking.turnCounter,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    }

    // Be careful to do this after tool calls are done, because the API
    // will error if we interleave tool_result messages with regular user messages.

    // Instrumentation: Track message count before attachments
    logEvent('tengu_query_before_attachments', {
      messagesForQueryCount: messagesForQuery.length,
      assistantMessagesCount: assistantMessages.length,
      toolResultsCount: toolResults.length,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Get queued commands snapshot before processing attachments.
    // These will be sent as attachments so Claude can respond to them in the current turn.
    //
    // Drain pending notifications. LocalShellTask completions are 'next'
    // (when MONITOR_TOOL is on) and drain without Sleep. Other task types
    // (agent/workflow/framework) still default to 'later' — the Sleep flush
    // covers those. If all task types move to 'next', this branch could go.
    //
    // Slash commands are excluded from mid-turn drain — they must go through
    // processSlashCommand after the turn ends (via useQueueProcessor), not be
    // sent to the model as text. Bash-mode commands are already excluded by
    // INLINE_NOTIFICATION_MODES in getQueuedCommandAttachments.
    //
    // Agent scoping: the queue is a process-global singleton shared by the
    // coordinator and all in-process subagents. Each loop drains only what's
    // addressed to it — main thread drains agentId===undefined, subagents
    // drain their own agentId. User prompts (mode:'prompt') still go to main
    // only; subagents never see the prompt stream.
    // eslint-disable-next-line custom-rules/require-tool-match-name -- ToolUseBlock.name has no aliases
    const sleepRan = toolUseBlocks.some(b => b.name === SLEEP_TOOL_NAME)
    const isMainThread =
      querySource.startsWith('repl_main_thread') || querySource === 'sdk'
    const currentAgentId = toolUseContext.agentId
    const queuedCommandsSnapshot = getCommandsByMaxPriority(
      sleepRan ? 'later' : 'next',
    ).filter(cmd => {
      // Explicitly cancelled task generations remain SDK-only, including late
      // notifications arriving during a newer user turn's Sleep/inline drain.
      if (isTaskNotificationSuppressed(cmd)) return false
      // These notifications own a separate originating turn. Only print may
      // consume them after the current ask exits, even after Sleep drains later.
      if (cmd.reviewContinuation) return false
      if (isSlashCommand(cmd)) return false
      if (isMainThread) return cmd.agentId === undefined
      // Subagents only drain task-notifications addressed to them — never
      // user prompts, even if someone stamps an agentId on one.
      return cmd.mode === 'task-notification' && cmd.agentId === currentAgentId
    })

    for await (const attachment of getAttachmentMessages(
      null,
      updatedToolUseContext,
      null,
      queuedCommandsSnapshot,
      [...messagesForQuery, ...assistantMessages, ...toolResults],
      querySource,
    )) {
      yield attachment
      toolResults.push(attachment)
    }

    // Memory prefetch consume: only if settled and not already consumed on
    // an earlier iteration. If not settled yet, skip (zero-wait) and retry
    // next iteration — the prefetch gets as many chances as there are loop
    // iterations before the turn ends. readFileState (cumulative across
    // iterations) filters out memories the model already Read/Wrote/Edited
    // — including in earlier iterations, which the per-iteration
    // toolUseBlocks array would miss.
    if (
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.settledAt !== null &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      const memoryAttachments = filterDuplicateMemoryAttachments(
        await pendingMemoryPrefetch.promise,
        toolUseContext.readFileState,
      )
      for (const memAttachment of memoryAttachments) {
        const msg = createAttachmentMessage(memAttachment)
        yield msg
        toolResults.push(msg)
      }
      pendingMemoryPrefetch.consumedOnIteration = turnCount - 1
    }


    // Inject prefetched skill discovery. collectSkillDiscoveryPrefetch emits
    // hidden_by_main_turn — true when the prefetch resolved before this point
    // (should be >98% at AKI@250ms / Haiku@573ms vs turn durations of 2-30s).
    if (skillPrefetch && pendingSkillPrefetch) {
      const skillAttachments =
        await skillPrefetch.collectSkillDiscoveryPrefetch(pendingSkillPrefetch)
      for (const att of skillAttachments) {
        const msg = createAttachmentMessage(att)
        yield msg
        toolResults.push(msg)
      }
    }

    // Remove only commands that were actually consumed as attachments.
    // Prompt and task-notification commands are converted to attachments above.
    const consumedCommands = queuedCommandsSnapshot.filter(
      cmd => cmd.mode === 'prompt' || cmd.mode === 'task-notification',
    )
    if (consumedCommands.some(cmd => cmd.mode === 'prompt')) externalDiscoveryGuard.reset()
    if (consumedCommands.length > 0) {
      for (const cmd of consumedCommands) {
        if (cmd.uuid) {
          consumedCommandUuids.push(cmd.uuid)
          notifyCommandLifecycle(cmd.uuid, 'started')
        }
      }
      removeFromQueue(consumedCommands)
    }

    // Instrumentation: Track file change attachments after they're added
    const fileChangeAttachmentCount = count(
      toolResults,
      tr =>
        tr.type === 'attachment' && tr.attachment.type === 'edited_text_file',
    )

    logEvent('tengu_query_after_attachments', {
      totalToolResultsCount: toolResults.length,
      fileChangeAttachmentCount,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Refresh tools between turns so newly-connected MCP servers become available
    if (updatedToolUseContext.options.refreshTools) {
      const refreshedTools = await updatedToolUseContext.options.refreshTools()
      if (refreshedTools !== updatedToolUseContext.options.tools) {
        updatedToolUseContext = {
          ...updatedToolUseContext,
          options: {
            ...updatedToolUseContext.options,
            tools: refreshedTools,
          },
        }
      }
    }

    const toolUseContextWithQueryTracking = {
      ...updatedToolUseContext,
      queryTracking,
    }
    await externalDiscoveryGuard.refreshTools(updatedToolUseContext.options.tools)

    if (externalDiscoveryGuard.shouldStop) {
      // Attachments and catalog refresh await after the earlier abort check.
      if (toolUseContext.abortController.signal.aborted) {
        if (shouldInjectInterruptMarker(toolUseContext.abortController.signal.reason)) {
          yield createUserInterruptionMessage({ toolUse: true })
        }
        return { reason: 'aborted_tools' }
      }
      // The entire batch is drained and paired before stopping. Run cleanup
      // once, but neither Stop-hook blocking nor token budget may reopen this
      // exhausted discovery sequence. New user input starts a fresh request.
      yield* handleStopHooks(
        messagesForQuery, assistantMessages, systemPrompt, userContext,
        systemContext, toolUseContextWithQueryTracking, querySource,
        stopHookActive, toolResults,
      )
      if (toolUseContext.abortController.signal.aborted) return { reason: 'aborted_tools' }
      logForDebugging(`[external_capability_search] stop=external_discovery_exhausted emptyRounds=${externalDiscoveryGuard.emptyRoundCount} chainId=${queryTracking.chainId}`)
      yield createAssistantMessage({ content: EXTERNAL_DISCOVERY_STOP_MESSAGE })
      return { reason: 'completed' }
    }

    // Each time we have tool results and are about to recurse, that's a turn
    const nextTurnCount = turnCount + 1

    // Periodic task summary for `claude ps` — fires mid-turn so a
    // long-running agent still refreshes what it's working on. Gated
    // only on !agentId so every top-level conversation (REPL, SDK, HFI,
    // remote) generates summaries; subagents/forks don't.
    if (feature('BG_SESSIONS')) {
      if (
        !toolUseContext.agentId &&
        taskSummaryModule!.shouldGenerateTaskSummary()
      ) {
        taskSummaryModule!.maybeGenerateTaskSummary({
          systemPrompt,
          userContext,
          systemContext,
          toolUseContext,
          forkContextMessages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...toolResults,
          ],
        })
      }
    }

    // Check if we've reached the max turns limit
    const maxTurnsHit = maxTurnsStop(turnCount, maxTurns)
    if (maxTurnsHit) {
      yield createAttachmentMessage({
        type: 'max_turns_reached',
        ...maxTurnsHit,
      })
      return { reason: 'max_turns', turnCount: maxTurnsHit.turnCount }
    }

    queryCheckpoint('query_recursive_call')
    executedToolsInRun = true
    lastToolBatchSubmittedValidResult =
      isDirectProviderMode() &&
      allowedToolUseBlocks.length > 0 &&
      allowedToolUseBlocks.every(b => b.name === SUBMIT_RESULT_TOOL_NAME) &&
      !getDirectProviderThreadState(currentThreadId())?.unresolvedSubmitError &&
      toolResults.every(
        r =>
          r.type === 'user' &&
          Array.isArray(r.message.content) &&
          r.message.content.every(
            b => b.type !== 'tool_result' || !b.is_error,
          ),
      )
    const next: State = {
      messages: [...messagesForQuery, ...assistantMessages, ...toolResults],
      toolUseContext: toolUseContextWithQueryTracking,
      autoCompactTracking: tracking,
      turnCount: nextTurnCount,
      maxOutputTokensRecoveryCount: 0,
      hasAttemptedReactiveCompact: false,
      pendingToolUseSummary: nextPendingToolUseSummary,
      maxOutputTokensOverride: undefined,
      stopHookActive,
      transition: { reason: 'next_turn' },
    }
    state = next
  } // while (true)
}
