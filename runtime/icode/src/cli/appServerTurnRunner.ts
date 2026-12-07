import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { ask } from '../QueryEngine.js'
import type { SessionChangesService } from '../services/sessionChanges/types.js'
import { resizeInboundImages } from './inboundImageResize.js'
import { requestSdkAttachment, restoreSdkAttachmentMedia, serializeSdkAttachmentMedia } from './sdkAttachmentAccess.js'
import { MAX_ATTACHMENT_RESPONSE_BYTES } from '../../../../src/attachmentProtocol.js'
import type { AttachmentDescriptor } from '../../../../src/types.js'
import { assertValidContextForRecovery, loadThreadRecovery, saveThreadRecovery } from './threadRecovery.js'
import {
  clearMultimodalStateForThread,
  emitAdeCapabilitiesIfChanged,
  ensureMultimodalCapabilityProbed,
  prewarmMultimodalCapability,
} from '../services/multimodal/capability.js'
import { messageHasRawImages } from '../services/multimodal/imageOps.js'
import {
  clearMultimodalNoticesForThread,
  resetMultimodalNoticesForTurn,
} from '../services/multimodal/notices.js'
import { buildTokenUsageFrame } from '../services/compact/autoCompact.js'
import { getMainLoopModel, parseUserSpecifiedModel } from '../utils/model/model.js'
import { offloadOversizedPrompt } from '../utils/userInputOffload.js'
import { init } from '../entrypoints/init.js'
import { ensureModelStringsInitialized } from '../utils/model/modelStrings.js'
import { initializeToolPermissionContext, transitionPermissionMode, isRootWithoutSandbox } from '../utils/permissions/permissionSetup.js'
import { hasPermissionsToUseTool } from '../utils/permissions/permissions.js'
import { filterToolsByDenyRules, getTools } from '../tools.js'
import { filterIntegrationToolsAgainstNonIntegrationTools } from '../utils/toolPool.js'
import { getCommands, getCommandName, clearCommandsCache } from '../commands.js'
import {
  prefetchAllMcpResources,
  dropServerConnectionCache,
  dropServerFetchCaches,
  clearMcpAuthCache,
} from '../services/mcp/client.js'
import { clearKeychainCache } from '../utils/secureStorage/macOsKeychainHelpers.js'
import { filterToolsByServer } from '../services/mcp/utils.js'
import { AppServerV1 } from '@loom/host-protocol'
import { getAllMcpConfigs } from '../services/mcp/config.js'
import { refreshGlobalConfigFromDiskIfChanged } from '../utils/config.js'
import { serializeTrailing } from './serializeTrailing.js'
import { createIdleDisposer } from './idleDisposer.js'
import { getAgentDefinitionsWithOverrides, clearAgentDefinitionsCache } from '../tools/AgentTool/loadAgentsDir.js'
import { getDefaultAppState, type AppState } from '../state/AppStateStore.js'
import { getInitialEffortSetting } from '../utils/effort.js'
import { onChangeAppState } from '../state/onChangeAppState.js'
import { createStore, type Store } from '../state/store.js'
import { getCwdState, getMainLoopModelOverride, getSessionId, switchSession } from '../bootstrap/state.js'
import { registerBundledExtensions } from '../bootstrap/registerBundledExtensions.js'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join, sep } from 'path'
import { readIdentitySystemPromptFile } from '../utils/identitySystemPrompt.js'
import {
  getUserInputsDir,
  registerPersistedUserInputDirForSession,
  USER_INPUTS_SUBDIR,
} from '../utils/userInputStorage.js'
import { randomUUID } from '../utils/crypto.js'
import {
  cloneFileStateCache,
  createFileStateCacheWithSizeLimit,
  READ_FILE_STATE_CACHE_SIZE,
  type FileStateCache,
} from '../utils/fileStateCache.js'
import {
  outputSchema as permissionToolOutputSchema,
  permissionPromptToolResultToPermissionDecision,
  type Output as PermissionToolOutput,
} from '../utils/permissions/PermissionPromptToolResultSchema.js'
import { createUserMessage, createAssistantMessage } from '../utils/messages.js'
import { isInterruptMarkerContent } from '../utils/queryHelpers.js'
import { restoreImagesForContext } from '../services/multimodal/orchestrator.js'
import {
  adoptResumedSessionFile,
  flushSessionStorage,
  getTranscriptPath,
  resetSessionFilePointer,
  restoreSessionMetadata,
} from '../utils/sessionStorage.js'
import { loadConversationForResume } from '../utils/conversationRecovery.js'
import { restoreSessionStateFromLog } from '../utils/sessionRestore.js'
import { asSessionId } from '../types/ids.js'
import { validateUuid } from '../utils/uuid.js'
import { captureConversationCheckpoint, validateConversationTranscriptForResume } from '../services/conversationFork/snapshot.js'
import type { CanUseToolFn } from '../types/canUseTool.js'
import type { Message } from '../types/message.js'
import type { TurnRunner, TurnEvent } from './appServerDaemon.js'
import { validateServerEvent, validateModeFromEnv, type ValidateMode } from './appServerEventValidation.js'
import { mapCommandSource, getSlashCommandScopeExtras } from '../utils/messages/systemInit.js'
import { isDaemonDisabledCommand, isDaemonHiddenSlashCommand } from './daemonCommandPolicy.js'
import {
  getDirectProviderThreadState,
  isDirectProviderMode,
  isPathInsideRealRoot,
  safeRealpath,
} from './directProviderState.js'
import {
  buildSkillsSystemPrompt,
  type SkillCatalogScanResult,
} from '../../../../src/skillsStore.js'
import {
  openOrCreateSessionJournal,
  SessionPersistenceError,
  type OpenJournalOptions,
  type SessionJournalWriter,
} from './sessionJournal.js'
import type { SessionLockHandle } from './sessionLock.js'
import { flushPendingUserInputOffloads, resetPendingUserInputOffloads } from '../utils/userInputOffload.js'
import {
  buildDomainKnowledgeSystemPrompt,
  type DomainKnowledgeScanResult,
} from './domainKnowledge.js'
import { scanSdkResource } from './sdkResourceScan.js'
import { registerFileReadListener } from '../tools/FileReadTool/FileReadTool.js'
import { SDK_WEB_TOOLS } from './sdkWebTools.js'
import { SdkSkillTool } from '../tools/SdkSkillTool/SdkSkillTool.js'
import { combineAppServerAppendSystemPrompt } from '../services/api/directProviderRequest.js'

const DIRECT_PROVIDER_ALLOWED_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'Edit',
  'Write',
  'Bash',
  'AskUserQuestion',
  'submit_result',
])

/** thread.start.initialMessages 的历史条目（与 @loom/host-protocol AppServerV1.InitialMessage 同形）。 */
export interface InitialMessageInput {
  role: string
  text: string
  images?: { mediaType: string; data: string }[]
}

/**
 * daemon 每轮结束补发的 token_usage 帧，刷新宿主 ContextMeter。
 *
 * 为什么 daemon 需要单独补发：legacy --print / SDK 路径每轮由 autoCompactIfNeeded 的
 * isPrintMode 分支 stdout 直写 token_usage；daemon 不带 --print（isPrintMode=false）故那条不触发，
 * 内核 ask() 仅在 compact_boundary 才 yield token_usage。若不补发，ContextMeter 平时只能回退显示
 * spawnedContextLimit 的「0% 假象」（见 webview ContextMeter.tsx / readyMessageHandler.ts），
 * 直到第一次压缩才更新。
 *
 * 形状必须「扁平」（顶层 current/threshold/sessionId…）以对齐 AppServerNormalizer.normalizeTokenUsage
 * 与 SDK messageNormalizer（两者都读顶层字段）；嵌套成 {type,data} 会被 normalize 成 current=0。
 * current 由 buildTokenUsageSnapshot → tokenCountWithEstimation 计算：openai 兼容代理（GLM/千问）
 * usage 输入侧全 0 时走估算兜底，显示近似非 0 值而非卡 0。
 */
export function buildDaemonTokenUsageFrame(
  messages: readonly Message[],
  model: string,
  threadId: string,
): Record<string, unknown> {
  // 帧构造收敛到 buildTokenUsageFrame（扁平形状 SSOT），本函数只保留 daemon 语义命名
  return buildTokenUsageFrame(messages, model, threadId, 'turn_end')
}

/**
 * Phase 6 / Phase 2c 子片 5.2-5.4：app-server daemon 的真实 turn 执行。
 *
 * 设计：docs/plans/2026-06-19-phase6-2c-turnrunner-build-plan.md（路径 c + 归一化 B）。
 *
 * - bootstrapDaemonRuntime()（5.2）：daemon 启动一次，组合已导出 bootstrap 砖块——init（memoized，含
 *   enableConfigs/mTLS/telemetry）+ ensureModelStringsInitialized + initializeToolPermissionContext
 *   （default 审批基线）+ getTools + getCommands + getAgentDefinitionsWithOverrides。
 *   这些都是 main.tsx main() 进 headless 分支前做的事，但 daemon 模式 main() 不跑（cli.tsx gate 早于
 *   import main.js），故在此组合而非重构出货路径。模型不在此 pin：runTurn 按本 thread mainLoopModelOverride
 *   （thread.start.model）→ LOOM_API_MODEL env → 默认逐级解析，故宿主选中的 ADE 模型不被覆盖。
 * - createProductionTurnRunner()（5.3+5.4）：每 thread 一份 per-thread Store<AppState> + mutableMessages +
 *   readFileState（绝不复用 main() 单例 headlessStore，跨 thread 串状态）；每轮 turn 在 dispatch 已包的
 *   runInThread 内驱动内核 ask()，**yield 原始 SDKMessage 给 daemon dispatch 层**；daemon dispatch 恒经
 *   AppServerNormalizer 归一化为 typed v1 ServerEvent 再 emit（Phase 6 终态：迁移期 typedEvents 协商已删 E1）。
 *
 * 权限：default 审批基线——need-approval 工具经 makeCanUseTool → DaemonIO permission_request 让宿主审批；
 * allow/deny 直接由 hasPermissionsToUseTool 返回。thread.start.permissionMode（含 bypassPermissions）经
 * setThreadPermissionMode 热切本 thread 模式。
 */

/**
 * daemon 启动一次组合出的全局运行时。
 *
 * 注意 commands/agents 的归属：它们随 **thread 的 cwd**（项目级 `.loom/commands`、`.loom/agents`）变，而 daemon 池
 * 的复用键**排除 cwd**（design §10/D6：同 ADE-config 不同 cwd 的 tab 共享一个 daemon）。故 commands/agents 不是
 * 真正的「全局共享」——这里持有的是 **daemon 启动 cwd（bootstrapCwd）那一份**，仅作为该 cwd 的预热/默认；turn 执行
 * 时按本 thread 实际 cwd 重新解析（createProductionTurnRunner 内 per-cwd 懒加载 + 缓存），避免「首个 cwd 预加载、
 * 后续不同 cwd 的 thread 复用错误 slash commands/agents」。baseTools/toolPermissionContext 与 cwd 无关，真全局共享。
 */
export interface DaemonRuntime {
  commands: Awaited<ReturnType<typeof getCommands>>
  baseTools: ReturnType<typeof getTools>
  agents: Awaited<ReturnType<typeof getAgentDefinitionsWithOverrides>>['activeAgents']
  toolPermissionContext: Awaited<ReturnType<typeof initializeToolPermissionContext>>['toolPermissionContext']
  /**
   * daemon 启动一次连接的 user-scope MCP（design §10/D6：fork LOOM PATCH 已禁项目级 .mcp.json，MCP 配置
   * user-global、不随 thread cwd 变 → daemon 级共享给所有 thread，对齐 legacy print.ts 把
   * appState.mcp.{clients,tools,commands} 喂 ask）。clients 透传给 ask 供系统提示 + 资源（`@` 引用 MCP resource）；
   * tools 经本 thread 权限上下文 deny 过滤后并入工具池；commands 是 MCP slash 命令。连接失败时三者皆空（fail-safe）。
   */
  mcp: Awaited<ReturnType<typeof prefetchAllMcpResources>>
  /** daemon 启动 cwd：上面 commands/agents 即按此 cwd 解析；turn runner 据此 seed per-cwd 缓存，避开首 thread 重载。 */
  bootstrapCwd: string
}

/**
 * daemon 模式禁用的工具（5.5 并发安全）：EnterWorktree/ExitWorktree 用 `process.chdir` 改**整个进程** cwd
 * （EnterWorktreeTool.ts:101/126/134），多会话 daemon 下并发 thread 会互相踩 cwd → fail-closed 直接从工具池
 * 剔除（与 fork 全局禁 EnterPlanMode 同思路，但仅 daemon 作用域，legacy --print 不受影响）。
 * 内核 cwd 的常规读写走 getCwdState/setCwdState（State per-thread，ALS 隔离，安全）；唯独 process.chdir 例外。
 */
const DAEMON_DISABLED_TOOLS = new Set(['EnterWorktree', 'ExitWorktree'])

/**
 * 整段 seedInitialMessages 里超大历史落盘的**总**等待预算（见 seedInitialMessages 内注释）。
 * 与内核单次落盘的 PERSIST_TIMEOUT_MS 同量级：一条消息挂住和 K 条消息挂住，dispatch 循环
 * 被阻塞的时间应该一样。
 */
const SEED_OFFLOAD_TOTAL_BUDGET_MS = 5_000
const INTEGRATION_READY_MAX_WAIT_MS = 10_000

function waitForIntegrationReady(
  ready: Promise<void>,
  maxWaitMs: number,
): Promise<void> {
  return new Promise(resolve => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, maxWaitMs)
    ready.then(finish, finish)
  })
}

function waitForIntegrationReadyOrAbort(
  ready: Promise<void>,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    let settled = false
    const finish = (completed: boolean) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(completed)
    }
    const onAbort = () => finish(false)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) finish(false)
    else ready.then(() => finish(true), () => finish(true))
  })
}

/**
 * daemon 命令池加载入口：getCommands + 剔除级过滤（bugs#1291 的 /exit /quit /logout，判定与理由见
 * daemonCommandPolicy）。bootstrapDaemonRuntime 与 per-cwd 懒加载共用同一份，保证「宿主看到的清单」
 * 与「ask() 能执行的清单」同源，不会一边藏起来一边还能跑。
 *
 * 注意与隐藏级的分工：本函数动的是**命令池本身**（不可执行）；隐藏级只在两条下发线上过滤
 * （仍可执行 → 落兜底提示），故不在这里做。
 */
async function loadDaemonCommands(cwd: string): Promise<DaemonRuntime['commands']> {
  const commands = await getCommands(cwd)
  // 来源归一化在此处做一次（此刻手上是内核 Command 对象，有 loadedFrom）；判定只吃归一化后的值，
  // 与隐藏级两条下发线同一形状，见 daemonCommandPolicy 头注释。
  return commands.filter((c) => !isDaemonDisabledCommand(c.name, mapCommandSource(c)))
}

/**
 * 每个 thread 的初始 AppState。
 *
 * - toolPermissionContext 克隆一份（不与 runtime 共享引用），使 setThreadPermissionMode 改本 thread 的
 *   mode 不串其它 thread。初始 mode = bootstrap 的 default（runtime.toolPermissionContext.mode）；
 *   thread.start 携带 permissionMode 时由 dispatch 在建会话后立即 setThreadPermissionMode 覆盖。
 * - effortValue 从 userSettings 回读（对齐 TUI：main.tsx 建初始状态时同样 seed 这一份）。
 *   `getDefaultAppState()` 恒给 undefined，daemon 若不补这一步，`/effort high` 写进盘里的值**没有任何
 *   读取方** —— 用户设完下次开会话又回到 auto，落盘等于白写（GUI 侧没有别的 effort 入口，全靠这条命令）。
 *   `updateSettingsForSource` 写完会 resetSettingsCache，故同一 daemon 里后开的 thread 读得到刚改的值。
 *   env `LOOM_EFFORT_LEVEL` 的优先级不在这里处理：它在 resolveAppliedEffort 时才覆盖，与 TUI 同链路。
 */
export function createThreadInitialState(runtime: DaemonRuntime): AppState {
  return {
    ...getDefaultAppState(),
    toolPermissionContext: { ...runtime.toolPermissionContext },
    effortValue: getInitialEffortSetting(),
  }
}

export async function bootstrapDaemonRuntime(cwd: string): Promise<DaemonRuntime> {
  await init()
  await ensureModelStringsInitialized()
  if (isDirectProviderMode()) {
    const { toolPermissionContext } = await initializeToolPermissionContext({
      allowedToolsCli: [],
      disallowedToolsCli: [],
      permissionMode: 'default',
      allowDangerouslySkipPermissions: false,
      addDirs: [],
    })
    const baseTools = getTools(toolPermissionContext).filter(
      // Windows can reap a live Runtime tree, but cannot guarantee reaping a
      // command's descendants after its own shell exits. Keep Bash unavailable.
      (t) => !DAEMON_DISABLED_TOOLS.has(t.name) && DIRECT_PROVIDER_ALLOWED_TOOLS.has(t.name) &&
        (process.platform !== 'win32' || t.name !== 'Bash'),
    )
    return {
      commands: [],
      baseTools,
      agents: [],
      toolPermissionContext,
      mcp: { clients: [], tools: [], commands: [] },
      bootstrapCwd: cwd,
    }
  }
  // 注册 binary 内置 bundled skills + builtin plugins。daemon 从 cli.tsx 直接 return（不经 main.tsx），
  // 缺这步则 create-user-skill / simplify / debug 等在所有 GUI 宿主缺失。必须在首个 getCommands() 前调
  // （getCommands per-cwd memoize；晚于它则该 cwd 缓存住空的 bundled 列表）。SSOT 见 registerBundledExtensions。
  registerBundledExtensions()
  // default 模式（5.5）：需审批的工具走 canUseTool → DaemonIO permission_request 审批，而非 bypass 自动放行
  // （fail-closed 基线；thread/start 携带 permissionMode 覆盖留后续）。
  const { toolPermissionContext } = await initializeToolPermissionContext({
    allowedToolsCli: [],
    disallowedToolsCli: [],
    permissionMode: 'default',
    allowDangerouslySkipPermissions: false,
    addDirs: [],
  })
  // QueryEngine 直接用传入的 tools（不再经 assembleToolPool 重派生），故在此剔除即对模型不可见。
  const baseTools = getTools(toolPermissionContext).filter((t) => !DAEMON_DISABLED_TOOLS.has(t.name))
  const [commands, agentDefs, mcp] = await Promise.all([
    loadDaemonCommands(cwd),
    getAgentDefinitionsWithOverrides(cwd),
    loadDaemonMcpResources(),
  ])
  return {
    commands,
    baseTools,
    agents: agentDefs.activeAgents,
    toolPermissionContext,
    mcp,
    bootstrapCwd: cwd,
  }
}

/**
 * daemon 启动一次连接 user-scope MCP servers（~/.loom/settings.json 的 mcpServers）→ {clients, tools, commands}。
 * fork LOOM PATCH 已禁项目级 .mcp.json，MCP 配置 user-global、不随 thread cwd 变，故 daemon 级连一次共享给所有 thread。
 * fail-safe 回空：无 MCP 优于阻断 daemon 启动（prefetchAllMcpResources 内部对连接失败已 resolve 空，仅 getAllMcpConfigs
 * 读配置可能抛，故这里再裹一层 try/catch）。
 * 注：MCP elicitation（服务端中途要用户输入）暂未接 daemon 通道，属 spec §11 follow-up；工具/资源/slash 命令本身可用。
 */
async function loadDaemonMcpResources(): Promise<Awaited<ReturnType<typeof prefetchAllMcpResources>>> {
  try {
    // getAllMcpConfigs 的 user scope 读 getGlobalConfig()，那是内存缓存 —— 外部写入常态靠 1s 轮询
    // 的 freshness watcher 回填。宿主写完 MCP 配置会立刻发 mcp/reconnect（bugs#1330），赶在轮询前
    // 到达时会读到写入前的快照。故重载前先按需做一次同步 freshness 检查（只推进、不回落）。
    refreshGlobalConfigFromDiskIfChanged()
    const { servers } = await getAllMcpConfigs()
    return await prefetchAllMcpResources(servers)
  } catch {
    return { clients: [], tools: [], commands: [] }
  }
}

type DisabledIntegrationRuntime = {
  getIntegrationTools: (_baseTools?: unknown) => never[]
  dispose: () => Promise<void>
}

/** 一个 thread 跨 turn 持有的 per-thread 会话态（store + 累积消息 + 文件缓存）。 */
interface ThreadSession {
  store: Store<AppState>
  /** ask() 跨轮原地追加（同引用），故按 thread 持久。 */
  mutableMessages: Message[]
  recoveryFile?: string
  readFileState: FileStateCache
  /** SDK 直连模式不启用远端集成能力网关；保持无操作接口。 */
  integrationRuntime: DisabledIntegrationRuntime
  integrationReady: Promise<void>
  /** thread.start.appendSystemPromptFile 读盘后的普通附加 prompt，每轮 turn 注入 ask()。 */
  appendSystemPrompt?: string
  /** 分叉子会话继承的外部化资源路径映射提示词，与 appendSystemPrompt 拼接注入 ask()。 */
  forkResourcePrompt?: string
  /** thread.start.identitySystemPromptFile 读盘后的必选产品身份 prompt。 */
  identitySystemPrompt?: string
  /**
   * thread.start.maxTurns（runaway 兜底，对齐 legacy `--max-turns`）：每轮 turn 注入 ask() 的 maxTurns。
   * 仅 > 0 时存（0/缺省存 undefined → ask() 不限 turn）。语义与 legacy print stream-json 一致：per-message
   * （每轮 turn/send = 一次 ask()，turn 计数 per-ask 重置，单条用户消息的 agentic loop 上限）。
   */
  maxTurns?: number
  /**
   * 会话净差异服务（spec 2026-09-07-composer-diff-summary §6.2）：dispatch 在 thread/start
   * 打开后挂到 session，ask() 注入 QueryEngine（子代理经 createSubagentContext 继承）。
   */
  sessionChanges?: SessionChangesService
  journalWriter?: SessionJournalWriter
  sessionLock?: SessionLockHandle
  logId?: string
  journalPersistenceFailed?: boolean
  activeWorking?: {
    messages: Message[]
    readFileState: FileStateCache
  }
}

/** daemon 发给宿主的 turn 事件（threadId 由 dispatch 标，emit 只给 event 体）。 */
export type DaemonEmit = (threadId: string, event: TurnEvent) => void

/** dispatch 的 permission/respond 路由到此：解析某 thread 的 pending can_use_tool。
 *  updatedInput = 用户在弹窗里编辑过的工具入参（缺省用原始）；updatedPermissions = always_allow 持久化规则。 */
export type PermissionResponder = (
  threadId: string,
  requestId: string,
  decision: string,
  updatedInput?: Record<string, unknown>,
  updatedPermissions?: Record<string, unknown>[],
) => boolean

/** pending can_use_tool 的回填载荷（decision + 用户编辑的入参 / always_allow 规则）。 */
interface PermissionResolution {
  decision: string
  updatedInput?: Record<string, unknown>
  updatedPermissions?: Record<string, unknown>[]
}

/**
 * text + 可选 images → ask() 的 prompt（纯文本走 string，带图走 content block 数组）。
 *
 * 块顺序与空文本处理必须对齐 legacy 宿主侧 buildUserContent（packages/icode-sdk/src/session.ts）：
 * **image block 在前、text block 在后，且空文本（trim 后为空）不推 text block**。两点都 load-bearing：
 *   1. 图片在前 = GUI 多模态约定，宿主侧 `@` 文件引用解析依赖文本块在末尾（顺序反了会破坏引用展开）。
 *   2. 空 text block 会被 Anthropic API 拒（纯图片消息此前会生成非法空 text block）。
 */
function buildPrompt(text: string, images?: { mediaType: string; data: string }[]): string | ContentBlockParam[] {
  if (images === undefined || images.length === 0) return text
  const blocks: ContentBlockParam[] = []
  for (const img of images) {
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType as 'image/png', data: img.data },
    })
  }
  if (text.trim()) blocks.push({ type: 'text', text })
  return blocks
}

/** production TurnRunner + 配套的 permission/respond 路由（5.5 交互式 can_use_tool）+ thread 释放（S1）。 */
export interface ProductionTurnRunner {
  setIntegrationDelegationPolicy: (threadId: string, policy: AppServerV1.IntegrationDelegationPolicy) => void
  runTurn: TurnRunner
  /** dispatch 收到 permission/respond 时调用，解析对应 thread 的 pending can_use_tool。 */
  respondPermission: PermissionResponder
  /** dispatch 收到 thread/stop 时调用，释放该 thread 的 per-thread session（store/messages/cache）。 */
  disposeThread: (threadId: string) => Promise<void>
  /** dispatch 收到 thread.start.permissionMode / thread/setPermissionMode 时调用，热切本 thread 权限模式。 */
  setThreadPermissionMode: (threadId: string, mode: string) => void
  /** dispatch 收到 thread.start.initialMessages 时调用，把宿主历史灌进本 thread 的 mutableMessages（D3-A）。 */
  seedInitialMessages: (threadId: string, messages: InitialMessageInput[]) => Promise<void>
  /** dispatch 收到 thread.start.resumeEngineSessionId 时调用，从内核 JSONL 恢复完整对话 DAG。 */
  resumeEngineSession: (
    threadId: string,
    engineSessionId: string,
    forkResourceAliases?: AppServerV1.ConversationResourceAlias[],
  ) => Promise<void>
  /** Restore a Runner-owned native checkpoint and report whether a persisted checkpoint existed. */
  setRecoveryFile: (
    threadId: string,
    file: string,
    options?: { skipRestore?: boolean; createIfMissing?: boolean },
  ) => { restored: boolean; restoredMessageCount: number }
  openSessionJournal: (
    threadId: string,
    options: OpenJournalOptions,
  ) => Promise<{ logId: string; restored: boolean; restoredMessageCount: number; journalFile: string; artifactsDir: string }>
  beginTurnPersistence: (threadId: string, runId: string, text: string, attachments?: AttachmentDescriptor[]) => { logId: string } | undefined
  recordAssistantMessage: (threadId: string, runId: string, messageId: string, text: string) => { ok: boolean; error?: string }
  finalizeTurnPersistence: (
    threadId: string,
    input: {
      runId: string
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
      errorCode?: string
      errorMessage?: string
      compacted: boolean
    },
  ) => Promise<{ persistenceFailed?: boolean; persistenceError?: string }>
  /** Return a raw token_usage frame for the thread's current messages (used on resumeEngineSession). */
  getThreadTokenUsageEvent: (threadId: string) => Record<string, unknown> | undefined
  /** test-only：读取本 thread 当前 mutableMessages 副本。生产代码勿依赖。 */
  getThreadMessagesForTest: (threadId: string) => Message[]
  /** dispatch 收到 thread.start.appendSystemPromptFile 时调用，读盘并缓存普通附加 prompt。 */
  setAppendSystemPromptFile: (threadId: string, file: string) => void
  /** dispatch 收到 thread.start.identitySystemPromptFile 时调用；失败抛错使 thread/start 回滚。 */
  setIdentitySystemPromptFile: (threadId: string, file: string) => void
  /** dispatch 收到 thread.start.maxTurns 时调用，缓存本 thread runaway 上限（每轮 ask() 注入；对齐 legacy --max-turns）。 */
  setMaxTurns: (threadId: string, maxTurns: number) => void
  /**
   * 会话净差异（spec 2026-09-07-composer-diff-summary §6.2）：dispatch 在 thread/start
   * 打开服务后挂到本 thread session（每轮 ask() 注入 QueryEngine）。undefined = 不可用 / 未协商。
   */
  setSessionChanges: (threadId: string, service: SessionChangesService | undefined) => void
  /**
   * A2：thread/reloadCommands —— 解析本 thread cwd（getCwdState，须在 runInThread 上下文内调）的 slash 命令 + agents
   * （+ daemon 级 MCP slash 命令），回传宿主驱动斜杠菜单。对齐 legacy reload_plugins 的 commands/agents。
   * 「reload」语义：先穿透缓存重读磁盘（用户增删改项目级 commands/agents/skills 后即时生效），再返回。
   */
  reloadCommands: () => Promise<AppServerV1.ThreadReloadCommandsResult>
  /**
   * A2：mcp/status —— 从 daemon 级 runtime.mcp.clients 构造 MCP server 状态（user-scope，每 daemon 共享），回传
   * 宿主驱动 MCP 面板。对齐 legacy mcp_status 的 mcpServers（含 connected server 的 per-server tools + 注解）。
   */
  mcpStatus: () => AppServerV1.McpServerStatus[]
  /**
   * A2(a)：mcp/reconnect —— daemon 级重新 prefetch user-scope MCP（重连失败/needs-auth 的 server），原地更新
   * runtime.mcp（共享 daemon → 后续所有 thread 的 turn/reloadCommands/mcpStatus 即读新值），返回刷新后的状态。
   * 共享 MCP 语义：一次 reconnect 刷新整个 daemon 的 MCP 池（B3 后 daemon 共享，此为正确粒度）。
   */
  reconnectMcp: () => Promise<AppServerV1.McpServerStatus[]>
  /** test-only：当前 sessions Map 大小（活跃 thread 数）。生产代码勿依赖。 */
  readonly sessionCount: number
}

/** 内核已知权限模式（fail-closed：未知模式忽略，不放开）。auto/dontAsk 视内核 feature gate 而定，一并列入白名单。 */
const KNOWN_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto', 'dontAsk'])

/**
 * A4：subactivity tick 间隔（毫秒）。0 = 不起 timer（测试用 / 关闭心跳）。生产由 runAppServerDaemon
 * 从 LOOM_APP_SERVER_SUBACTIVITY_TICK_MS env 读取，默认 5000ms（与 SDK SubactivityTracker 默认对齐：
 * subactivityTracker.ts:70 `opts.tickMs ?? 5000`）。VSCode 经 appServerOptionsFromConfig 注入 user 设置覆盖；
 * IntelliJ / VS / loom-cli 走 5000ms 默认，跨宿主一致。
 */
/**
 * 把「直发」emit（permission_request 等不经 normalizer.process() 的事件）包一层与 normalizer 出口同一道
 * fail-closed 校验（validateServerEvent）。
 * - off（prod 默认）：直通 rawEmit，零开销、绝不 throw（保内核「绝不 throw」不变式）。
 * - throw（测试/CI）：直发事件不合约即 throw —— 拦 requestId/toolUseId/input 等漏字段（SDK 接收端会把缺字段
 *   转空串/空对象，导致审批回填按 `${threadId}:${requestId}` 找不到 pending，静默失效）。
 * - warn：写 stderr 诊断但仍 emit。
 * 导出以便单测；createProductionTurnRunner 用它包住 can_use_tool 的 permission_request 直发（review !328 P2）。
 */
export function makeValidatedEmit(rawEmit: DaemonEmit, mode: ValidateMode): DaemonEmit {
  if (mode === 'off') return rawEmit
  return (threadId, event) => {
    const err = validateServerEvent(event)
    if (err !== null) {
      if (mode === 'throw') throw new Error(`appServerTurnRunner 直发不合约事件：${err}`)
      else process.stderr.write(`[appServerTurnRunner] invalid direct-emit event: ${err}\n`)
    }
    rawEmit(threadId, event)
  }
}

export function createProductionTurnRunner(
  runtime: DaemonRuntime,
  rawEmit: DaemonEmit,
  options: {
    integrationRuntimeOptions?: {
      bootstrapTimeoutMs?: number
      integrationSubsessionDelegation?: boolean
    }
  } = {},
): ProductionTurnRunner {
  // permission_request 等「直发」事件不经 normalizer.process()，在此接入与 normalizer 出口同一道 fail-closed
  // 校验（见 makeValidatedEmit）。否则校验器虽列 permission_request 于 KNOWN/REQUIRED_FIELDS 却从不真校验它（review !328 P2）。
  const emit = makeValidatedEmit((threadId, event) => {
    if (event.type === 'error' && event.fatal === true) {
      const dp = getDirectProviderThreadState(threadId)
      if (dp) {
        dp.turnFatalError = {
          code: typeof event.code === 'string' ? event.code : undefined,
          message: typeof event.message === 'string' ? event.message : undefined,
        }
      }
    }
    rawEmit(threadId, event)
  }, validateModeFromEnv())

  // per-thread 会话态按 threadId 懒建。清理（thread 结束时删除条目）随 dispatch 的 thread-dispose
  // 通知一并接（子片 5.5 lifecycle）；当前长驻 daemon 内按 thread 数累积，单实例下可接受。
  const sessions = new Map<string, ThreadSession>()
  const integrationDelegationPolicies = new Map<string, AppServerV1.IntegrationDelegationPolicy>()

  // commands/agents 随 thread cwd 变（项目级 .loom/commands、.loom/agents），而 daemon 池复用键排除 cwd
  // （同 ADE-config 不同 cwd 的 tab 共享一个 daemon）→ 必须按 thread 实际 cwd 解析，不能复用 daemon 启动 cwd
  // 那一份（否则不同 cwd 的 thread 拿到错误 slash commands/agents）。按 cwd 懒加载 + 进程内缓存，并用 bootstrap
  // 结果 seed daemon 启动 cwd，避开首 thread 重载。
  const commandsByCwd = new Map<string, DaemonRuntime['commands']>([[runtime.bootstrapCwd, runtime.commands]])
  const agentsByCwd = new Map<string, DaemonRuntime['agents']>([[runtime.bootstrapCwd, runtime.agents]])
  const getCommandsForCwd = async (cwd: string): Promise<DaemonRuntime['commands']> => {
    if (isDirectProviderMode()) return []
    const cached = commandsByCwd.get(cwd)
    if (cached !== undefined) return cached
    const loaded = await loadDaemonCommands(cwd)
    commandsByCwd.set(cwd, loaded)
    return loaded
  }
  const getAgentsForCwd = async (cwd: string): Promise<DaemonRuntime['agents']> => {
    if (isDirectProviderMode()) return []
    const cached = agentsByCwd.get(cwd)
    if (cached !== undefined) return cached
    const loaded = (await getAgentDefinitionsWithOverrides(cwd)).activeAgents
    agentsByCwd.set(cwd, loaded)
    return loaded
  }
  // pending can_use_tool：key=`${threadId}:${requestId}`，value=等审批回填的 resolve（decision + 编辑入参 / 规则）。
  const pendingPermissions = new Map<string, { toolName: string; resolve: (resolution: PermissionResolution) => void }>()

  const getSession = (threadId: string): ThreadSession => {
    const existing = sessions.get(threadId)
    if (existing !== undefined) return existing
    const initialState = createThreadInitialState(runtime)
    const requestedBootstrapTimeoutMs =
      options.integrationRuntimeOptions?.bootstrapTimeoutMs ??
      INTEGRATION_READY_MAX_WAIT_MS
    const bootstrapTimeoutMs = Math.min(
      INTEGRATION_READY_MAX_WAIT_MS,
      Math.max(0, requestedBootstrapTimeoutMs),
    )
    const integration: { runtime: DisabledIntegrationRuntime; ready: Promise<void> } = {
      runtime: {
        getIntegrationTools: () => [],
        dispose: async () => {},
      },
      ready: Promise.resolve(),
    }
    const session: ThreadSession = {
      store: createStore(initialState, onChangeAppState),
      mutableMessages: [],
      readFileState: createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE),
      integrationRuntime: integration.runtime,
      integrationReady: waitForIntegrationReady(
        integration.ready,
        bootstrapTimeoutMs,
      ),
    }
    sessions.set(threadId, session)
    // E2 sanity：sessions Map 大小超阈值说明 thread/stop 未被正常调用（泄漏预警）。
    // 不硬 cap，仅告警——合法多会话场景无需中止；ops 通过 warn 日志排查。
    const SESSION_WARN_THRESHOLD = 200
    if (sessions.size > SESSION_WARN_THRESHOLD) {
      console.warn(`[app-server] sessions Map size (${sessions.size}) exceeds threshold (${SESSION_WARN_THRESHOLD}). Possible thread leak — check thread/stop is called for every thread/start.`)
    }
    return session
  }

  const saveRecovery = (threadId: string, session: ThreadSession): void => {
    const dpState = getDirectProviderThreadState(threadId)
    if (isDirectProviderMode() ? dpState?.disablePersistence !== false : false) return
    if (session.recoveryFile) {
      saveThreadRecovery(session.recoveryFile, threadId, session.mutableMessages, session.maxTurns)
    }
  }

  const setRecoveryFile = (
    threadId: string,
    file: string,
    recoveryOptions?: { skipRestore?: boolean; createIfMissing?: boolean },
  ): { restored: boolean; restoredMessageCount: number } => {
    const session = getSession(threadId)
    session.recoveryFile = file
    if (recoveryOptions?.skipRestore) return { restored: false, restoredMessageCount: 0 }
    const recovered = loadThreadRecovery(file, threadId)
    if (!recovered) {
      if (recoveryOptions?.createIfMissing) {
        saveThreadRecovery(file, threadId, session.mutableMessages, session.maxTurns)
      }
      return { restored: false, restoredMessageCount: 0 }
    }
    session.mutableMessages.push(...recovered.messages)
    session.maxTurns ??= recovered.maxTurns
    const dpState = getDirectProviderThreadState(threadId)
    if (dpState?.artifactsDir) {
      const userInputsDir = join(dpState.artifactsDir, USER_INPUTS_SUBDIR)
      if (existsSync(userInputsDir)) {
        registerPersistedUserInputDirForSession(getSessionId(), userInputsDir)
      }
    }
    return { restored: true, restoredMessageCount: recovered.messages.length }
  }

  const openSessionJournal = async (
    threadId: string,
    opts: OpenJournalOptions,
  ): Promise<{ logId: string; restored: boolean; restoredMessageCount: number; journalFile: string; artifactsDir: string }> => {
    const session = getSession(threadId)
    const opened = await openOrCreateSessionJournal(opts)
    session.journalWriter = opened.writer
    session.sessionLock = opened.lock
    session.logId = opened.logId
    session.journalPersistenceFailed = false
    session.mutableMessages.length = 0
    session.mutableMessages.push(...opened.messages)
    if (session.maxTurns === undefined && opened.maxTurns !== undefined) {
      session.maxTurns = opened.maxTurns
    }
    const userInputsDir = join(opened.artifactsDir, USER_INPUTS_SUBDIR)
    if (existsSync(userInputsDir)) {
      registerPersistedUserInputDirForSession(getSessionId(), userInputsDir)
    }
    const dpState = getDirectProviderThreadState(threadId)
    if (dpState) {
      dpState.journalFile = opened.journalFile
      dpState.artifactsDir = opened.artifactsDir
      dpState.journalPersistenceFailed = false
    }
    return {
      logId: opened.logId,
      restored: opened.restored,
      restoredMessageCount: opened.restoredMessageCount,
      journalFile: opened.journalFile,
      artifactsDir: opened.artifactsDir,
    }
  }

  const beginTurnPersistence = (threadId: string, runId: string, text: string, attachments?: AttachmentDescriptor[]): { logId: string } | undefined => {
    const session = getSession(threadId)
    if (!session.journalWriter) return undefined
    if (session.journalPersistenceFailed) {
      throw new SessionPersistenceError('Session journal persistence has previously failed')
    }
    resetPendingUserInputOffloads(threadId)
    try {
      session.journalWriter.appendTurnStarted({ runId, text, attachments })
      return { logId: session.logId! }
    } catch (err) {
      session.journalPersistenceFailed = true
      const dpState = getDirectProviderThreadState(threadId)
      if (dpState) dpState.journalPersistenceFailed = true
      if (err instanceof SessionPersistenceError) throw err
      throw new SessionPersistenceError(
        `Failed to write turn.started: ${err instanceof Error ? err.message : String(err)}`,
        err,
      )
    }
  }

  const recordAssistantMessage = (
    threadId: string,
    runId: string,
    messageId: string,
    text: string,
  ): { ok: boolean; error?: string } => {
    const session = sessions.get(threadId)
    if (!session?.journalWriter || session.journalPersistenceFailed) {
      return { ok: true }
    }
    try {
      session.journalWriter.appendMessageCompleted({ runId, messageId, text })
      return { ok: true }
    } catch (err) {
      session.journalPersistenceFailed = true
      const dpState = getDirectProviderThreadState(threadId)
      if (dpState) dpState.journalPersistenceFailed = true
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const finalizeTurnPersistence = async (
    threadId: string,
    input: {
      runId: string
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
      errorCode?: string
      errorMessage?: string
      compacted: boolean
    },
  ): Promise<{ persistenceFailed?: boolean; persistenceError?: string }> => {
    const session = sessions.get(threadId)
    if (!session) return {}
    const working = session.activeWorking
    session.activeWorking = undefined

    if (!session.journalWriter) {
      if (isDirectProviderMode() && working && input.status === 'completed') {
        session.mutableMessages = serializeSdkAttachmentMedia(working.messages.filter((m) => m.type !== 'progress'))
        session.readFileState = working.readFileState
      }
      return {}
    }

    if (session.journalPersistenceFailed) {
      await flushPendingUserInputOffloads(threadId, { ignoreErrors: true })
      return {
        persistenceFailed: true,
        persistenceError: 'Session journal write failed earlier in this turn',
      }
    }

    if (input.status === 'completed') {
      try {
        await flushPendingUserInputOffloads(threadId)
        const cleanMessages = serializeSdkAttachmentMedia(
          (working?.messages ?? session.mutableMessages).filter((m) => m.type !== 'progress'),
        )
        session.journalWriter.commitCompletedTurn({
          runId: input.runId,
          messages: cleanMessages,
          maxTurns: session.maxTurns,
          compacted: input.compacted,
        })
        session.mutableMessages = cleanMessages
        if (working) {
          session.readFileState = working.readFileState
        }
        return {}
      } catch (err) {
        session.journalPersistenceFailed = true
        const dpState = getDirectProviderThreadState(threadId)
        if (dpState) dpState.journalPersistenceFailed = true
        return {
          persistenceFailed: true,
          persistenceError: err instanceof Error ? err.message : String(err),
        }
      }
    }

    await flushPendingUserInputOffloads(threadId, { ignoreErrors: true })
    try {
      session.journalWriter.commitNonCompletedTurn({
        runId: input.runId,
        status: input.status,
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
      })
      return {}
    } catch (err) {
      session.journalPersistenceFailed = true
      const dpState = getDirectProviderThreadState(threadId)
      if (dpState) dpState.journalPersistenceFailed = true
      return {
        persistenceFailed: true,
        persistenceError: err instanceof Error ? err.message : String(err),
      }
    }
  }

  // 宿主不回填 permission/respond 的超时兜底（fail-closed deny）。默认 0 = 不超时（靠 turn/interrupt 或
  // thread/stop 解除——两者都按 deny 收尾）；ops 可经 env 设正值作额外保险，防宿主崩溃后 turn 永久挂起。
  const permissionTimeoutMs = Math.max(0, Number(process.env.LOOM_APP_SERVER_PERMISSION_TIMEOUT_MS) || 0)

  // 本 thread 的 can_use_tool：先走内核 hasPermissionsToUseTool（allow/deny 直接返回，default 模式下需审批者回 'ask'）；
  // 'ask' → 经 DaemonIO 发 permission_request 事件并挂 pending，等 permission/respond 回填决定。
  // 镜像 structuredIO.createCanUseTool 但路由换成 daemon 通道；hook 竞态留后续（用户审批即 fail-closed 兜底）。
  const makeCanUseTool = (threadId: string): CanUseToolFn => {
    return async (tool, input, ctx, assistantMessage, toolUseId, forceDecision) => {
      const currentMode = ctx.getAppState().toolPermissionContext.mode
      // In 'default' mode, every foreground Bash command requires a fresh host decision,
      // including commands the standalone CLI classifies as read-only or previously allowed.
      const result = isDirectProviderMode() && tool.name === 'Bash' && currentMode !== 'bypassPermissions'
        ? { behavior: 'ask' as const, message: 'Bash requires one-time host approval' }
        : forceDecision ?? (await hasPermissionsToUseTool(tool, input, ctx, assistantMessage, toolUseId))
      if (result.behavior === 'allow' || result.behavior === 'deny') return result
      // result 此时是 'ask' 决策：tool.checkPermissions / PreToolUse 链可能在此改写过工具入参（result.updatedInput），
      // 它才是后续展示 + 执行的有效入参。丢掉它 → 宿主审批面板展示旧参数、放行后按旧参数执行（Codex !303）。
      // 镜像 hasPermissionsToUseTool 各 allow 分支的 getUpdatedInputOrFallback（updatedInput ?? input）语义。
      const effectiveInput = result.updatedInput ?? input
      const requestId = randomUUID()
      const key = `${threadId}:${requestId}`
      let timer: ReturnType<typeof setTimeout> | undefined
      let abortListener: (() => void) | undefined
      // 'ask' 分支的 suggestions（PermissionUpdate[]）必须随事件流出：宿主弹窗据此生成「始终允许」的
      // updatedPermissions（permission/respond.updatedPermissions）；丢掉它 → always_allow 仅本次放行、规则不落盘
      // （镜像 structuredIO.createCanUseTool 的 permission_suggestions 透传）。
      const suggestions = result.suggestions
      const resolution = await new Promise<PermissionResolution>((resolve) => {
        pendingPermissions.set(key, { toolName: tool.name, resolve })
        emit(threadId, {
          type: 'permission_request',
          requestId,
          toolName: tool.name,
          toolUseId,
          input: effectiveInput,
          ...(suggestions !== undefined ? { permissionSuggestions: suggestions } : {}),
        })
        // 内核单方面放弃这条审批时，除了按 deny 收尾，还必须**告诉宿主它已失效**（bugs#1365 续）：
        // 审批是请求-响应对，请求方放弃却不发撤销信令，宿主无从区分「还在等」与「已放弃」，那张卡就
        // 永远留在审批队列里。子任务并行时尤其致命——subagent 中途结束会在轮次进行中留下一串死卡，
        // 用户点掉一张、下一张长相几乎相同的补位，表现为「点了允许卡片不消失」，真正在等的那条被埋在
        // 后面 → turn 盲等（现场日志：22 条审批响应里 20 条打在宿主已不再跟踪的 requestId 上）。
        // delete 成功才发：返回 false = 宿主的 permission/respond 已抢先解掉，那是正常终态，不该撤卡。
        const giveUp = (reason: string): void => {
          if (!pendingPermissions.delete(key)) return
          emit(threadId, { type: 'permission_cancel', requestId, reason })
          resolve({ decision: 'deny' })
        }
        // turn 中断（turn/interrupt）→ 解除挂起，按 deny 收尾（fail-closed）。
        abortListener = () => giveUp('aborted')
        ctx.abortController.signal.addEventListener('abort', abortListener, { once: true })
        // 已经 aborted 的 signal 不会给新监听器补触发（AbortSignal 语义）。工具循环与 abort 竞态时
        // canUseTool 可能在本轮 abort **之后**才被调到：那时上面的 permission_request 已经发给宿主、
        // pending 已挂表，监听器却永不回调 —— 宿主留一张永远不会被撤的卡，内核这次 await 永不 resolve，
        // turn 挂死。补一次同步检查，保住「终态必达其一」（spec 2026-08-06 §7 不变式 1）。
        if (ctx.abortController.signal.aborted) giveUp('aborted')
        if (permissionTimeoutMs > 0) {
          timer = setTimeout(() => giveUp('timeout'), permissionTimeoutMs)
          timer.unref?.()
        }
      })
      if (timer !== undefined) clearTimeout(timer)
      if (abortListener) ctx.abortController.signal.removeEventListener('abort', abortListener)
      pendingPermissions.delete(key)
      const allowed = resolution.decision === 'allow' || resolution.decision === 'allow-always'
      // 入参优先级（审批语义命门，否则按旧入参执行已改过的工具调用）：用户在弹窗里编辑过的 > PreToolUse/
      // checkPermissions 改写过的 effectiveInput（绝不能回落到最原始 input，否则丢掉权限链的入参改写）。
      // always_allow 规则经 outputSchema 容错解析（malformed 条目落回 undefined，对齐 structuredIO.createCanUseTool）。
      const rawOutput = allowed
        ? {
            behavior: 'allow' as const,
            updatedInput: resolution.updatedInput ?? effectiveInput,
            ...(resolution.updatedPermissions !== undefined
              ? { updatedPermissions: resolution.updatedPermissions }
              : {}),
            toolUseID: toolUseId,
          }
        : { behavior: 'deny' as const, message: 'User denied permission via app-server', toolUseID: toolUseId }
      const parsed = permissionToolOutputSchema().safeParse(rawOutput)
      const output: PermissionToolOutput = parsed.success
        ? parsed.data
        : { behavior: 'deny', message: 'User denied permission via app-server', toolUseID: toolUseId }
      // 末参传 effectiveInput（非原始 input）：宿主回空 updatedInput 时 permissionPromptToolResultToPermissionDecision
      // 的兜底用它，确保权限链改写过的入参不被原始 input 覆盖。
      return permissionPromptToolResultToPermissionDecision(output, tool, effectiveInput, ctx)
    }
  }

  const runTurnForThread: TurnRunner = async function* ({
    threadId, text, images, attachments, messageId, skill, skillArgs, abortController, interruptedTurnContext,
  }) {
    // dispatch loop 已 runInThread({threadId}) 包裹本调用 → 内核 accessor（getCwdState 等）路由到本 thread State。
    // LOOM PATCH (multimodal): turn 起点发一帧能力快照（spec 2026-08-04 §5 投递机制）——
    // SDK 事件队列按 thread drain 且只在 turn 事件流内 flush，turn 边界是唯一送得到宿主的时机。
    //
    // 含图 turn **等**一次握手（codex R2 P1）：出站门控是同步纯函数、跑在 queryModel 里，
    // 早于 tunnelFetch 那次 available()。不等的话冷启动首个含图 turn 恒读 unknown、原图照发，
    // ADE 实际不支持时只能以 -32052 收尾、逼用户重发。无图 turn 仍 fire-and-forget 预热
    // （"先聊两句再发图"的路径若不在此拨号，能力会一直停在 unknown）。
    // 两者都幂等：池 single-flight + 已连上时立即返回 + 值未变不重发事件。
    //
    // 判据是「本次要发出去的**整个上下文**含不含图」而不是「本轮新增了图」（codex R3 P1）：
    // 恢复带图会话后用户首轮只发文字时 images 为空，但 mutableMessages 里的历史图照样出站，
    // 落回同一个冷启动坑。扫描是 O(消息数) 提前退出的浅遍历，每 turn 一次，相对一次 LLM 调用可忽略。
    //
    // 等握手时**必须**把本轮 signal 传下去（review 修复）：握手上限是 CONNECT_TIMEOUT_MS(15s)，
    // endpoint 不可达时会走满，且只有 -32601 / initialize 被拒才 sticky —— 网络类失败每个含图
    // turn 都重复。这 15s 里一个事件都还没 yield，不接 signal 的话用户按 Stop 完全无效。
    const session = getSession(threadId)
    if (!(await waitForIntegrationReadyOrAbort(
      session.integrationReady,
      abortController.signal,
    ))) return
    const activeMessages = session.activeWorking?.messages ?? session.mutableMessages
    const outboundCarriesImages =
      (images !== undefined && images.length > 0) || activeMessages.some(messageHasRawImages)
    if (outboundCarriesImages) await ensureMultimodalCapabilityProbed(abortController.signal)
    else prewarmMultimodalCapability()
    emitAdeCapabilitiesIfChanged(true)
    // 通知去重窗口按 turn 推进：error_notice 的 severity=warning 在 webview 里是 10s 自动消失的
    // transient 提示，若去重按 thread 只发一次，用户错过那 10s 后本会话所有历史图继续被静默剥掉，
    // 正是本次改造要消灭的形态。窗口=turn 后「这一轮真剥了图」每次都会说一遍，同一轮内仍只发一次。
    resetMultimodalNoticesForTurn()
    // 模型解析：本 thread mainLoopModelOverride（thread.start.model，ALS 读）作 userSpecifiedModel 无条件透传
    // （等价 legacy --model，绕过 availableModels allowlist，保私有/自定义 ADE 模型不被改写）；未携带 model →
    // undefined → ask() 回落 getMainLoopModel()（读 LOOM_API_MODEL env / settings / 默认）。绝不能固定
    // getDefaultMainLoopModel()——那会覆盖宿主选中的 ADE 模型（打错模型 / 404）。
    const threadModel = getMainLoopModelOverride()
    // 按本 thread 实际 cwd 解析 commands/agents（per-cwd 缓存）：daemon 池复用键排除 cwd，同一 daemon 会服务
    // 不同 cwd 的 thread，固定用 runtime.commands/agents（daemon 启动 cwd 那份）会让后续 cwd 拿到错误项目级配置。
    const cwd = getCwdState()
    const [commands, agents] = await Promise.all([getCommandsForCwd(cwd), getAgentsForCwd(cwd)])
    // MCP 工具/资源/slash 命令并入（design §10/D6 daemon 级 MCP，否则启用 app-server 后 MCP 全失，相对 legacy 回退）：
    // tools = baseTools + 本 thread IntegrationTool + 权限上下文 deny 过滤后的 MCP tools；三分区按该顺序
    // 去重，保证 core 优先、integration 次之、MCP 最后。不走 assembleToolPool——它经 getTools 会重新引入
    // 被 DAEMON_DISABLED_TOOLS 剔除的 EnterWorktree/ExitWorktree；commands 并入 MCP slash 命令；
    // mcpClients 透传给 ask 供系统提示 + 资源（`@` 引用 MCP resource）。
    const allowedMcpTools = filterToolsByDenyRules(runtime.mcp.tools, session.store.getState().toolPermissionContext)
    const integrationTools = filterToolsByDenyRules(
      session.integrationRuntime.getIntegrationTools(runtime.baseTools),
      session.store.getState().toolPermissionContext,
    )
    const protectedIntegrationTools = filterIntegrationToolsAgainstNonIntegrationTools(
      integrationTools,
      [...runtime.baseTools, ...allowedMcpTools],
    )
    const rawTools = [...runtime.baseTools, ...protectedIntegrationTools, ...allowedMcpTools].filter(
      (tool, index, all) => all.findIndex(candidate => candidate.name === tool.name) === index,
    )
    const dpState = getDirectProviderThreadState(threadId)
    const filteredTools = dpState?.allowedTools
      ? rawTools.filter((tool) => dpState.allowedTools!.has(tool.name))
      : rawTools
    const toolsWithSkills =
      dpState?.skillsDirs && dpState.skillsDirs.length > 0 && dpState.allowedTools?.has(SdkSkillTool.name)
        ? [...filteredTools.filter((tool) => tool.name !== SdkSkillTool.name), SdkSkillTool]
        : filteredTools
    const sdkWebTools = SDK_WEB_TOOLS.filter(tool => dpState?.allowedTools?.has(tool.name))
    const tools = sdkWebTools.length
      ? [...toolsWithSkills.filter(tool => !sdkWebTools.some(web => web.name === tool.name)), ...sdkWebTools]
      : toolsWithSkills
    const commandsWithMcp = runtime.mcp.commands.length > 0 ? [...commands, ...runtime.mcp.commands] : commands
    // 兜底 resize（LOOM PATCH）：客户端（webview/loomx）已压缩到 1MB base64 目标，这里只兜
    // 「宿主漏接压缩」的图——超预算才触发 sharp，常见路径零开销；fail-open 见 inboundImageResize.ts。
    const resizedImages = await resizeInboundImages(images)
    const attachmentImages: { mediaType: string; data: string }[] = []
    let attachmentBytes = 0
    for (const attachment of attachments ?? []) {
      if (!attachment.mediaType.startsWith('image/')) continue
      if (getDirectProviderThreadState(threadId)?.modelConfig?.inputCapabilities?.images !== true) {
        throw new Error('Model image input is not enabled for this session')
      }
      for (const part of await requestSdkAttachment(attachment.id, {}, abortController.signal)) {
        if (part.type !== 'image') throw new Error('Expected a validated image attachment')
        attachmentBytes += Buffer.byteLength(part.data)
        if (attachmentBytes > MAX_ATTACHMENT_RESPONSE_BYTES) throw new Error('Images exceed the request budget')
        attachmentImages.push(part)
      }
    }

    // 每条新用户任务首次模型请求前扫描并加载行业资料目录（不依赖启动缓存）
    let domainKnowledgeAppendPrompt: string | undefined
    const scanOptions = { signal: abortController.signal, protectedState: dpState, threadId }
    if (dpState?.domainKnowledgeDir) {
      const directory = dpState.domainKnowledgeDir
      const scan = await scanSdkResource('domain_knowledge', {
        directory,
        expectedRealRoot: dpState.realDomainKnowledgeDir,
      }, scanOptions).catch((error): DomainKnowledgeScanResult => ({
        directory,
        status: 'error',
        entryFiles: [],
        totalMarkdownFiles: 0,
        truncated: false,
        errorMessage: `domain_knowledge_unavailable: ${error instanceof Error ? error.message : String(error)}`,
      }))
      if (scanOptions.signal.aborted) return
      emit(threadId, {
        type: 'domain_knowledge_status',
        directory: scan.directory,
        status: scan.status,
        entryFiles: scan.entryFiles,
        totalMarkdownFiles: scan.totalMarkdownFiles,
        truncated: scan.truncated,
        ...(scan.errorMessage ? { errorMessage: scan.errorMessage } : {}),
      } as unknown as TurnEvent)
      if (scan.status === 'error') {
        const errMsg = scan.errorMessage ?? 'domainKnowledgeDir unavailable'
        emit(threadId, {
          type: 'error',
          code: 'domain_knowledge_unavailable',
          message: errMsg,
          fatal: true,
        } as unknown as TurnEvent)
        return
      }
      domainKnowledgeAppendPrompt = buildDomainKnowledgeSystemPrompt(
        scan,
        dpState.domainKnowledgeMode ?? 'hybrid',
      )
    }

    // 每轮首次模型请求前重扫受控本地 skillsDirs（无全局缓存，fail-closed）
    let skillsAppendPrompt: string | undefined
    let explicitSkillContextPrefix: string | undefined
    if (dpState?.skillsDirs && dpState.skillsDirs.length > 0) {
      const directories = dpState.skillsDirs
      const skillScan = await scanSdkResource('skills_catalog', {
        directories,
        expectedRealRoots: dpState.realSkillsDirs,
      }, scanOptions).catch((error): SkillCatalogScanResult => ({
        status: {
          directories,
          status: 'error',
          skills: [],
          totalSkills: 0,
          truncated: false,
          warnings: [],
          errorMessage: `skills_unavailable: ${error instanceof Error ? error.message : String(error)}`,
        },
        entriesByName: new Map(),
      }))
      if (scanOptions.signal.aborted) return
      emit(threadId, {
        type: 'skills_status',
        directories: skillScan.status.directories,
        status: skillScan.status.status,
        skills: skillScan.status.skills,
        totalSkills: skillScan.status.totalSkills,
        truncated: skillScan.status.truncated,
        warnings: skillScan.status.warnings,
        ...(skillScan.status.errorMessage ? { errorMessage: skillScan.status.errorMessage } : {}),
      } as unknown as TurnEvent)
      if (skillScan.status.status === 'error') {
        const errMsg = skillScan.status.errorMessage ?? 'skillsDirs unavailable'
        emit(threadId, {
          type: 'error',
          code: 'skills_unavailable',
          message: errMsg,
          fatal: true,
        } as unknown as TurnEvent)
        return
      }
      dpState.activeSkillCatalog = skillScan.entriesByName
      skillsAppendPrompt = buildSkillsSystemPrompt(skillScan)

      if (skill) {
        const entry = skillScan.entriesByName.get(skill)
        if (!entry) {
          emit(threadId, {
            type: 'error',
            code: 'skills_unavailable',
            message: `skills_unavailable: Requested skill "${skill}" was not found in configured skillsDirs`,
            fatal: true,
          } as unknown as TurnEvent)
          return
        }
        try {
          const loaded = await scanSdkResource('skill_body', { entry, args: skillArgs }, scanOptions)
          if (scanOptions.signal.aborted) return
          emit(threadId, {
            type: 'skill_invoked',
            name: entry.name,
            skillDir: entry.skillDir,
            skillFile: entry.skillFile,
            trigger: 'explicit',
          } as unknown as TurnEvent)
          explicitSkillContextPrefix = [
            `<invoked_skill name="${entry.name}" dir="${entry.skillDir}" trigger="explicit">`,
            loaded.content,
            '</invoked_skill>',
          ].join('\n')
        } catch (err) {
          if (scanOptions.signal.aborted) return
          emit(threadId, {
            type: 'error',
            code: 'skills_unavailable',
            message: `skills_unavailable: Failed to load requested skill "${skill}": ${err instanceof Error ? err.message : String(err)}`,
            fatal: true,
          } as unknown as TurnEvent)
          return
        }
      }
    } else if (skill) {
      emit(threadId, {
        type: 'error',
        code: 'invalid_config',
        message: `Explicit skill invocation ("${skill}") requires SessionOptions.skillsDirs`,
        fatal: true,
      } as unknown as TurnEvent)
      return
    }

    const inventory = attachments?.length
      ? 'SDK attachments: ' + JSON.stringify(attachments).replace(/@/g, '\\u0040') + '\nUse Read with attachment_id to inspect a document.'
      : undefined
    const effectiveText = [explicitSkillContextPrefix, text, inventory]
      .filter((part): part is string => Boolean(part))
      .join('\n\n')

    const unregisterFileRead = dpState?.realDomainKnowledgeDir
      ? registerFileReadListener((readPath) => {
          if (!readPath.toLowerCase().endsWith('.md')) return
          const realPath = safeRealpath(readPath)
          if (isPathInsideRealRoot(realPath, dpState.realDomainKnowledgeDir!)) {
            emit(threadId, { type: 'domain_knowledge_read', filePath: realPath } as unknown as TurnEvent)
          }
        })
      : undefined

    const currentTokenUsage = (): TurnEvent => buildDaemonTokenUsageFrame(
      session.activeWorking?.messages ?? session.mutableMessages,
      typeof threadModel === 'string' ? parseUserSpecifiedModel(threadModel) : getMainLoopModel(),
      threadId,
    ) as TurnEvent
    let publishedResultUsage = false
    try {
    for await (const message of ask({
      commands: commandsWithMcp,
      prompt: buildPrompt(effectiveText, attachmentImages.length ? [...(resizedImages ?? []), ...attachmentImages] : resizedImages),
      promptUuid: messageId as import('crypto').UUID | undefined,
      interruptedTurnContext,
      cwd,
      tools,
      mcpClients: runtime.mcp.clients,
      canUseTool: makeCanUseTool(threadId),
      mutableMessages: session.activeWorking?.messages ?? session.mutableMessages,
      getReadFileCache: () => session.activeWorking?.readFileState ?? session.readFileState,
      setReadFileCache: (cache) => {
        if (session.activeWorking) session.activeWorking.readFileState = cache
        else session.readFileState = cache
      },
      getAppState: () => session.store.getState(),
      setAppState: session.store.setState,
      setSDKStatus: (status) => {
        if (!isDirectProviderMode()) {
          emit(threadId, { type: 'session_status', status } as unknown as TurnEvent)
        }
      },
      abortController,
      agents,
      // 逐 token 流式（2026-07-21，三宿主）：产出 stream_event 帧 → normalizer 合帧（review F9，
      // 首 delta 立即 + 自适应阈值）合成 partial_assistant_text/thinking（emitOn ALL_HOSTS）→
      // 三宿主 translator → 共享 webview-ui 打字效果。
      // 这是 daemon 链路 stream_event 的唯一源头开关；主循环 stream_event 恒 parent_tool_use_id=null，
      // subagent 内层流由 normalizer 的 parent 门兜底不入主 timeline。
      includePartialMessages: true,
      userSpecifiedModel: typeof threadModel === 'string' ? threadModel : undefined,
      ...(() => {
        // LOOM PATCH: Put host instructions after English SDK policies and append a static tail language policy in direct-provider mode.
        const combinedAppendPrompt = combineAppServerAppendSystemPrompt({
          sessionAppendSystemPrompt: session.appendSystemPrompt,
          domainKnowledgeAppendPrompt,
          skillsAppendPrompt,
          forkResourcePrompt: session.forkResourcePrompt,
          directProvider: isDirectProviderMode(),
        })
        return combinedAppendPrompt ? { appendSystemPrompt: combinedAppendPrompt } : {}
      })(),
      ...(session.identitySystemPrompt !== undefined ? { identitySystemPrompt: session.identitySystemPrompt } : {}),
      // runaway 兜底（对齐 legacy --max-turns）：thread.start.maxTurns > 0 时注入，per-message 计数
      //（query.ts 经 query/maxTurns.ts 的 maxTurnsStop 判定 → max_turns_reached → result(error_max_turns)）。
      ...(session.maxTurns !== undefined ? { maxTurns: session.maxTurns } : {}),
      // 会话净差异：dispatch 在 thread/start 打开的服务注入 QueryEngine（子代理经
      // createSubagentContext 继承同一引用；未启用时 undefined，零影响）。
      ...(session.sessionChanges !== undefined ? { sessionChanges: session.sessionChanges } : {}),
    })) {
      if (message.type === 'result' && message.parent_tool_use_id == null) {
        // 三宿主在 result/checkpoint 回调中绑定锚点用量并保存会话；必须先发布本轮最终水位。
        yield currentTokenUsage()
        publishedResultUsage = true
      }
      // 原样透传内核 SDKMessage（同 legacy stdout stream-json 形状）。
      // A4 typed-events 归一化在 daemon dispatch 层（appServerDaemon.ts），使 fake runner 测试可覆盖。
      yield message as TurnEvent
    }
    } finally {
      unregisterFileRead?.()
    }
    // 会话净差异：turn 终态强制最终核实（spec §6.4「turn 终态强制安排最终刷新，不等下一次
    // 消息」）。成功路径与 dispatch catch 的失败路径共用 service.refresh() 这一个核实入口；
    // 核实队列独立于工具 AbortSignal（refresh 只读磁盘）。事件经订阅回调（dispatch 订阅）推送。
    if (session.sessionChanges !== undefined) {
      await session.sessionChanges.refresh().catch(() => {})
    }
    // 无 result 的正常结束仍补发快照；抛错时沿用 dispatch 错误路径，不重复发送完成态水位。
    if (!publishedResultUsage) yield currentTokenUsage()
  }

  const respondPermission: PermissionResponder = (threadId, requestId, decision, updatedInput, updatedPermissions) => {
    const key = `${threadId}:${requestId}`
    const pending = pendingPermissions.get(key)
    if (!pending) return false
    if (isDirectProviderMode() && (
      (decision !== 'allow' && decision !== 'deny') ||
      updatedPermissions !== undefined ||
      (updatedInput !== undefined && pending.toolName !== 'AskUserQuestion')
    )) return false
    pendingPermissions.delete(key)
    pending.resolve({ decision, updatedInput, updatedPermissions })
    return true
  }

  // thread.start.permissionMode / thread/setPermissionMode：热切本 thread 权限模式（per-thread，不串其它）。
  // 经内核 transitionPermissionMode SSOT（与 print.ts set_permission_mode 同款：{ ...transition(from,to,ctx), mode:to }）
  // 改本 thread session.store 的 toolPermissionContext.mode；下一次工具调用的 hasPermissionsToUseTool 即按新模式判定
  // （bypassPermissions 短路自动放行 / default 走 can_use_tool 审批）。调用方 dispatch 已包 runInThread（ALS 隔离）。
  const setThreadPermissionMode = (threadId: string, mode: string): string | undefined => {
    if (!KNOWN_PERMISSION_MODES.has(mode)) return undefined // 未知模式 fail-closed 忽略（不放开权限）
    let effective = mode
    // S1（安全 fail-closed）：root 且环境未标记 sandbox 时拒绝 bypassPermissions 自动放行，降级为 default
    // （逐工具审批）。对齐 setup.ts 启动期 root 守卫；daemon 多 thread 不能 process.exit，故降级 + 告警
    // （用户改见审批弹窗）。塌缩前此守卫由 setup.ts(boot bypass) + 已删的 host sessionFactory 承担，daemon 路径
    // boot 恒 default、bypass 改由本热切应用 → 守卫漏掉（本次治本）。逃生口 IS_SANDBOX=1 等见 isRootWithoutSandbox。
    if (mode === 'bypassPermissions' && isRootWithoutSandbox()) {
      console.warn(
        '[app-server] 拒绝 bypassPermissions：检测到以 root 运行且环境未标记 sandbox' +
          '（IS_SANDBOX / LOOM_BUBBLEWRAP / LOOM_ASSUME_SANDBOX 均未设）。本 thread 降级为 default' +
          '（逐工具审批）。如确认容器可信，设 IS_SANDBOX=1 恢复免审批。',
      )
      effective = 'default'
    }
    const session = getSession(threadId)
    const cur = session.store.getState().toolPermissionContext
    if (cur.mode === effective) return effective
    const next = { ...transitionPermissionMode(cur.mode, effective, cur), mode: effective } as typeof cur
    session.store.setState((s) => ({ ...s, toolPermissionContext: next }))
    return effective
  }

  // thread.start.initialMessages（D3-A）：把宿主权威历史灌进本 thread 的 mutableMessages，使首轮 turn 带历史上下文。
  // 经内核 createUserMessage/createAssistantMessage 构造正确的 kernel Message 形态（content 拍平 text + images）。
  // 必须在首轮 turn 前调（dispatch 在 thread/start 即调）。
  const seedInitialMessages = async (threadId: string, messages: InitialMessageInput[]): Promise<void> => {
    // LOOM PATCH (multimodal): thread 就绪即后台拨号探能力（spec 2026-08-04 §5 探测时机），
    // 把握手延迟从首个含图 turn 里挪走。fire-and-forget，失败静默（读数留 unknown = legacy）。
    prewarmMultimodalCapability()
    const session = getSession(threadId)
    // getSession 已立即启动 per-thread integration bootstrap；不要在共享 daemon 的串行
    // thread/start dispatch 路径等待它。首轮 runTurn 会在自己的异步任务里等待同一 promise。
    if (messages.length === 0) {
      if (!isDirectProviderMode()) {
        saveRecovery(threadId, session)
      }
      return
    }
    // 本 thread 的有效模型，口径与下方 usageModel 一致（override 必须过
    // parseUserSpecifiedModel，否则 alias/大小写拿到错的 context window 与阈值）。
    const seedThreadModel = getMainLoopModelOverride()
    const seedModel =
      typeof seedThreadModel === 'string'
        ? parseUserSpecifiedModel(seedThreadModel)
        : getMainLoopModel()
    // 落盘等待的**总**预算，覆盖整段 seed，而不是每条消息各等一次 PERSIST_TIMEOUT_MS。
    //
    // seedInitialMessages 被 thread/start 的 dispatch **同步 await**（appServerDaemon 的
    // `for await (const req of io.read())` 单循环，对比 turn/send 那条明确不 await），
    // 期间同一 daemon 上所有 thread 的 turn/send、turn/interrupt、permission/respond 全在
    // 排队。挂盘时（NFS / ADE 远端挂载 / 杀软扫大文件——正是 PERSIST_TIMEOUT_MS 为之而设
    // 的场景）逐条 5s 会把队头阻塞放大成 K×5s，而 seed 侧没有任何取消入口，用户想按的
    // interrupt 恰好也卡在这条队里。给整段一个共享上限，K 再大也只等一次。
    //
    // ⚠️ **实现方式是「压缩每条的超时」，不是「用 abort signal 掐断」。** 后者试过一版：
    // seed 的 deadline 与每条消息的 PERSIST_TIMEOUT_MS 同为 5000ms 而插入更早，Node 同
    // delay 定时器 FIFO ⇒ abort 必然先到，于是挂盘时**永远**走 abort 出口，而那一支当时
    // 不记任何日志（它的记录挂在 persistPromise 上，盘挂死时那个 promise 永不 settle）
    // —— 最需要留下记录的情形反而最安静。传剩余预算当超时既保住总时长上界，又让「真的
    // 等过却没等到」这件事有确定的记录点。
    //
    // 两条出口现在**产物相同**（都返回预览 + 引用块），差别只在可观测性，见
    // offloadOversizedUserInput 里 'gaveUp' 那一支：不再等 ≠ 落盘失败，在途 writeFile
    // 不被取消、慢盘上通常紧接着就写成了，拿「内容不可找回」把它丢掉是更坏的降级。
    //
    // 计的是**在 offload 上真实等掉的时间**，不含 resizeInboundImages：磁盘健康但图片多
    // 时不该因为 sharp 慢就把后面的文本判成等过了。`Math.max(0, ...)` 兜住系统时钟被
    // 向后步进（NTP 校正 / 容器挂起恢复）时 elapsed 为负、预算反而变大。
    let offloadWaitedMs = 0
    let offloadsWithoutBudget = 0
    for (const m of messages) {
      if (m.role === 'assistant') {
        session.mutableMessages.push(createAssistantMessage({ content: m.text }))
      } else {
        // 兜底 resize（LOOM PATCH）：旧客户端持久化的超大图会随 seed 每轮重发，超预算才触发 sharp，
        // 常见路径零开销；fail-open 语义见 inboundImageResize.ts 头注释。
        const images = await resizeInboundImages(m.images)
        // 超大文本的对位兜底（LOOM PATCH）。上面那行是图片的同款问题：宿主持久化的是
        // **用户原文**，daemon 重启 / resume / dead-CLI retry / 切 ADE / 切 workspace 都会把
        // 它原样灌回来，而这条路径不经 QueryEngine.submitMessage 的拦截点——于是「粘 20 万
        // 字符当轮被救下、重启后事故照旧复现」，功能的核心目标（会话可恢复）在 seed 之后
        // 不成立。图片有 resize 兜底而文本没有，是同一函数内的不对称。
        //
        // 落盘按内容哈希命名，同一段历史反复 seed 恒命中同一路径（EEXIST 幂等），不会每次
        // 重启多落一份。判定用已 seed 进来的部分当历史，逐条累积，与真实发送顺序一致。
        //
        // 走 offloadOversizedPrompt（拦截点唯一编排入口）而不是直接调
        // offloadOversizedUserInput：前者顺带把同条消息里的图片成本计入判定、并按原位置
        // 写回文本块。seed 与下游单点（processUserInput 里的 applyOversizedUserInputOffload）
        // 是仅有的两个拦截点。seed 的历史直接进 mutableMessages，不经分类——既不做 slash
        // 判定也不需要，那条推导已随拦截点收敛移到 processUserInputBase 的早退。
        const offloadStartedAt = Date.now()
        const remainingBudgetMs = Math.max(
          0,
          SEED_OFFLOAD_TOTAL_BUDGET_MS - offloadWaitedMs,
        )
        const builtPrompt = buildPrompt(m.text, images)
        const prompt = await offloadOversizedPrompt(
          builtPrompt,
          `seed-${threadId}`,
          seedModel,
          session.mutableMessages,
          {
            persistTimeoutMs: remainingBudgetMs,
            // 历史重放只走绝对阈值：相对阈值问的是「这一条会不会吃掉本轮剩余窗口」，而
            // seed 是一次性灌一批、`remaining` 逐条缩小，灌到后面每条几 KB 的普通历史都
            // 会被判超预算——只省几十字节，却给早已答完的历史消息挂上「必须先 Read 再
            // 回答」的祈使句，resume 长会话时模型一次收到几十条。事故形态（单条 20 万
            // 字符）由绝对阈值兜住，不受影响。
            absoluteThresholdOnly: true,
          },
        )
        offloadWaitedMs += Math.max(0, Date.now() - offloadStartedAt)
        // 只数「预算已耗尽 **且** 这一条真的落了盘」的：预算耗尽之后普通长度的历史消息
        // 照样会走这个分支，把它们算进来会虚报。offloadOversizedPrompt 不落盘时原样返回。
        if (remainingBudgetMs === 0 && prompt !== builtPrompt) {
          offloadsWithoutBudget++
        }
        const restored = createUserMessage({ content: prompt })
        restoreImagesForContext(restored)
        session.mutableMessages.push(restored)
      }
    }
    // 预算耗尽后落盘不再等待，那些消息的引用块对模型断言「全文已保存在 <path>」而在途写
    // 的结果未知（spec 未闭环 L）。汇总记一条而不是逐条记：逐条会在一次 thread/start 灌
    // K 条历史时刷 K 行同一句话，把内存里的错误环形缓冲挤爆。
    if (offloadsWithoutBudget > 0) {
      console.warn(
        `[app-server] seed offload budget (${SEED_OFFLOAD_TOTAL_BUDGET_MS}ms) exhausted after ` +
          `${offloadWaitedMs}ms; ${offloadsWithoutBudget} oversized history message(s) were ` +
          `persisted without waiting — their reference blocks claim the files exist while the ` +
          `writes are still in flight (thread ${threadId})`,
      )
    }
    saveRecovery(threadId, session)
  }

  const resumeEngineSession = async (
    threadId: string,
    engineSessionId: string,
    forkResourceAliases?: AppServerV1.ConversationResourceAlias[],
  ): Promise<void> => {
    const validId = validateUuid(engineSessionId)
    if (!validId) {
      throw Object.assign(new Error(`Invalid resumeEngineSessionId: ${engineSessionId}`), {
        code: 'resume_engine_session_error',
      })
    }
    try {
      await flushSessionStorage()
      await validateConversationTranscriptForResume(getCwdState(), validId)
    } catch (error) {
      throw Object.assign(new Error(`Cannot resume engine transcript: ${error instanceof Error ? error.message : String(error)}`), {
        code: 'resume_engine_session_error',
      })
    }
    prewarmMultimodalCapability()
    const session = getSession(threadId)
    switchSession(asSessionId(validId))
    await resetSessionFilePointer()
    const resumed = await loadConversationForResume(validId)
    if (!resumed || resumed.messages.length === 0) {
      throw Object.assign(new Error(`Engine session transcript not found or empty: ${validId}`), {
        code: 'resume_engine_session_error',
      })
    }
    const syntheticContUuid =
      resumed.turnInterruptionState.kind === 'interrupted_prompt' &&
      resumed.turnInterruptionState.message.isMeta
        ? resumed.turnInterruptionState.message.uuid
        : undefined
    for (const msg of resumed.messages) {
      if (syntheticContUuid !== undefined && msg.uuid === syntheticContUuid) continue
      restoreImagesForContext(msg)
      session.mutableMessages.push(msg)
    }
    restoreSessionStateFromLog(resumed, session.store.setState)
    restoreSessionMetadata({ ...resumed, worktreeSession: undefined })
    adoptResumedSessionFile()
    const userInputsDir = getUserInputsDir()
    const userInputsDirWithSep = userInputsDir.endsWith(sep) ? userInputsDir : userInputsDir + sep
    const hasPersistedUserInputs =
      Boolean(
        forkResourceAliases?.some(
          (alias) =>
            alias.currentPath === userInputsDir ||
            alias.currentPath.startsWith(userInputsDirWithSep),
        ),
      ) ||
      (() => {
        try {
          return readdirSync(userInputsDir).some((name) => /^[a-f0-9]{32}\.txt$/.test(name))
        } catch {
          return false
        }
      })()
    if (hasPersistedUserInputs) {
      registerPersistedUserInputDirForSession(validId, userInputsDir)
    }
    if (forkResourceAliases && forkResourceAliases.length > 0) {
      const mappingLines = forkResourceAliases.map(
        (alias) => `- ${alias.originalPath} -> ${alias.currentPath}`,
      )
      session.forkResourcePrompt = [
        'For inherited conversation resources in this forked session, use the copied file path instead of the original path:',
        ...mappingLines,
      ].join('\n')
    }
    saveRecovery(threadId, session)
  }

  // thread.start.appendSystemPromptFile：读盘并缓存普通宿主追加 prompt，runTurn 每轮注入
  // ask() 的 appendSystemPrompt（对齐 legacy main.tsx 读 --append-system-prompt-file → ask appendSystemPrompt）。
  // daemon 与宿主同机故路径有效；读盘失败 fail-safe 清空（与 legacy CLI 跳过 --append-system-prompt-file 同语义，
  // 身份强化是 best-effort，不为缺文件阻断整个会话）。必须在首轮 turn 前调（dispatch 在 thread/start 即调）。
  const setAppendSystemPromptFile = (threadId: string, file: string): void => {
    if (!file) return
    const session = getSession(threadId)
    if (file.startsWith('inline:')) {
      const inlineText = file.slice('inline:'.length)
      session.appendSystemPrompt = session.appendSystemPrompt
        ? `${inlineText}\n\n${session.appendSystemPrompt}`
        : inlineText
      return
    }
    try {
      const fromFile = readFileSync(file, 'utf8')
      session.appendSystemPrompt = session.appendSystemPrompt
        ? `${session.appendSystemPrompt}\n\n${fromFile}`
        : fromFile
    } catch {
      session.appendSystemPrompt = undefined
    }
  }

  const setIdentitySystemPromptFile = (threadId: string, file: string): void => {
    getSession(threadId).identitySystemPrompt = readIdentitySystemPromptFile(file)
  }

  // thread.start.maxTurns（对齐 legacy --max-turns）：缓存本 thread runaway 上限，runTurn 每轮注入 ask().maxTurns。
  // 仅 > 0（有效正整数）才存，<=0 / 非整数 / 非有限值一律落 undefined → ask() 不限 turn（与 legacy buildArgs
  // `maxTurns > 0` 才 push --max-turns、内核 `if (maxTurns && ...)` 双重 0=禁用语义一致）。宿主已 sanitize，此处
  // 再做一道 fail-safe 防御（防协议层未来放宽 / 异常入参绕过宿主 sanitize）。
  const setMaxTurns = (threadId: string, maxTurns: number): void => {
    const session = getSession(threadId)
    session.maxTurns = Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : undefined
  }

  // thread/stop：释放本 thread 的 session；任何残留 pending 审批按 deny 解除（fail-closed），防 Promise 悬挂。
  const disposeThread = async (threadId: string): Promise<void> => {
    await flushPendingUserInputOffloads(threadId, { ignoreErrors: true, deleteScope: true })
    const session = sessions.get(threadId)
    sessions.delete(threadId)
    integrationDelegationPolicies.delete(threadId)
    if (session) {
      session.activeWorking = undefined
      try {
        session.journalWriter?.close()
      } finally {
        session.sessionLock?.release()
      }
      await session.integrationRuntime.dispose().catch(() => {
        console.warn('[app-server] integration runtime dispose failed')
      })
    }
    // LOOM PATCH (multimodal): 清掉本 thread 的能力降级、emit 记录与通知去重 ——
    // 否则长驻 daemon 里这些 per-thread 记录只增不减，且 /clear、切历史会话后用户再也收不到
    // "图被剔除"的提示。
    clearMultimodalStateForThread(threadId)
    clearMultimodalNoticesForThread(threadId)
    const prefix = `${threadId}:`
    for (const [key, pending] of pendingPermissions) {
      if (key.startsWith(prefix)) {
        pendingPermissions.delete(key)
        pending.resolve({ decision: 'deny' })
      }
    }
  }

  // A2 thread/reloadCommands：本 thread cwd 的 slash 命令 + agents（dispatch 已包 runInThread → getCwdState
  // 路由本 thread）。镜像 runTurn 的 commandsWithMcp（并入 daemon 级 MCP slash 命令）+ legacy reload_plugins 的
  // commands/agents 映射（userInvocable 过滤、getCommandName、source 归一化；agents = agentType/whenToUse/model）。
  const reloadCommands = async (): Promise<AppServerV1.ThreadReloadCommandsResult> => {
    const cwd = getCwdState()
    // reloadCommands 是宿主显式「磁盘已变、重读」信号（对齐 legacy /reload-plugins → refreshActivePlugins
    // 的 clearAllCaches）。必须穿透**两层**缓存，否则用户增删改项目级 .loom/commands、.loom/agents、skills 后
    // reload 仍回旧数据：
    //   1) 内核 memoize：getCommands 的 loadAllCommands（+ skill/plugin 子缓存，clearCommandsCache 全清）、
    //      getAgentDefinitionsWithOverrides（clearAgentDefinitionsCache）。
    //   2) 本 runner 的 per-cwd 缓存（commandsByCwd/agentsByCwd）—— 它套在内核 memoize 之上，单清内核仍命中它。
    // 清完经 getCommandsForCwd/getAgentsForCwd 懒重载（重填两层）。runTurn 仍走缓存（每轮不重读，保性能）；
    // 只有这条显式 reload 路径重读磁盘。清整张 per-cwd map（非仅当前 cwd）以与内核全局 memoize 清除保持一致。
    clearCommandsCache()
    clearAgentDefinitionsCache()
    commandsByCwd.clear()
    agentsByCwd.clear()
    const [commands, agents] = await Promise.all([getCommandsForCwd(cwd), getAgentsForCwd(cwd)])
    const allCommands = runtime.mcp.commands.length > 0 ? [...commands, ...runtime.mcp.commands] : commands
    return {
      commands: allCommands
        .filter((c) => c.userInvocable !== false)
        .map((c) => {
          // mcp 判定已收敛进 mapCommandSource（原先这里写死一份特判，导致与 system_init 线不一致：
          // 那条线走 mapCommandSource 会把 MCP 命令映成 'builtin'）。别再在调用点复活它。
          const source = mapCommandSource(c)
          const scopeExtras = getSlashCommandScopeExtras(c, source)
          return {
            name: getCommandName(c),
            description: c.description ?? '',
            ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
            source,
            ...(scopeExtras.scope ? { scope: scopeExtras.scope } : {}),
          }
        })
        // 隐藏级：与 system_init 那条下发线（appServerNormalizer.normalizeSystemInit）共用同一判定。
        // 在**映射之后**过滤，入参就是 wire 形状的 name/source，与另一条线逐字同构。
        .filter((c) => !isDaemonHiddenSlashCommand(c.name, c.source)),
      agents: agents.map((a) => ({
        name: a.agentType,
        ...(a.whenToUse ? { description: a.whenToUse } : {}),
        ...(a.model !== undefined && a.model !== 'inherit' ? { model: a.model } : {}),
      })),
    }
  }

  // A2 mcp/status：从 daemon 级 runtime.mcp.clients（user-scope，prefetchAllMcpResources 已含 connected/failed/
  // needs-auth）构造状态。无 ALS 依赖（daemon 级共享）。connected server 带 per-server tools + 注解（对齐 legacy）。
  const mcpStatus = (): AppServerV1.McpServerStatus[] => {
    return runtime.mcp.clients.map((conn) => {
      const cfg = conn.config as
        | { type?: string; command?: string; args?: unknown[]; url?: string; scope?: string }
        | undefined
      const config: AppServerV1.McpServerConfig | undefined =
        cfg !== undefined
          ? {
              type: typeof cfg.type === 'string' ? cfg.type : 'stdio',
              ...(typeof cfg.command === 'string' ? { command: cfg.command } : {}),
              ...(Array.isArray(cfg.args) ? { args: cfg.args.map((a) => String(a)) } : {}),
              ...(typeof cfg.url === 'string' ? { url: cfg.url } : {}),
            }
          : undefined
      const err = (conn as { error?: unknown }).error
      // connected server 的工具列表（对齐 legacy buildMcpServerStatuses）：名 + read-only/破坏性/open-world 注解，
      // 供宿主 MCP 面板展开渲染工具风险标识。注解计算失败 fail-safe 跳过（不阻断状态）。
      const tools =
        conn.type === 'connected'
          ? filterToolsByServer(runtime.mcp.tools, conn.name).map((t) => {
              const annotations: { readOnly?: boolean; destructive?: boolean; openWorld?: boolean } = {}
              try {
                if (t.isReadOnly({} as never)) annotations.readOnly = true
                if (t.isDestructive?.({} as never)) annotations.destructive = true
                if (t.isOpenWorld?.({} as never)) annotations.openWorld = true
              } catch {
                /* 注解计算失败：跳过该工具注解 */
              }
              return {
                name: t.mcpInfo?.toolName ?? t.name,
                ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
              }
            })
          : undefined
      return {
        name: conn.name,
        status: conn.type,
        ...(config !== undefined ? { config } : {}),
        ...(tools !== undefined && tools.length > 0 ? { tools } : {}),
        ...(conn.type === 'failed' && typeof err === 'string' ? { error: err } : {}),
        ...(cfg !== undefined && typeof cfg.scope === 'string' ? { scope: cfg.scope } : {}),
      }
    })
  }

  // A2(a) mcp/reconnect：原地重 prefetch user-scope MCP 并替换 runtime.mcp（runTurn/reloadCommands/mcpStatus 读
  // runtime.mcp，对象属性故重赋值即对后续所有 thread 生效）。失败 fail-safe（loadDaemonMcpResources 内已裹 try/catch
  // 回空），不抛——重连失败回空状态优于阻断会话。返回刷新后的状态供宿主刷新面板。
  //
  // 必须串行：`runtime.mcp = await load()` 并发跑时，先完成的那一池 client 会被后完成的整体覆写而
  // 失去引用 —— 其 stdio 子进程 / SSE 连接泄漏到 daemon 退出为止。并发是常态而非边缘：宿主一次
  // MCP 配置变更会给每个在跑的会话各发一枪（bugs#1330），用户连点「重新连接」也一样。
  // 尾部合并（而非 in-flight 去重）的理由见 serializeTrailing 注释：去重会让「连着保存两个 server」
  // 的第二发搭上第一发已经读过文件的那次重载，第二个 server 静默不生效。
  //
  // 旧池必须回收：prefetchAllMcpResources 的 connected client 各自持有 stdio 子进程 / SSE 连接，
  // 只有 cleanup() 能收（它同时反注册 gracefulShutdown 的 cleanupRegistry）。直接丢引用 = 每次
  // 重载泄漏一整池，daemon 退出前不回收；而配置写盘 / 显式刷新现在是常规操作（bugs#1330）。
  // 又不能就地 cleanup：runTurn 启动时捕获了 `runtime.mcp.clients` 并透传给 ask，就地收会打断
  // 在途工具调用 —— 故经 createIdleDisposer 推迟到没有在途 turn 时再收。
  // ⚠️ 只收「新池不再引用」的连接：connectToServer 是 memoize 的（key = name + 配置 JSON），
  // 配置没变的 server 会把**同一个连接对象**交给新旧两个池 —— 整池 cleanup 等于一次刷新就断掉
  // 所有未变的 MCP server（codex R2 P1）。判定放在回收时刻（对 runtime.mcp 现比），这样连着重载
  // 多次也只收真正的孤儿。孤儿还要清 memoize 条目，否则用户把配置改回原样时会拿到一条已关闭的连接。
  // 已回收过的连接（跨多份退休池去重）：在途 turn 期间连着重载多次时，同一个未变连接会被好几份
  // 旧池同时持有（memoize 共享），逐池回收会对同一 PID 反复发信号、反复关 client（codex R6 P2）。
  // WeakSet：连接对象没人引用后自动出表，不驻留。
  const disposedMcpConnections = new WeakSet<object>()
  const mcpPoolDisposer = createIdleDisposer<DaemonRuntime['mcp']>(pool => {
    const liveConnections = new Set(runtime.mcp.clients)
    const liveNames = new Set(runtime.mcp.clients.map(conn => conn.name))
    for (const conn of pool.clients) {
      if (liveConnections.has(conn) || disposedMcpConnections.has(conn)) continue
      disposedMcpConnections.add(conn)
      // 同名仍在新池里 = 配置被改过（cache key 变了），按 name 键控的 fetch 缓存归新连接，别清
      dropServerConnectionCache(conn.name, conn.config, { keepFetchCaches: liveNames.has(conn.name) })
      if (conn.type === 'connected') void conn.cleanup().catch(() => {})
    }
  })
  const reloadMcpRuntime = serializeTrailing(async () => {
    const previous = runtime.mcp
    // 未连上的 server（failed / needs-auth / pending）必须先清 memoize，否则 prefetch 会把上次那条
    // 失败结果**原样交回**——面板上「重新连接」按钮（只在这些行出现）永远不动，配置没变的重载也
    // 救不回一个临时挂掉的 server。legacy 侧 reconnectMcpServerImpl 正是 clearServerCache +
    // connectToServer 才真重连，daemon 路径此前缺这一步（bugs#1330 同族散点）。
    // connected 的**不**清：清了等于每次重载把健康连接全部推倒重连（legacy 增量对账也刻意不动
    // 未变的 server），还会打断在途 turn 持有的那条。
    // 凭证同样要重读：另一进程（宿主 / 别的窗口）刚完成 OAuth 时，内存里那份是旧的。
    clearKeychainCache()
    // needs-auth 节流（mcp-needs-auth-cache.json，15min TTL）必须一并清：它在
    // getMcpToolsCommandsAndResources 里**先于** connectToServer 短路，光清 memoize 不够 ——
    // 用户在别处完成 OAuth 后点「重新连接」仍要干等 15 分钟。legacy reconnectMcpServerImpl 是
    // 直接调 connectToServer 绕过这道闸的，daemon 走 prefetch 就必须显式清（codex R4 P1）。
    // 另一道闸 hasMcpDiscoveryButNoToken 不用管：拿到 token 后它自然放行。
    clearMcpAuthCache()
    for (const conn of previous.clients) {
      if (conn.type === 'connected') {
        // 已连上的：连接条目留着（复用它，不推倒健康连接），但 tools/resources/commands 三个缓存
        // 只按 **name** 键控 —— 改同名 server 的 command / url / headers 后，新连接的 prefetch 会
        // 命中旧条目，把绑在旧 client 上的工具交给新运行态（面板显旧工具、调用又按旧配置去连），
        // 而旧连接随后就被回收关掉（codex R3 P1）。重载本就该重读工具清单，故一律清。
        dropServerFetchCaches(conn.name)
        continue
      }
      dropServerConnectionCache(conn.name, conn.config)
    }
    runtime.mcp = await loadDaemonMcpResources()
    if (previous !== runtime.mcp) mcpPoolDisposer.retire(previous)
  })
  const reconnectMcp = async (): Promise<AppServerV1.McpServerStatus[]> => {
    await reloadMcpRuntime()
    return mcpStatus()
  }

  // 在途 turn 记账（见 mcpPoolDisposer）：turn 在启动那一刻捕获 runtime.mcp.clients 并透传给 ask，
  // 故「本 turn 收口」才是它对旧池失去引用的时刻。finally 覆盖正常结束 / 抛错 / 消费方提前 break
  //（generator .return() 也走 finally），任一路径漏减都会让旧池永不回收（退化成改前的泄漏）。
  const runTurn: TurnRunner = async function* (params) {
    const session = getSession(params.threadId)
    const dpState = getDirectProviderThreadState(params.threadId)
    const useWorkingCopy = isDirectProviderMode()
    if (useWorkingCopy) {
      session.activeWorking = {
        messages: structuredClone(session.mutableMessages),
        readFileState: cloneFileStateCache(session.readFileState),
      }
      await restoreSdkAttachmentMedia(session.activeWorking.messages, params.abortController.signal, dpState?.modelConfig?.inputCapabilities)
    }
    const priorAssistantUuids = new Set(
      (session.activeWorking?.messages ?? session.mutableMessages)
        .filter((item) => item.type === 'assistant')
        .map((item) => item.uuid),
    )
    if (dpState) {
      dpState.unresolvedSubmitError = undefined
      dpState.turnFatalError = undefined
      dpState.activeSkillCatalog = undefined
      dpState.compactionCircuitBreakerNotifiedThisTurn = false
    }
    mcpPoolDisposer.beginUse()
    try {
      for await (const message of runTurnForThread(params)) {
        // Non-direct mode preserves legacy immediate save & conversation fork checkpointing.
        if (message.type === 'result' && (message.parent_tool_use_id === undefined || message.parent_tool_use_id === null)) {
          if (!useWorkingCopy) {
            saveRecovery(params.threadId, session)
          }
          if (
            message.subtype === 'success' &&
            !message.is_error &&
            !isDirectProviderMode() &&
            !getDirectProviderThreadState(params.threadId)?.disablePersistence
          ) {
            const runningTasks = Object.values(session.store.getState().tasks ?? {}).some(
              (task) =>
                task.status === 'running' &&
                (task.type === 'local_agent' || task.type === 'local_workflow'),
            )
            if (!runningTasks) {
              const leaf = [...session.mutableMessages]
                .reverse()
                .find((item) => item.type === 'assistant')
              if (
                leaf?.type === 'assistant' &&
                !priorAssistantUuids.has(leaf.uuid) &&
                typeof leaf.message.id === 'string' &&
                Array.isArray(leaf.message.content) &&
                leaf.message.content.some(
                  (block) =>
                    block.type === 'text' &&
                    typeof block.text === 'string' &&
                    Boolean(block.text.trim()),
                )
              ) {
                try {
                  await flushSessionStorage()
                  ;(message as Record<string, unknown>).forkCheckpoint =
                    await captureConversationCheckpoint({
                      path: getTranscriptPath(),
                      engineSessionId: getSessionId(),
                      turnId: String(params.messageId ?? message.uuid ?? randomUUID()),
                      leafMessageUuid: leaf.uuid,
                      anchorMessageId: leaf.message.id,
                    })
                } catch {
                  // Best-effort checkpoint capture: never fail a completed turn if snapshot capture errors
                }
              }
            }
          }
        }
        yield message
      }
    } finally {
      mcpPoolDisposer.endUse()
    }
  }

  // 会话净差异：dispatch 在 thread/start 打开服务后挂到 session（ask 注入 QueryEngine）。
  const setSessionChanges = (threadId: string, service: SessionChangesService | undefined): void => {
    getSession(threadId).sessionChanges = service
  }

  const getThreadTokenUsageEvent = (threadId: string): Record<string, unknown> | undefined => {
    const session = sessions.get(threadId)
    if (!session || session.mutableMessages.length === 0) return undefined
    try {
      const threadModel = getMainLoopModelOverride()
      let usageModel: string
      if (typeof threadModel === 'string' && threadModel.trim()) {
        usageModel = parseUserSpecifiedModel(threadModel)
      } else {
        try {
          usageModel = getMainLoopModel()
        } catch {
          usageModel = process.env.LOOM_API_MODEL || 'unknown'
        }
      }
      return buildDaemonTokenUsageFrame(session.mutableMessages, usageModel, threadId)
    } catch {
      return undefined
    }
  }

  const getThreadMessagesForTest = (threadId: string): Message[] => {
    const session = sessions.get(threadId)
    return session ? [...session.mutableMessages] : []
  }

  return {
    setIntegrationDelegationPolicy: (threadId, policy) => {
      if (sessions.has(threadId)) throw new Error('Integration delegation policy must be bound before thread initialization')
      integrationDelegationPolicies.set(threadId, policy)
    },
    runTurn,
    respondPermission,
    disposeThread,
    setThreadPermissionMode,
    seedInitialMessages,
    resumeEngineSession,
    setRecoveryFile,
    openSessionJournal,
    beginTurnPersistence,
    recordAssistantMessage,
    finalizeTurnPersistence,
    getThreadTokenUsageEvent,
    getThreadMessagesForTest,
    setAppendSystemPromptFile,
    setIdentitySystemPromptFile,
    setMaxTurns,
    setSessionChanges,
    reloadCommands,
    mcpStatus,
    reconnectMcp,
    get sessionCount() { return sessions.size },
  }
}
