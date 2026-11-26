import { LOOM_PRODUCT_NAME } from '../constants/product.js'
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { Attributes, Meter, MetricOptions } from '@opentelemetry/api'
import type { logs } from '@opentelemetry/api-logs'
import type { LoggerProvider } from '@opentelemetry/sdk-logs'
import type { MeterProvider } from '@opentelemetry/sdk-metrics'
import type { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'
import { realpathSync } from 'fs'
import sumBy from 'lodash-es/sumBy.js'
import { cwd } from 'process'
import type { HookEvent, ModelUsage } from 'src/entrypoints/agentSdkTypes.js'
import type { AgentColorName } from 'src/tools/AgentTool/agentColorManager.js'
import type { HookCallbackMatcher } from 'src/types/hooks.js'
// Indirection for browser-sdk build (package.json "browser" field swaps
// crypto.ts for crypto.browser.ts). Pure leaf re-export of node:crypto —
// zero circular-dep risk. Path-alias import bypasses bootstrap-isolation
// (rule only checks ./ and / prefixes); explicit disable documents intent.
// eslint-disable-next-line custom-rules/bootstrap-isolation
import { randomUUID } from 'src/utils/crypto.js'
import { normalizeFilesystemPath } from 'src/utils/envUtils.js'
// eslint-disable-next-line custom-rules/bootstrap-isolation
import { currentThreadId } from './threadContext.js'
import type { ModelSetting } from 'src/utils/model/model.js'
import type { ModelStrings } from 'src/utils/model/modelStrings.js'
import type { SettingSource } from 'src/utils/settings/constants.js'
import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'
import type { PluginHookMatcher } from 'src/utils/settings/types.js'
import { createSignal } from 'src/utils/signal.js'

// Union type for registered hooks - can be SDK callbacks or native plugin hooks
type RegisteredHookMatcher = HookCallbackMatcher | PluginHookMatcher

import type { SessionId } from 'src/types/ids.js'

// DO NOT ADD MORE STATE HERE - BE JUDICIOUS WITH GLOBAL STATE

// dev: true on entries that came via --dangerously-load-development-channels.
// The allowlist gate checks this per-entry (not the session-wide
// hasDevChannels bit) so passing both flags doesn't let the dev dialog's
// acceptance leak allowlist-bypass to the --channels entries.
export type ChannelEntry =
  | { kind: 'plugin'; name: string; marketplace: string; dev?: boolean }
  | { kind: 'server'; name: string; dev?: boolean }

export type AttributedCounter = {
  add(value: number, additionalAttributes?: Attributes): void
}

type State = {
  originalCwd: string
  // Stable project root - set once at startup (including by --worktree flag),
  // never updated by mid-session EnterWorktreeTool.
  // Use for project identity (history, skills, sessions) not file operations.
  projectRoot: string
  totalCostUSD: number
  totalAPIDuration: number
  totalAPIDurationWithoutRetries: number
  totalToolDuration: number
  turnHookDurationMs: number
  turnToolDurationMs: number
  turnClassifierDurationMs: number
  turnToolCount: number
  turnHookCount: number
  turnClassifierCount: number
  startTime: number
  lastInteractionTime: number
  totalLinesAdded: number
  totalLinesRemoved: number
  hasUnknownModelCost: boolean
  cwd: string
  modelUsage: { [modelName: string]: ModelUsage }
  mainLoopModelOverride: ModelSetting | undefined
  initialMainLoopModel: ModelSetting
  modelStrings: ModelStrings | null
  isInteractive: boolean
  kairosActive: boolean
  // When true, ensureToolResultPairing throws on mismatch instead of
  // repairing with synthetic placeholders. HFI opts in at startup so
  // trajectories fail fast rather than conditioning the model on fake
  // tool_results.
  strictToolResultPairing: boolean
  sdkAgentProgressSummariesEnabled: boolean
  userMsgOptIn: boolean
  clientType: string
  sessionSource: string | undefined
  questionPreviewFormat: 'markdown' | 'html' | undefined
  flagSettingsPath: string | undefined
  flagSettingsInline: Record<string, unknown> | null
  allowedSettingSources: SettingSource[]
  sessionIngressToken: string | null | undefined
  oauthTokenFromFd: string | null | undefined
  apiKeyFromFd: string | null | undefined
  // Telemetry state
  meter: Meter | null
  sessionCounter: AttributedCounter | null
  locCounter: AttributedCounter | null
  prCounter: AttributedCounter | null
  commitCounter: AttributedCounter | null
  costCounter: AttributedCounter | null
  tokenCounter: AttributedCounter | null
  codeEditToolDecisionCounter: AttributedCounter | null
  activeTimeCounter: AttributedCounter | null
  statsStore: { observe(name: string, value: number): void } | null
  sessionId: SessionId
  // Parent session ID for tracking session lineage (e.g., plan mode -> implementation)
  parentSessionId: SessionId | undefined
  // Logger state
  loggerProvider: LoggerProvider | null
  eventLogger: ReturnType<typeof logs.getLogger> | null
  // Meter provider state
  meterProvider: MeterProvider | null
  // Tracer provider state
  tracerProvider: BasicTracerProvider | null
  // Agent color state
  agentColorMap: Map<string, AgentColorName>
  agentColorIndex: number
  // Last API request for bug reports
  lastAPIRequest: Omit<BetaMessageStreamParams, 'messages'> | null
  // Messages from the last API request (ant-only; reference, not clone).
  // Captures the exact post-compaction, CLAUDE.md-injected message set sent
  // to the API so /share's serialized_conversation.json reflects reality.
  lastAPIRequestMessages: BetaMessageStreamParams['messages'] | null
  // Last auto-mode classifier request(s) for /share transcript
  lastClassifierRequests: unknown[] | null
  // CLAUDE.md content cached by context.ts for the auto-mode classifier.
  // Breaks the yoloClassifier → claudemd → filesystem → permissions cycle.
  cachedClaudeMdContent: string | null
  // In-memory error log for recent errors
  inMemoryErrorLog: Array<{ error: string; timestamp: string }>
  // Session-only plugins from --plugin-dir flag
  inlinePlugins: Array<string>
  // Explicit --chrome / --no-chrome flag value (undefined = not set on CLI)
  chromeFlagOverride: boolean | undefined
  // Use cowork_plugins directory instead of plugins (--cowork flag or env var)
  useCoworkPlugins: boolean
  // Session-only bypass permissions mode flag (not persisted)
  sessionBypassPermissionsMode: boolean
  // Session-only flag gating the .claude/scheduled_tasks.json watcher
  // (useScheduledTasks). Set by cronScheduler.start() when the JSON has
  // entries, or by CronCreateTool. Not persisted.
  scheduledTasksEnabled: boolean
  // Session-only cron tasks created via CronCreate with durable: false.
  // Fire on schedule like file-backed tasks but are never written to
  // .claude/scheduled_tasks.json — they die with the process. Typed via
  // SessionCronTask below (not importing from cronTasks.ts keeps
  // bootstrap a leaf of the import DAG).
  sessionCronTasks: SessionCronTask[]
  // Teams created this session via TeamCreate. cleanupSessionTeams()
  // removes these on gracefulShutdown so subagent-created teams don't
  // persist on disk forever (gh-32730). TeamDelete removes entries to
  // avoid double-cleanup. Lives here (not teamHelpers.ts) so
  // resetStateForTests() clears it between tests.
  sessionCreatedTeams: Set<string>
  // Session-only trust flag for home directory (not persisted to disk)
  // When running from home dir, trust dialog is shown but not saved to disk.
  // This flag allows features requiring trust to work during the session.
  sessionTrustAccepted: boolean
  // Session-only flag to disable session persistence to disk
  sessionPersistenceDisabled: boolean
  // Track if user has exited plan mode in this session (for re-entry guidance)
  hasExitedPlanMode: boolean
  // Track if we need to show the plan mode exit attachment (one-time notification)
  needsPlanModeExitAttachment: boolean
  // Track if we need to show the auto mode exit attachment (one-time notification)
  needsAutoModeExitAttachment: boolean
  // Track if LSP plugin recommendation has been shown this session (only show once)
  lspRecommendationShownThisSession: boolean
  // SDK init event state - jsonSchema for structured output
  initJsonSchema: Record<string, unknown> | null
  // Registered hooks - SDK callbacks and plugin native hooks
  registeredHooks: Partial<Record<HookEvent, RegisteredHookMatcher[]>> | null
  // Cache for plan slugs: sessionId -> wordSlug
  planSlugCache: Map<string, string>
  // Track teleported session for reliability logging
  teleportedSessionInfo: {
    isTeleported: boolean
    hasLoggedFirstMessage: boolean
    sessionId: string | null
  } | null
  // Track invoked skills for preservation across compaction
  // Keys are composite: `${agentId ?? ''}:${skillName}` to prevent cross-agent overwrites
  invokedSkills: Map<
    string,
    {
      skillName: string
      skillPath: string
      content: string
      invokedAt: number
      agentId: string | null
    }
  >
  // Track slow operations for dev bar display (ant-only)
  slowOperations: Array<{
    operation: string
    durationMs: number
    timestamp: number
  }>
  // SDK-provided betas (e.g., context-1m-2025-08-07)
  sdkBetas: string[] | undefined
  // Main thread agent type (from --agent flag or settings)
  mainThreadAgentType: string | undefined
  // Remote mode (--remote flag)
  isRemoteMode: boolean
  // Direct connect server URL (for display in header)
  directConnectServerUrl: string | undefined
  // System prompt section cache state
  systemPromptSectionCache: Map<string, string | null>
  // Last date emitted to the model (for detecting midnight date changes)
  lastEmittedDate: string | null
  // Additional directories from --add-dir flag (for CLAUDE.md loading)
  additionalDirectoriesForClaudeMd: string[]
  // Channel server allowlist from --channels flag (servers whose channel
  // notifications should register this session). Parsed once in main.tsx —
  // the tag decides trust model: 'plugin' → marketplace verification +
  // allowlist, 'server' → allowlist always fails (schema is plugin-only).
  // Either kind needs entry.dev to bypass allowlist.
  allowedChannels: ChannelEntry[]
  // True if any entry in allowedChannels came from
  // --dangerously-load-development-channels (so ChannelsNotice can name the
  // right flag in policy-blocked messages)
  hasDevChannels: boolean
  // Dir containing the session's `.jsonl`; null = derive from originalCwd.
  sessionProjectDir: string | null
  // Cached prompt cache 1h TTL allowlist from GrowthBook (session-stable)
  promptCache1hAllowlist: string[] | null
  // Cached 1h TTL user eligibility (session-stable). Latched on first
  // evaluation so mid-session overage flips don't change the cache_control
  // TTL, which would bust the server-side prompt cache.
  promptCache1hEligible: boolean | null
  // Sticky-on latch for AFK_MODE_BETA_HEADER. Once auto mode is first
  // activated, keep sending the header for the rest of the session so
  // Shift+Tab toggles don't bust the ~50-70K token prompt cache.
  afkModeHeaderLatched: boolean | null
  // Sticky-on latch for FAST_MODE_BETA_HEADER. Once fast mode is first
  // enabled, keep sending the header so cooldown enter/exit doesn't
  // double-bust the prompt cache. The `speed` body param stays dynamic.
  fastModeHeaderLatched: boolean | null
  // Sticky-on latch for the cache-editing beta header. Once cached
  // microcompact is first enabled, keep sending the header so mid-session
  // GrowthBook/settings toggles don't bust the prompt cache.
  cacheEditingHeaderLatched: boolean | null
  // Sticky-on latch for clearing thinking from prior tool loops. Triggered
  // when >1h since last API call (confirmed cache miss — no cache-hit
  // benefit to keeping thinking). Once latched, stays on so the newly-warmed
  // thinking-cleared cache isn't busted by flipping back to keep:'all'.
  thinkingClearLatched: boolean | null
  // Current prompt ID (UUID) correlating a user prompt with subsequent OTel events
  promptId: string | null
  // Last API requestId for the main conversation chain (not subagents).
  // Updated after each successful API response for main-session queries.
  // Read at shutdown to send cache eviction hints to inference.
  lastMainRequestId: string | undefined
  // Timestamp (Date.now()) of the last successful API call completion.
  // Used to compute timeSinceLastApiCallMs in tengu_api_success for
  // correlating cache misses with idle time (cache TTL is ~5min).
  lastApiCompletionTimestamp: number | null
  // Set to true after compaction (auto or manual /compact). Consumed by
  // logAPISuccess to tag the first post-compaction API call so we can
  // distinguish compaction-induced cache misses from TTL expiry.
  pendingPostCompaction: boolean
  // Per-turn token budget tracking (Phase 6/2c：从模块级 let 迁入 State，使 daemon 多会话下每 thread
  // 各自跟踪本轮 budget，不互串)。snapshotOutputTokensForTurn 每轮起始 snapshot。
  outputTokensAtTurnStart: number
  currentTurnTokenBudget: number | null
  budgetContinuationCount: number
}

// ALSO HERE - THINK THRICE BEFORE MODIFYING
function getInitialState(): State {
  // Resolve symlinks in cwd to match behavior of shell.ts setCwd
  // This ensures consistency with how paths are sanitized for session storage
  let resolvedCwd = ''
  if (
    typeof process !== 'undefined' &&
    typeof process.cwd === 'function' &&
    typeof realpathSync === 'function'
  ) {
    const rawCwd = cwd()
    try {
      resolvedCwd = normalizeFilesystemPath(realpathSync(rawCwd))
    } catch {
      // File Provider EPERM on CloudStorage mounts (lstat per path component).
      resolvedCwd = normalizeFilesystemPath(rawCwd)
    }
  }
  const state: State = {
    originalCwd: resolvedCwd,
    projectRoot: resolvedCwd,
    totalCostUSD: 0,
    totalAPIDuration: 0,
    totalAPIDurationWithoutRetries: 0,
    totalToolDuration: 0,
    turnHookDurationMs: 0,
    turnToolDurationMs: 0,
    turnClassifierDurationMs: 0,
    turnToolCount: 0,
    turnHookCount: 0,
    turnClassifierCount: 0,
    startTime: Date.now(),
    lastInteractionTime: Date.now(),
    totalLinesAdded: 0,
    totalLinesRemoved: 0,
    hasUnknownModelCost: false,
    cwd: resolvedCwd,
    modelUsage: {},
    mainLoopModelOverride: undefined,
    initialMainLoopModel: null,
    modelStrings: null,
    isInteractive: false,
    kairosActive: false,
    strictToolResultPairing: false,
    sdkAgentProgressSummariesEnabled: false,
    userMsgOptIn: false,
    clientType: 'cli',
    sessionSource: undefined,
    questionPreviewFormat: undefined,
    sessionIngressToken: undefined,
    oauthTokenFromFd: undefined,
    apiKeyFromFd: undefined,
    flagSettingsPath: undefined,
    flagSettingsInline: null,
    allowedSettingSources: [
      'userSettings',
      'projectSettings',
      'localSettings',
      'flagSettings',
      'policySettings',
    ],
    // Telemetry state
    meter: null,
    sessionCounter: null,
    locCounter: null,
    prCounter: null,
    commitCounter: null,
    costCounter: null,
    tokenCounter: null,
    codeEditToolDecisionCounter: null,
    activeTimeCounter: null,
    statsStore: null,
    sessionId: randomUUID() as SessionId,
    parentSessionId: undefined,
    // Logger state
    loggerProvider: null,
    eventLogger: null,
    // Meter provider state
    meterProvider: null,
    tracerProvider: null,
    // Agent color state
    agentColorMap: new Map(),
    agentColorIndex: 0,
    // Last API request for bug reports
    lastAPIRequest: null,
    lastAPIRequestMessages: null,
    // Last auto-mode classifier request(s) for /share transcript
    lastClassifierRequests: null,
    cachedClaudeMdContent: null,
    // In-memory error log for recent errors
    inMemoryErrorLog: [],
    // Session-only plugins from --plugin-dir flag
    inlinePlugins: [],
    // Explicit --chrome / --no-chrome flag value (undefined = not set on CLI)
    chromeFlagOverride: undefined,
    // Use cowork_plugins directory instead of plugins
    useCoworkPlugins: false,
    // Session-only bypass permissions mode flag (not persisted)
    sessionBypassPermissionsMode: false,
    // Scheduled tasks disabled until flag or dialog enables them
    scheduledTasksEnabled: false,
    sessionCronTasks: [],
    sessionCreatedTeams: new Set(),
    // Session-only trust flag (not persisted to disk)
    sessionTrustAccepted: false,
    // Session-only flag to disable session persistence to disk
    sessionPersistenceDisabled: false,
    // Track if user has exited plan mode in this session
    hasExitedPlanMode: false,
    // Track if we need to show the plan mode exit attachment
    needsPlanModeExitAttachment: false,
    // Track if we need to show the auto mode exit attachment
    needsAutoModeExitAttachment: false,
    // Track if LSP plugin recommendation has been shown this session
    lspRecommendationShownThisSession: false,
    // SDK init event state
    initJsonSchema: null,
    registeredHooks: null,
    // Cache for plan slugs
    planSlugCache: new Map(),
    // Track teleported session for reliability logging
    teleportedSessionInfo: null,
    // Track invoked skills for preservation across compaction
    invokedSkills: new Map(),
    // Track slow operations for dev bar display
    slowOperations: [],
    // SDK-provided betas
    sdkBetas: undefined,
    // Main thread agent type
    mainThreadAgentType: undefined,
    // Remote mode
    isRemoteMode: false,
    ...(process.env.USER_TYPE === 'ant'
      ? {
          replBridgeActive: false,
        }
      : {}),
    // Direct connect server URL
    directConnectServerUrl: undefined,
    // System prompt section cache state
    systemPromptSectionCache: new Map(),
    // Last date emitted to the model
    lastEmittedDate: null,
    // Additional directories from --add-dir flag (for CLAUDE.md loading)
    additionalDirectoriesForClaudeMd: [],
    // Channel server allowlist from --channels flag
    allowedChannels: [],
    hasDevChannels: false,
    // Session project dir (null = derive from originalCwd)
    sessionProjectDir: null,
    // Prompt cache 1h allowlist (null = not yet fetched from GrowthBook)
    promptCache1hAllowlist: null,
    // Prompt cache 1h eligibility (null = not yet evaluated)
    promptCache1hEligible: null,
    // Beta header latches (null = not yet triggered)
    afkModeHeaderLatched: null,
    fastModeHeaderLatched: null,
    cacheEditingHeaderLatched: null,
    thinkingClearLatched: null,
    // Current prompt ID
    promptId: null,
    lastMainRequestId: undefined,
    lastApiCompletionTimestamp: null,
    pendingPostCompaction: false,
    outputTokensAtTurnStart: 0,
    currentTurnTokenBudget: null,
    budgetContinuationCount: 0,
  }

  return state
}

// AND ESPECIALLY HERE
//
// Phase 6 / Phase 2b（北极星 app-server daemon）：STATE 从「模块级单例」改为
// 「ALS per-thread + 全局 fallback」。GLOBAL_STATE 是 legacy --print 单会话 + 真全局字段
// （telemetry / CLI flag / 凭证）的家；daemon 模式（2c）为每个 thread 在 threadStates 放一份 State，
// activeState() 经 currentThreadId() 路由。无 thread context（legacy / 启动期 / 未包裹）→
// activeState() = GLOBAL_STATE，字节与迁移前完全一致（向后兼容不变式，design §5/§8.3；spike 已验证 ALS）。
//
// 本子片（2b）是纯重构：threadStates 暂无填充者（2c daemon 才 createThreadState + runInThread 包 turn），
// 故 activeState() 此刻恒返回 GLOBAL_STATE → test:icode 全绿即证 legacy 行为零回归。
const GLOBAL_STATE: State = getInitialState()

/** thread-id → 该会话的 State（daemon 模式由 2c 填充/清理）。legacy 路径此 Map 恒空。 */
const threadStates = new Map<string, State>()

/**
 * 当前生效的 State。所有 accessor 经此读/写：daemon thread 执行栈内（runInThread 包裹）取本 thread 的 State，
 * 否则取 GLOBAL_STATE。返回可变对象引用，故 `activeState().x = v` 写回正确目标。
 */
function activeState(): State {
  const tid = currentThreadId()
  if (tid !== undefined) {
    const threaded = threadStates.get(tid)
    if (threaded !== undefined) return threaded
  }
  return GLOBAL_STATE
}

// 真全局字段（per-instance daemon 决策下不随 thread 隔离）：telemetry 基建 / CLI 启动 flag / 凭证 /
// GrowthBook 缓存。createThreadState 从 GLOBAL_STATE 继承这些（telemetry counter 等对象按引用
// 共享，全 daemon 一份），其余 session 字段走 getInitialState() fresh。
// ⚠️ originalCwd/projectRoot **不在此列**（项目身份 per-thread）：app-server 池的复用键排除 cwd（design §10/D6，
// 同 ADE-config 不同 cwd 的 tab 共享一个 daemon），若项目身份全局继承，第二个不同 cwd 的 thread 会从错误项目加载
// LOOM/CLAUDE.md / settings / sessionStorage / hooks（Codex !303）。改由 createThreadState 按 overrides.cwd 锚定。
// 与 docs/specs/2026-06-19-phase6-phase2-kernel-daemon-spec.md 的 STATE 字段归属表两类一致——改归属须同步那张表与本数组。
const GLOBAL_FIELD_KEYS = [
  // telemetry 基建
  'meter', 'sessionCounter', 'locCounter', 'prCounter', 'commitCounter', 'costCounter',
  'tokenCounter', 'codeEditToolDecisionCounter', 'activeTimeCounter', 'statsStore',
  'loggerProvider', 'eventLogger', 'meterProvider', 'tracerProvider',
  // CLI / 启动期 flag（startup 一次性确定）
  'clientType', 'isInteractive', 'allowedSettingSources', 'flagSettingsPath', 'flagSettingsInline',
  'allowedChannels', 'hasDevChannels', 'useCoworkPlugins', 'chromeFlagOverride', 'inlinePlugins',
  'additionalDirectoriesForClaudeMd', 'sessionSource', 'questionPreviewFormat', 'userMsgOptIn',
  'sdkAgentProgressSummariesEnabled',
  // 凭证（fd 注入）
  'oauthTokenFromFd', 'apiKeyFromFd', 'sessionIngressToken',
  // GrowthBook 会话级缓存
  'promptCache1hAllowlist',
  // 每实例一 daemon 决策：startup-once 行为 flag（项目身份 originalCwd/projectRoot 已移出 → 见上方 ⚠️，per-thread 锚定）
  'kairosActive', 'strictToolResultPairing',
] as const satisfies readonly (keyof State)[]

/**
 * daemon（2c）为一个 thread 创建 State 槽：真全局字段从 GLOBAL_STATE 继承，其余 session 字段 fresh。
 * overrides 用于 thread/start 注入 cwd / model 等（Phase 1 协议 ThreadStartParams）。
 * 之后该 thread 的 turn 执行包进 runInThread({threadId}) → 所有 accessor 自动读写本 State。
 */
export function createThreadState(threadId: string, overrides: Partial<State> = {}): void {
  const fresh = getInitialState()
  for (const key of GLOBAL_FIELD_KEYS) {
    ;(fresh as Record<string, unknown>)[key] = (GLOBAL_STATE as Record<string, unknown>)[key]
  }
  Object.assign(fresh, overrides)
  // 项目身份（originalCwd/projectRoot）锚定到本 thread 的 cwd——绝不继承 daemon 启动 cwd。app-server 池按
  // 非 cwd 键复用 daemon（design §10/D6，同一 daemon 服务不同 cwd 的 thread），若走全局继承，第二个不同 cwd 的
  // thread 会从错误项目加载 LOOM/CLAUDE.md / settings / sessionStorage / hooks（Codex !303）。路径处理与
  // setCwdState/setOriginalCwd/setProjectRoot 一致。未带 cwd override 时回落 getInitialState() 的 daemon 进程 cwd。
  if (overrides.cwd !== undefined) {
    const projectCwd = normalizeFilesystemPath(overrides.cwd)
    fresh.cwd = projectCwd
    fresh.originalCwd = projectCwd
    fresh.projectRoot = projectCwd
  }
  threadStates.set(threadId, fresh)
}

/** daemon thread 结束时清理 State 槽，防长驻 daemon 内存累积。 */
export function disposeThreadState(threadId: string): void {
  threadStates.delete(threadId)
}

export function getSessionId(): SessionId {
  return activeState().sessionId
}

export function regenerateSessionId(
  options: { setCurrentAsParent?: boolean } = {},
): SessionId {
  if (options.setCurrentAsParent) {
    activeState().parentSessionId = activeState().sessionId
  }
  // Drop the outgoing session's plan-slug entry so the Map doesn't
  // accumulate stale keys. Callers that need to carry the slug across
  // (REPL.tsx clearContext) read it before calling clearConversation.
  activeState().planSlugCache.delete(activeState().sessionId)
  // Regenerated sessions live in the current project: reset projectDir to
  // null so getTranscriptPath() derives from originalCwd.
  activeState().sessionId = randomUUID() as SessionId
  activeState().sessionProjectDir = null
  return activeState().sessionId
}

export function getParentSessionId(): SessionId | undefined {
  return activeState().parentSessionId
}

/**
 * Atomically switch the active session. `sessionId` and `sessionProjectDir`
 * always change together — there is no separate setter for either, so they
 * cannot drift out of sync (CC-34).
 *
 * @param projectDir — directory containing `<sessionId>.jsonl`. Omit (or
 *   pass `null`) for sessions in the current project — the path will derive
 *   from originalCwd at read time. Pass `dirname(transcriptPath)` when the
 *   session lives in a different project directory (git worktrees,
 *   cross-project resume). Every call resets the project dir; it never
 *   carries over from the previous session.
 */
export function switchSession(
  sessionId: SessionId,
  projectDir: string | null = null,
): void {
  // Drop the outgoing session's plan-slug entry so the Map stays bounded
  // across repeated /resume. Only the current session's slug is ever read
  // (plans.ts getPlanSlug defaults to getSessionId()).
  activeState().planSlugCache.delete(activeState().sessionId)
  activeState().sessionId = sessionId
  activeState().sessionProjectDir = projectDir
  sessionSwitched.emit(sessionId)
}

const sessionSwitched = createSignal<[id: SessionId]>()

/**
 * Register a callback that fires when switchSession changes the active
 * sessionId. bootstrap can't import listeners directly (DAG leaf), so
 * callers register themselves. concurrentSessions.ts uses this to keep the
 * PID file's sessionId in sync with --resume.
 */
export const onSessionSwitch = sessionSwitched.subscribe

/**
 * Project directory the current session's transcript lives in, or `null` if
 * the session was created in the current project (common case — derive from
 * originalCwd). See `switchSession()`.
 */
export function getSessionProjectDir(): string | null {
  return activeState().sessionProjectDir
}

export function getOriginalCwd(): string {
  return activeState().originalCwd
}

/**
 * Get the stable project root directory.
 * Unlike getOriginalCwd(), this is never updated by mid-session EnterWorktreeTool
 * (so skills/history stay stable when entering a throwaway worktree).
 * It IS set at startup by --worktree, since that worktree is the session's project.
 * Use for project identity (history, skills, sessions) not file operations.
 */
export function getProjectRoot(): string {
  return activeState().projectRoot
}

export function setOriginalCwd(cwd: string): void {
  activeState().originalCwd = normalizeFilesystemPath(cwd)
}

/**
 * Only for --worktree startup flag. Mid-session EnterWorktreeTool must NOT
 * call this — skills/history should stay anchored to where the session started.
 */
export function setProjectRoot(cwd: string): void {
  activeState().projectRoot = normalizeFilesystemPath(cwd)
}

export function getCwdState(): string {
  return activeState().cwd
}

export function setCwdState(cwd: string): void {
  activeState().cwd = normalizeFilesystemPath(cwd)
}

export function getDirectConnectServerUrl(): string | undefined {
  return activeState().directConnectServerUrl
}

export function setDirectConnectServerUrl(url: string): void {
  activeState().directConnectServerUrl = url
}

export function addToTotalDurationState(
  duration: number,
  durationWithoutRetries: number,
): void {
  activeState().totalAPIDuration += duration
  activeState().totalAPIDurationWithoutRetries += durationWithoutRetries
}

export function resetTotalDurationStateAndCost_FOR_TESTS_ONLY(): void {
  activeState().totalAPIDuration = 0
  activeState().totalAPIDurationWithoutRetries = 0
  activeState().totalCostUSD = 0
}

export function addToTotalCostState(
  cost: number,
  modelUsage: ModelUsage,
  model: string,
): void {
  activeState().modelUsage[model] = modelUsage
  activeState().totalCostUSD += cost
}

export function getTotalCostUSD(): number {
  return activeState().totalCostUSD
}

export function getTotalAPIDuration(): number {
  return activeState().totalAPIDuration
}

export function getTotalDuration(): number {
  return Date.now() - activeState().startTime
}

export function getTotalAPIDurationWithoutRetries(): number {
  return activeState().totalAPIDurationWithoutRetries
}

export function getTotalToolDuration(): number {
  return activeState().totalToolDuration
}

export function addToToolDuration(duration: number): void {
  activeState().totalToolDuration += duration
  activeState().turnToolDurationMs += duration
  activeState().turnToolCount++
}

export function getTurnHookDurationMs(): number {
  return activeState().turnHookDurationMs
}

export function addToTurnHookDuration(duration: number): void {
  activeState().turnHookDurationMs += duration
  activeState().turnHookCount++
}

export function resetTurnHookDuration(): void {
  activeState().turnHookDurationMs = 0
  activeState().turnHookCount = 0
}

export function getTurnHookCount(): number {
  return activeState().turnHookCount
}

export function getTurnToolDurationMs(): number {
  return activeState().turnToolDurationMs
}

export function resetTurnToolDuration(): void {
  activeState().turnToolDurationMs = 0
  activeState().turnToolCount = 0
}

export function getTurnToolCount(): number {
  return activeState().turnToolCount
}

export function getTurnClassifierDurationMs(): number {
  return activeState().turnClassifierDurationMs
}

export function addToTurnClassifierDuration(duration: number): void {
  activeState().turnClassifierDurationMs += duration
  activeState().turnClassifierCount++
}

export function resetTurnClassifierDuration(): void {
  activeState().turnClassifierDurationMs = 0
  activeState().turnClassifierCount = 0
}

export function getTurnClassifierCount(): number {
  return activeState().turnClassifierCount
}

export function getStatsStore(): {
  observe(name: string, value: number): void
} | null {
  return activeState().statsStore
}

export function setStatsStore(
  store: { observe(name: string, value: number): void } | null,
): void {
  activeState().statsStore = store
}

/**
 * Marks that an interaction occurred.
 *
 * By default the actual Date.now() call is deferred until the next Ink render
 * frame (via flushInteractionTime()) so we avoid calling Date.now() on every
 * single keypress.
 *
 * Pass `immediate = true` when calling from React useEffect callbacks or
 * other code that runs *after* the Ink render cycle has already flushed.
 * Without it the timestamp stays stale until the next render, which may never
 * come if the user is idle (e.g. permission dialog waiting for input).
 */
let interactionTimeDirty = false

export function updateLastInteractionTime(immediate?: boolean): void {
  if (immediate) {
    flushInteractionTime_inner()
  } else {
    interactionTimeDirty = true
  }
}

/**
 * If an interaction was recorded since the last flush, update the timestamp
 * now. Called by Ink before each render cycle so we batch many keypresses into
 * a single Date.now() call.
 */
export function flushInteractionTime(): void {
  if (interactionTimeDirty) {
    flushInteractionTime_inner()
  }
}

function flushInteractionTime_inner(): void {
  activeState().lastInteractionTime = Date.now()
  interactionTimeDirty = false
}

export function addToTotalLinesChanged(added: number, removed: number): void {
  activeState().totalLinesAdded += added
  activeState().totalLinesRemoved += removed
}

export function getTotalLinesAdded(): number {
  return activeState().totalLinesAdded
}

export function getTotalLinesRemoved(): number {
  return activeState().totalLinesRemoved
}

export function getTotalInputTokens(): number {
  return sumBy(Object.values(activeState().modelUsage), 'inputTokens')
}

export function getTotalOutputTokens(): number {
  return sumBy(Object.values(activeState().modelUsage), 'outputTokens')
}

export function getTotalCacheReadInputTokens(): number {
  return sumBy(Object.values(activeState().modelUsage), 'cacheReadInputTokens')
}

export function getTotalCacheCreationInputTokens(): number {
  return sumBy(Object.values(activeState().modelUsage), 'cacheCreationInputTokens')
}

export function getTotalWebSearchRequests(): number {
  return sumBy(Object.values(activeState().modelUsage), 'webSearchRequests')
}

export function getTurnOutputTokens(): number {
  return getTotalOutputTokens() - activeState().outputTokensAtTurnStart
}
export function getCurrentTurnTokenBudget(): number | null {
  return activeState().currentTurnTokenBudget
}
export function snapshotOutputTokensForTurn(budget: number | null): void {
  activeState().outputTokensAtTurnStart = getTotalOutputTokens()
  activeState().currentTurnTokenBudget = budget
  activeState().budgetContinuationCount = 0
}
export function getBudgetContinuationCount(): number {
  return activeState().budgetContinuationCount
}
export function incrementBudgetContinuationCount(): void {
  activeState().budgetContinuationCount++
}

export function setHasUnknownModelCost(): void {
  activeState().hasUnknownModelCost = true
}

export function hasUnknownModelCost(): boolean {
  return activeState().hasUnknownModelCost
}

export function getLastMainRequestId(): string | undefined {
  return activeState().lastMainRequestId
}

export function setLastMainRequestId(requestId: string): void {
  activeState().lastMainRequestId = requestId
}

export function getLastApiCompletionTimestamp(): number | null {
  return activeState().lastApiCompletionTimestamp
}

export function setLastApiCompletionTimestamp(timestamp: number): void {
  activeState().lastApiCompletionTimestamp = timestamp
}

/** Mark that a compaction just occurred. The next API success event will
 *  include isPostCompaction=true, then the flag auto-resets. */
export function markPostCompaction(): void {
  activeState().pendingPostCompaction = true
}

/** Consume the post-compaction flag. Returns true once after compaction,
 *  then returns false until the next compaction. */
export function consumePostCompaction(): boolean {
  const was = activeState().pendingPostCompaction
  activeState().pendingPostCompaction = false
  return was
}

export function getLastInteractionTime(): number {
  return activeState().lastInteractionTime
}

// Scroll drain suspension — background intervals check this before doing work
// so they don't compete with scroll frames for the event loop. Set by
// ScrollBox scrollBy/scrollTo, cleared SCROLL_DRAIN_IDLE_MS after the last
// scroll event. Module-scope (not in STATE) — ephemeral hot-path flag, no
// test-reset needed since the debounce timer self-clears.
let scrollDraining = false
let scrollDrainTimer: ReturnType<typeof setTimeout> | undefined
const SCROLL_DRAIN_IDLE_MS = 150

/** Mark that a scroll event just happened. Background intervals gate on
 *  getIsScrollDraining() and skip their work until the debounce clears. */
export function markScrollActivity(): void {
  scrollDraining = true
  if (scrollDrainTimer) clearTimeout(scrollDrainTimer)
  scrollDrainTimer = setTimeout(() => {
    scrollDraining = false
    scrollDrainTimer = undefined
  }, SCROLL_DRAIN_IDLE_MS)
  scrollDrainTimer.unref?.()
}

/** True while scroll is actively draining (within 150ms of last event).
 *  Intervals should early-return when this is set — the work picks up next
 *  tick after scroll settles. */
export function getIsScrollDraining(): boolean {
  return scrollDraining
}

/** Await this before expensive one-shot work (network, subprocess) that could
 *  coincide with scroll. Resolves immediately if not scrolling; otherwise
 *  polls at the idle interval until the flag clears. */
export async function waitForScrollIdle(): Promise<void> {
  while (scrollDraining) {
    // bootstrap-isolation forbids importing sleep() from src/utils/
    // eslint-disable-next-line no-restricted-syntax
    await new Promise(r => setTimeout(r, SCROLL_DRAIN_IDLE_MS).unref?.())
  }
}

export function getModelUsage(): { [modelName: string]: ModelUsage } {
  return activeState().modelUsage
}

export function getUsageForModel(model: string): ModelUsage | undefined {
  return activeState().modelUsage[model]
}

/**
 * Gets the model override set from the --model CLI flag or after the user
 * updates their configured model.
 */
export function getMainLoopModelOverride(): ModelSetting | undefined {
  return activeState().mainLoopModelOverride
}

export function getInitialMainLoopModel(): ModelSetting {
  return activeState().initialMainLoopModel
}

export function setMainLoopModelOverride(
  model: ModelSetting | undefined,
): void {
  activeState().mainLoopModelOverride = model
}

export function setInitialMainLoopModel(model: ModelSetting): void {
  activeState().initialMainLoopModel = model
}

export function getSdkBetas(): string[] | undefined {
  return activeState().sdkBetas
}

export function setSdkBetas(betas: string[] | undefined): void {
  activeState().sdkBetas = betas
}

export function resetCostState(): void {
  activeState().totalCostUSD = 0
  activeState().totalAPIDuration = 0
  activeState().totalAPIDurationWithoutRetries = 0
  activeState().totalToolDuration = 0
  activeState().startTime = Date.now()
  activeState().totalLinesAdded = 0
  activeState().totalLinesRemoved = 0
  activeState().hasUnknownModelCost = false
  activeState().modelUsage = {}
  activeState().promptId = null
}

/**
 * Sets cost state values for session restore.
 * Called by restoreCostStateForSession in cost-tracker.ts.
 */
export function setCostStateForRestore({
  totalCostUSD,
  totalAPIDuration,
  totalAPIDurationWithoutRetries,
  totalToolDuration,
  totalLinesAdded,
  totalLinesRemoved,
  lastDuration,
  modelUsage,
}: {
  totalCostUSD: number
  totalAPIDuration: number
  totalAPIDurationWithoutRetries: number
  totalToolDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
  lastDuration: number | undefined
  modelUsage: { [modelName: string]: ModelUsage } | undefined
}): void {
  activeState().totalCostUSD = totalCostUSD
  activeState().totalAPIDuration = totalAPIDuration
  activeState().totalAPIDurationWithoutRetries = totalAPIDurationWithoutRetries
  activeState().totalToolDuration = totalToolDuration
  activeState().totalLinesAdded = totalLinesAdded
  activeState().totalLinesRemoved = totalLinesRemoved

  // Restore per-model usage breakdown
  if (modelUsage) {
    activeState().modelUsage = modelUsage
  }

  // Adjust startTime to make wall duration accumulate
  if (lastDuration) {
    activeState().startTime = Date.now() - lastDuration
  }
}

// Only used in tests
export function resetStateForTests(): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('resetStateForTests can only be called in tests')
  }
  Object.entries(getInitialState()).forEach(([key, value]) => {
    GLOBAL_STATE[key as keyof State] = value as never
  })
  // Phase 2b：清空 daemon per-thread State 槽，测试间不残留。
  threadStates.clear()
  // token-budget 字段已迁入 State（Phase 2c），由上方 getInitialState forEach 一并重置。
  sessionSwitched.clear()
}

// You shouldn't use this directly. See src/utils/model/modelStrings.ts::getModelStrings()
export function getModelStrings(): ModelStrings | null {
  return activeState().modelStrings
}

// You shouldn't use this directly. See src/utils/model/modelStrings.ts
export function setModelStrings(modelStrings: ModelStrings): void {
  activeState().modelStrings = modelStrings
}

// Test utility function to reset model strings for re-initialization.
// Separate from setModelStrings because we only want to accept 'null' in tests.
export function resetModelStringsForTestingOnly() {
  activeState().modelStrings = null
}

export function setMeter(
  meter: Meter,
  createCounter: (name: string, options: MetricOptions) => AttributedCounter,
): void {
  activeState().meter = meter

  // Initialize all counters using the provided factory
  activeState().sessionCounter = createCounter('loom.session.count', {
    description: 'Count of CLI sessions started',
  })
  activeState().locCounter = createCounter('loom.lines_of_code.count', {
    description:
      "Count of lines of code modified, with the 'type' attribute indicating whether lines were added or removed",
  })
  activeState().prCounter = createCounter('loom.pull_request.count', {
    description: 'Number of pull requests created',
  })
  activeState().commitCounter = createCounter('loom.commit.count', {
    description: 'Number of git commits created',
  })
  activeState().costCounter = createCounter('loom.cost.usage', {
    description: `Cost of the ${LOOM_PRODUCT_NAME} session`,
    unit: 'USD',
  })
  activeState().tokenCounter = createCounter('loom.token.usage', {
    description: 'Number of tokens used',
    unit: 'tokens',
  })
  activeState().codeEditToolDecisionCounter = createCounter(
    'loom.code_edit_tool.decision',
    {
      description:
        'Count of code editing tool permission decisions (accept/reject) for Edit, Write, and NotebookEdit tools',
    },
  )
  activeState().activeTimeCounter = createCounter('loom.active_time.total', {
    description: 'Total active time in seconds',
    unit: 's',
  })
}

export function getMeter(): Meter | null {
  return activeState().meter
}

export function getSessionCounter(): AttributedCounter | null {
  return activeState().sessionCounter
}

export function getLocCounter(): AttributedCounter | null {
  return activeState().locCounter
}

export function getPrCounter(): AttributedCounter | null {
  return activeState().prCounter
}

export function getCommitCounter(): AttributedCounter | null {
  return activeState().commitCounter
}

export function getCostCounter(): AttributedCounter | null {
  return activeState().costCounter
}

export function getTokenCounter(): AttributedCounter | null {
  return activeState().tokenCounter
}

export function getCodeEditToolDecisionCounter(): AttributedCounter | null {
  return activeState().codeEditToolDecisionCounter
}

export function getActiveTimeCounter(): AttributedCounter | null {
  return activeState().activeTimeCounter
}

export function getLoggerProvider(): LoggerProvider | null {
  return activeState().loggerProvider
}

export function setLoggerProvider(provider: LoggerProvider | null): void {
  activeState().loggerProvider = provider
}

export function getEventLogger(): ReturnType<typeof logs.getLogger> | null {
  return activeState().eventLogger
}

export function setEventLogger(
  logger: ReturnType<typeof logs.getLogger> | null,
): void {
  activeState().eventLogger = logger
}

export function getMeterProvider(): MeterProvider | null {
  return activeState().meterProvider
}

export function setMeterProvider(provider: MeterProvider | null): void {
  activeState().meterProvider = provider
}
export function getTracerProvider(): BasicTracerProvider | null {
  return activeState().tracerProvider
}
export function setTracerProvider(provider: BasicTracerProvider | null): void {
  activeState().tracerProvider = provider
}

export function getIsNonInteractiveSession(): boolean {
  return !activeState().isInteractive
}

export function getIsInteractive(): boolean {
  return activeState().isInteractive
}

export function setIsInteractive(value: boolean): void {
  activeState().isInteractive = value
}

export function getClientType(): string {
  return activeState().clientType
}

export function setClientType(type: string): void {
  activeState().clientType = type
}

export function getSdkAgentProgressSummariesEnabled(): boolean {
  return activeState().sdkAgentProgressSummariesEnabled
}

export function setSdkAgentProgressSummariesEnabled(value: boolean): void {
  activeState().sdkAgentProgressSummariesEnabled = value
}

export function getKairosActive(): boolean {
  return activeState().kairosActive
}

export function setKairosActive(value: boolean): void {
  activeState().kairosActive = value
}

export function getStrictToolResultPairing(): boolean {
  return activeState().strictToolResultPairing
}

export function setStrictToolResultPairing(value: boolean): void {
  activeState().strictToolResultPairing = value
}

// Field name 'userMsgOptIn' avoids excluded-string substrings ('BriefTool',
// 'SendUserMessage' — case-insensitive). All callers are inside feature()
// guards so these accessors don't need their own (matches getKairosActive).
export function getUserMsgOptIn(): boolean {
  return activeState().userMsgOptIn
}

export function setUserMsgOptIn(value: boolean): void {
  activeState().userMsgOptIn = value
}

export function getSessionSource(): string | undefined {
  return activeState().sessionSource
}

export function setSessionSource(source: string): void {
  activeState().sessionSource = source
}

export function getQuestionPreviewFormat(): 'markdown' | 'html' | undefined {
  return activeState().questionPreviewFormat
}

export function setQuestionPreviewFormat(format: 'markdown' | 'html'): void {
  activeState().questionPreviewFormat = format
}

export function getAgentColorMap(): Map<string, AgentColorName> {
  return activeState().agentColorMap
}

export function getFlagSettingsPath(): string | undefined {
  return activeState().flagSettingsPath
}

export function setFlagSettingsPath(path: string | undefined): void {
  activeState().flagSettingsPath = path
}

export function getFlagSettingsInline(): Record<string, unknown> | null {
  return activeState().flagSettingsInline
}

export function setFlagSettingsInline(
  settings: Record<string, unknown> | null,
): void {
  activeState().flagSettingsInline = settings
}

export function getSessionIngressToken(): string | null | undefined {
  return activeState().sessionIngressToken
}

export function setSessionIngressToken(token: string | null): void {
  activeState().sessionIngressToken = token
}

export function getOauthTokenFromFd(): string | null | undefined {
  return activeState().oauthTokenFromFd
}

export function setOauthTokenFromFd(token: string | null): void {
  activeState().oauthTokenFromFd = token
}

export function getApiKeyFromFd(): string | null | undefined {
  return activeState().apiKeyFromFd
}

export function setApiKeyFromFd(key: string | null): void {
  activeState().apiKeyFromFd = key
}

export function setLastAPIRequest(
  params: Omit<BetaMessageStreamParams, 'messages'> | null,
): void {
  activeState().lastAPIRequest = params
}

export function getLastAPIRequest(): Omit<
  BetaMessageStreamParams,
  'messages'
> | null {
  return activeState().lastAPIRequest
}

export function setLastAPIRequestMessages(
  messages: BetaMessageStreamParams['messages'] | null,
): void {
  activeState().lastAPIRequestMessages = messages
}

export function getLastAPIRequestMessages():
  | BetaMessageStreamParams['messages']
  | null {
  return activeState().lastAPIRequestMessages
}

export function setLastClassifierRequests(requests: unknown[] | null): void {
  activeState().lastClassifierRequests = requests
}

export function getLastClassifierRequests(): unknown[] | null {
  return activeState().lastClassifierRequests
}

export function setCachedClaudeMdContent(content: string | null): void {
  activeState().cachedClaudeMdContent = content
}

export function getCachedClaudeMdContent(): string | null {
  return activeState().cachedClaudeMdContent
}

export function addToInMemoryErrorLog(errorInfo: {
  error: string
  timestamp: string
}): void {
  const MAX_IN_MEMORY_ERRORS = 100
  if (activeState().inMemoryErrorLog.length >= MAX_IN_MEMORY_ERRORS) {
    activeState().inMemoryErrorLog.shift() // Remove oldest error
  }
  activeState().inMemoryErrorLog.push(errorInfo)
}

export function getAllowedSettingSources(): SettingSource[] {
  return activeState().allowedSettingSources
}

export function setAllowedSettingSources(sources: SettingSource[]): void {
  activeState().allowedSettingSources = sources
}

export function preferThirdPartyAuthentication(): boolean {
  // IDE extension should behave as 1P for authentication reasons.
  return getIsNonInteractiveSession() && activeState().clientType !== 'loom-vscode'
}

export function setInlinePlugins(plugins: Array<string>): void {
  activeState().inlinePlugins = plugins
}

export function getInlinePlugins(): Array<string> {
  return activeState().inlinePlugins
}

export function setChromeFlagOverride(value: boolean | undefined): void {
  activeState().chromeFlagOverride = value
}

export function getChromeFlagOverride(): boolean | undefined {
  return activeState().chromeFlagOverride
}

export function setUseCoworkPlugins(value: boolean): void {
  activeState().useCoworkPlugins = value
  resetSettingsCache()
}

export function getUseCoworkPlugins(): boolean {
  return activeState().useCoworkPlugins
}

export function setSessionBypassPermissionsMode(enabled: boolean): void {
  activeState().sessionBypassPermissionsMode = enabled
}

export function getSessionBypassPermissionsMode(): boolean {
  return activeState().sessionBypassPermissionsMode
}

export function setScheduledTasksEnabled(enabled: boolean): void {
  activeState().scheduledTasksEnabled = enabled
}

export function getScheduledTasksEnabled(): boolean {
  return activeState().scheduledTasksEnabled
}

export type SessionCronTask = {
  id: string
  cron: string
  prompt: string
  createdAt: number
  recurring?: boolean
  /**
   * When set, the task was created by an in-process teammate (not the team lead).
   * The scheduler routes fires to that teammate's pendingUserMessages queue
   * instead of the main REPL command queue. Session-only — never written to disk.
   */
  agentId?: string
}

export function getSessionCronTasks(): SessionCronTask[] {
  return activeState().sessionCronTasks
}

export function addSessionCronTask(task: SessionCronTask): void {
  activeState().sessionCronTasks.push(task)
}

/**
 * Returns the number of tasks actually removed. Callers use this to skip
 * downstream work (e.g. the disk read in removeCronTasks) when all ids
 * were accounted for here.
 */
export function removeSessionCronTasks(ids: readonly string[]): number {
  if (ids.length === 0) return 0
  const idSet = new Set(ids)
  const remaining = activeState().sessionCronTasks.filter(t => !idSet.has(t.id))
  const removed = activeState().sessionCronTasks.length - remaining.length
  if (removed === 0) return 0
  activeState().sessionCronTasks = remaining
  return removed
}

export function setSessionTrustAccepted(accepted: boolean): void {
  activeState().sessionTrustAccepted = accepted
}

export function getSessionTrustAccepted(): boolean {
  return activeState().sessionTrustAccepted
}

export function setSessionPersistenceDisabled(disabled: boolean): void {
  activeState().sessionPersistenceDisabled = disabled
}

export function isSessionPersistenceDisabled(): boolean {
  return activeState().sessionPersistenceDisabled
}

export function hasExitedPlanModeInSession(): boolean {
  return activeState().hasExitedPlanMode
}

export function setHasExitedPlanMode(value: boolean): void {
  activeState().hasExitedPlanMode = value
}

export function needsPlanModeExitAttachment(): boolean {
  return activeState().needsPlanModeExitAttachment
}

export function setNeedsPlanModeExitAttachment(value: boolean): void {
  activeState().needsPlanModeExitAttachment = value
}

export function handlePlanModeTransition(
  fromMode: string,
  toMode: string,
): void {
  // If switching TO plan mode, clear any pending exit attachment
  // This prevents sending both plan_mode and plan_mode_exit when user toggles quickly
  if (toMode === 'plan' && fromMode !== 'plan') {
    activeState().needsPlanModeExitAttachment = false
  }

  // If switching out of plan mode, trigger the plan_mode_exit attachment
  if (fromMode === 'plan' && toMode !== 'plan') {
    activeState().needsPlanModeExitAttachment = true
  }
}

export function needsAutoModeExitAttachment(): boolean {
  return activeState().needsAutoModeExitAttachment
}

export function setNeedsAutoModeExitAttachment(value: boolean): void {
  activeState().needsAutoModeExitAttachment = value
}

export function handleAutoModeTransition(
  fromMode: string,
  toMode: string,
): void {
  // Auto↔plan transitions are handled by prepareContextForPlanMode (auto may
  // stay active through plan if opted in) and ExitPlanMode (restores mode).
  // Skip both directions so this function only handles direct auto transitions.
  if (
    (fromMode === 'auto' && toMode === 'plan') ||
    (fromMode === 'plan' && toMode === 'auto')
  ) {
    return
  }
  const fromIsAuto = fromMode === 'auto'
  const toIsAuto = toMode === 'auto'

  // If switching TO auto mode, clear any pending exit attachment
  // This prevents sending both auto_mode and auto_mode_exit when user toggles quickly
  if (toIsAuto && !fromIsAuto) {
    activeState().needsAutoModeExitAttachment = false
  }

  // If switching out of auto mode, trigger the auto_mode_exit attachment
  if (fromIsAuto && !toIsAuto) {
    activeState().needsAutoModeExitAttachment = true
  }
}

// LSP plugin recommendation session tracking
export function hasShownLspRecommendationThisSession(): boolean {
  return activeState().lspRecommendationShownThisSession
}

export function setLspRecommendationShownThisSession(value: boolean): void {
  activeState().lspRecommendationShownThisSession = value
}

// SDK init event state
export function setInitJsonSchema(schema: Record<string, unknown>): void {
  activeState().initJsonSchema = schema
}

export function getInitJsonSchema(): Record<string, unknown> | null {
  return activeState().initJsonSchema
}

export function registerHookCallbacks(
  hooks: Partial<Record<HookEvent, RegisteredHookMatcher[]>>,
): void {
  if (!activeState().registeredHooks) {
    activeState().registeredHooks = {}
  }

  // `registerHookCallbacks` may be called multiple times, so we need to merge (not overwrite)
  for (const [event, matchers] of Object.entries(hooks)) {
    const eventKey = event as HookEvent
    if (!activeState().registeredHooks[eventKey]) {
      activeState().registeredHooks[eventKey] = []
    }
    activeState().registeredHooks[eventKey]!.push(...matchers)
  }
}

export function getRegisteredHooks(): Partial<
  Record<HookEvent, RegisteredHookMatcher[]>
> | null {
  return activeState().registeredHooks
}

export function clearRegisteredHooks(): void {
  activeState().registeredHooks = null
}

export function clearRegisteredPluginHooks(): void {
  if (!activeState().registeredHooks) {
    return
  }

  const filtered: Partial<Record<HookEvent, RegisteredHookMatcher[]>> = {}
  for (const [event, matchers] of Object.entries(activeState().registeredHooks)) {
    // Keep only callback hooks (those without pluginRoot)
    const callbackHooks = matchers.filter(m => !('pluginRoot' in m))
    if (callbackHooks.length > 0) {
      filtered[event as HookEvent] = callbackHooks
    }
  }

  activeState().registeredHooks = Object.keys(filtered).length > 0 ? filtered : null
}

export function resetSdkInitState(): void {
  activeState().initJsonSchema = null
  activeState().registeredHooks = null
}

export function getPlanSlugCache(): Map<string, string> {
  return activeState().planSlugCache
}

export function getSessionCreatedTeams(): Set<string> {
  return activeState().sessionCreatedTeams
}

// Teleported session tracking for reliability logging
export function setTeleportedSessionInfo(info: {
  sessionId: string | null
}): void {
  activeState().teleportedSessionInfo = {
    isTeleported: true,
    hasLoggedFirstMessage: false,
    sessionId: info.sessionId,
  }
}

export function getTeleportedSessionInfo(): {
  isTeleported: boolean
  hasLoggedFirstMessage: boolean
  sessionId: string | null
} | null {
  return activeState().teleportedSessionInfo
}

export function markFirstTeleportMessageLogged(): void {
  if (activeState().teleportedSessionInfo) {
    activeState().teleportedSessionInfo.hasLoggedFirstMessage = true
  }
}

// Invoked skills tracking for preservation across compaction
export type InvokedSkillInfo = {
  skillName: string
  skillPath: string
  content: string
  invokedAt: number
  agentId: string | null
}

export function addInvokedSkill(
  skillName: string,
  skillPath: string,
  content: string,
  agentId: string | null = null,
): void {
  const key = `${agentId ?? ''}:${skillName}`
  activeState().invokedSkills.set(key, {
    skillName,
    skillPath,
    content,
    invokedAt: Date.now(),
    agentId,
  })
}

export function getInvokedSkills(): Map<string, InvokedSkillInfo> {
  return activeState().invokedSkills
}

export function getInvokedSkillsForAgent(
  agentId: string | undefined | null,
): Map<string, InvokedSkillInfo> {
  const normalizedId = agentId ?? null
  const filtered = new Map<string, InvokedSkillInfo>()
  for (const [key, skill] of activeState().invokedSkills) {
    if (skill.agentId === normalizedId) {
      filtered.set(key, skill)
    }
  }
  return filtered
}

export function clearInvokedSkills(
  preservedAgentIds?: ReadonlySet<string>,
): void {
  if (!preservedAgentIds || preservedAgentIds.size === 0) {
    activeState().invokedSkills.clear()
    return
  }
  for (const [key, skill] of activeState().invokedSkills) {
    if (skill.agentId === null || !preservedAgentIds.has(skill.agentId)) {
      activeState().invokedSkills.delete(key)
    }
  }
}

export function clearInvokedSkillsForAgent(agentId: string): void {
  for (const [key, skill] of activeState().invokedSkills) {
    if (skill.agentId === agentId) {
      activeState().invokedSkills.delete(key)
    }
  }
}

// Slow operations tracking for dev bar
const MAX_SLOW_OPERATIONS = 10
const SLOW_OPERATION_TTL_MS = 10000

export function addSlowOperation(operation: string, durationMs: number): void {
  if (process.env.USER_TYPE !== 'ant') return
  // Skip tracking for editor sessions (user editing a prompt file in $EDITOR)
  // These are intentionally slow since the user is drafting text
  if (operation.includes('exec') && operation.includes('claude-prompt-')) {
    return
  }
  const now = Date.now()
  // Remove stale operations
  activeState().slowOperations = activeState().slowOperations.filter(
    op => now - op.timestamp < SLOW_OPERATION_TTL_MS,
  )
  // Add new operation
  activeState().slowOperations.push({ operation, durationMs, timestamp: now })
  // Keep only the most recent operations
  if (activeState().slowOperations.length > MAX_SLOW_OPERATIONS) {
    activeState().slowOperations = activeState().slowOperations.slice(-MAX_SLOW_OPERATIONS)
  }
}

const EMPTY_SLOW_OPERATIONS: ReadonlyArray<{
  operation: string
  durationMs: number
  timestamp: number
}> = []

export function getSlowOperations(): ReadonlyArray<{
  operation: string
  durationMs: number
  timestamp: number
}> {
  // Most common case: nothing tracked. Return a stable reference so the
  // caller's setState() can bail via Object.is instead of re-rendering at 2fps.
  if (activeState().slowOperations.length === 0) {
    return EMPTY_SLOW_OPERATIONS
  }
  const now = Date.now()
  // Only allocate a new array when something actually expired; otherwise keep
  // the reference stable across polls while ops are still fresh.
  if (
    activeState().slowOperations.some(op => now - op.timestamp >= SLOW_OPERATION_TTL_MS)
  ) {
    activeState().slowOperations = activeState().slowOperations.filter(
      op => now - op.timestamp < SLOW_OPERATION_TTL_MS,
    )
    if (activeState().slowOperations.length === 0) {
      return EMPTY_SLOW_OPERATIONS
    }
  }
  // Safe to return directly: addSlowOperation() reassigns activeState().slowOperations
  // before pushing, so the array held in React state is never mutated.
  return activeState().slowOperations
}

export function getMainThreadAgentType(): string | undefined {
  return activeState().mainThreadAgentType
}

export function setMainThreadAgentType(agentType: string | undefined): void {
  activeState().mainThreadAgentType = agentType
}

export function getIsRemoteMode(): boolean {
  return activeState().isRemoteMode
}

export function setIsRemoteMode(value: boolean): void {
  activeState().isRemoteMode = value
}

// System prompt section accessors

export function getSystemPromptSectionCache(): Map<string, string | null> {
  return activeState().systemPromptSectionCache
}

export function setSystemPromptSectionCacheEntry(
  name: string,
  value: string | null,
): void {
  activeState().systemPromptSectionCache.set(name, value)
}

export function clearSystemPromptSectionState(): void {
  activeState().systemPromptSectionCache.clear()
}

// Last emitted date accessors (for detecting midnight date changes)

export function getLastEmittedDate(): string | null {
  return activeState().lastEmittedDate
}

export function setLastEmittedDate(date: string | null): void {
  activeState().lastEmittedDate = date
}

export function getAdditionalDirectoriesForClaudeMd(): string[] {
  return activeState().additionalDirectoriesForClaudeMd
}

export function setAdditionalDirectoriesForClaudeMd(
  directories: string[],
): void {
  activeState().additionalDirectoriesForClaudeMd = directories
}

export function getAllowedChannels(): ChannelEntry[] {
  return activeState().allowedChannels
}

export function setAllowedChannels(entries: ChannelEntry[]): void {
  activeState().allowedChannels = entries
}

export function getHasDevChannels(): boolean {
  return activeState().hasDevChannels
}

export function setHasDevChannels(value: boolean): void {
  activeState().hasDevChannels = value
}

export function getPromptCache1hAllowlist(): string[] | null {
  return activeState().promptCache1hAllowlist
}

export function setPromptCache1hAllowlist(allowlist: string[] | null): void {
  activeState().promptCache1hAllowlist = allowlist
}

export function getPromptCache1hEligible(): boolean | null {
  return activeState().promptCache1hEligible
}

export function setPromptCache1hEligible(eligible: boolean | null): void {
  activeState().promptCache1hEligible = eligible
}

export function getAfkModeHeaderLatched(): boolean | null {
  return activeState().afkModeHeaderLatched
}

export function setAfkModeHeaderLatched(v: boolean): void {
  activeState().afkModeHeaderLatched = v
}

export function getFastModeHeaderLatched(): boolean | null {
  return activeState().fastModeHeaderLatched
}

export function setFastModeHeaderLatched(v: boolean): void {
  activeState().fastModeHeaderLatched = v
}

export function getCacheEditingHeaderLatched(): boolean | null {
  return activeState().cacheEditingHeaderLatched
}

export function setCacheEditingHeaderLatched(v: boolean): void {
  activeState().cacheEditingHeaderLatched = v
}

export function getThinkingClearLatched(): boolean | null {
  return activeState().thinkingClearLatched
}

export function setThinkingClearLatched(v: boolean): void {
  activeState().thinkingClearLatched = v
}

/**
 * Reset beta header latches to null. Called on /clear and /compact so a
 * fresh conversation gets fresh header evaluation.
 */
export function clearBetaHeaderLatches(): void {
  activeState().afkModeHeaderLatched = null
  activeState().fastModeHeaderLatched = null
  activeState().cacheEditingHeaderLatched = null
  activeState().thinkingClearLatched = null
}

export function getPromptId(): string | null {
  return activeState().promptId
}

export function setPromptId(id: string | null): void {
  activeState().promptId = id
}

