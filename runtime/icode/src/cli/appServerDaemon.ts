import { AppServerV1 } from '@loom/host-protocol'
import { randomUUID } from '../utils/crypto.js'
import { errorMessage } from '../utils/errors.js'
import { createThreadState, disposeThreadState } from '../bootstrap/state.js'
import { runInThread, setThreadSessionId, clearThreadSessionId } from '../bootstrap/threadContext.js'
import { AppServerNormalizer } from './appServerNormalizer.js'
import { formatInterruptedRequests, retainInterruptedRequest, TurnToolEvidence, type InterruptedRequest } from './interruptedTurnEvidence.js'
import { validateModeFromEnv, validateServerEvent } from './appServerEventValidation.js'
import { logResultErrorDiagnostic, logTurnFailureDiagnostic } from './appServerResultDiagnostic.js'
import { drainSdkEventsForThread } from '../utils/sdkEventQueue.js'
import { clearSessionDate } from '../sessionLogger.js'
import { getInMemoryErrors } from '../utils/log.js'
import { ABORT_REASON_STOP } from '../utils/abortReason.js'
import { IdentitySystemPromptFileError } from '../utils/identitySystemPrompt.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import {
  isSessionChangesActive,
  getStoreOfService,
  openSessionChanges,
  readDetailForService,
} from '../services/sessionChanges/service.js'
import { deleteSessionChangesDomain } from '../services/sessionChanges/store.js'
import type { SessionChangesService } from '../services/sessionChanges/types.js'
import { getInitialSettings } from '../utils/settings/settings.js'
import { resolveIntegrationDelegationPolicy } from '../services/integrations/delegationPolicy.js'
import { flushSessionStorage } from '../utils/sessionStorage.js'
import {
  forkConversationSnapshot,
  ConversationSnapshotError,
} from '../services/conversationFork/snapshot.js'
import { ConversationResourceError } from '../services/conversationFork/resources.js'
import {
  consumeDirectProviderToolExecution,
  deleteDirectProviderThreadState,
  DirectProviderModelConfigSchema,
  getDirectProviderThreadState,
  isDirectProviderMode,
  resolveDirectProviderArtifactVerification,
  setDirectProviderThreadState,
  type DirectProviderModelConfig,
  type DirectProviderPersistenceMode,
} from './directProviderState.js'
import { validateDirectProviderRpc } from './directProviderRpc.js'
import { resolveSdkAttachment, withSdkAttachmentAccess } from './sdkAttachmentAccess.js'
import { SDK_ATTACHMENT_CAPABILITY, type AttachmentReadReply } from '../../../../src/attachmentProtocol.js'
import type { AttachmentDescriptor } from '../../../../src/types.js'
import { respondToSdkWebTool } from './sdkWebTools.js'
import {
  deletePersistedSessionUnderLock,
  SessionBusyError,
  SessionNotFoundError,
  SessionPersistenceError,
  type OpenJournalOptions,
} from './sessionJournal.js'
import { SessionRecoveryError } from './threadRecovery.js'
import {
  APP_SERVER_METHODS as SDK_APP_SERVER_METHODS,
  SDK_SERVER_CAPABILITY_JOURNAL,
  SDK_SERVER_CAPABILITY_OBSERVABILITY,
  SDK_SERVER_CAPABILITY_SKILLS,
  SDK_SERVER_CAPABILITY_THINKING,
  SDK_SERVER_CAPABILITY_SUBMISSION_VALIDATION,
  SDK_SERVER_CAPABILITY_WEB_TOOLS,
  WebToolRespondParamsSchema,
} from '../../../../src/protocol/v1.js'

/**
 * Phase 6 / Phase 2c：app-server daemon 控制面（北极星多会话）。
 *
 * 设计：docs/specs/2026-06-19-phase6-appserver-collapse-design.md §6 +
 * docs/specs/2026-06-19-phase6-phase2-kernel-daemon-spec.md §3。
 *
 * 职责：读 NDJSON 请求（@loom/host-protocol AppServerV1 协议）→ 按 method 分派 → 管理
 * Map<threadId, ThreadRuntime> → turn/send 在 runInThread 内驱动一轮 turn（经注入的 TurnRunner，
 * 复用内核 ask() AsyncGenerator）→ 事件标 threadId 写出。turn/interrupt 按 threadId abort（不杀 daemon）。
 *
 * 依赖注入（DaemonIO + TurnRunner）使控制面可独立单测；runAppServerDaemon() 在生产把它接到
 * stdin/stdout NDJSON + 真实 ask() 装配（后者是深度集成，见文件尾 wireProductionTurnRunner 说明）。
 *
 * 全程 flag-gated（cli.tsx 的 LOOM_APP_SERVER）：默认 off → legacy --print 单会话路径字节不变。
 * Phase 2a/2b 的 per-thread STATE（state.multiSession.test 已验证）是本控制面的地基。
 */

/** daemon ↔ 宿主的 NDJSON 传输（生产=stdin/stdout，测试=内存桩）。 */
export interface DaemonIO {
  /** 入站请求流（每个元素是一条已解析的 JSON-RPC 风格请求对象）。 */
  read(): AsyncIterable<DaemonRequest>
  /** 出站：写一条响应 / 事件（生产 JSON.stringify + '\n' 到 stdout，串行化无交错）。 */
  write(message: DaemonOutbound): void
}

export interface DaemonRequest {
  id?: string | number
  method?: string
  params?: Record<string, unknown>
}

export type DaemonOutbound =
  | { id: string | number; result: unknown }
  | { id: string | number; error: { code: string; message: string } }
  // 对齐 @loom/host-protocol AppServerV1.ServerNotification（{threadId, event}）：threadId 路由 + typed 事件。
  | { method: 'event'; params: { threadId: string; event: TurnEvent } }

/** 一轮 turn 的事件（assistant/tool/result…）。生产由 ask() 产出，测试可注入。 */
export interface TurnEvent {
  type: string
  [key: string]: unknown
}

/**
 * 驱动一轮 turn：在已 createThreadState + runInThread 的上下文内被调用，yield 事件流。
 * 生产实现包内核 ask()（复用 query engine，零重写）；abortController 为本 thread 本轮的中断句柄
 * （turn/interrupt 触发 .abort()，cascade 到该 thread 的工具/子进程）。
 *
 * A4：TurnRunner 始终 yield 原始 SDKMessage（归一化 B）；daemon dispatch 收到后按 typedEvents 标志
 * 决定是否经 AppServerNormalizer 归一化再 emit（归一化在 daemon dispatch 层，使 fake runner 测试可覆盖）。
 */
export type TurnRunner = (input: {
  threadId: string
  text: string
  messageId?: string
  images?: { mediaType: string; data: string }[]
  attachments?: AttachmentDescriptor[]
  skill?: string
  skillArgs?: string
  abortController: AbortController
  interruptedTurnContext?: string
}) => AsyncIterable<TurnEvent>

interface ActiveTurnState {
  runId: string
  sealing: boolean
  cancelAccepted: boolean
  interruptedByShutdown: boolean
  donePromise: Promise<void>
}

interface ThreadRuntime {
  threadId: string
  integrationDelegationPolicy: AppServerV1.IntegrationDelegationPolicy
  cwd: string
  busy: boolean
  /** 同一 thread 内每轮 turn 递增；side-channel 事件必须匹配当前 generation 才能实时发给宿主。 */
  turnGeneration: number
  /** 本 thread 当前 turn 的中断句柄；每轮 turn/send 重建（design §6 / R4：threadId 作用域）。 */
  abortController: AbortController
  /** Active turn gate for runId-matched cancellation and sealing isolation. */
  activeTurn?: ActiveTurnState
  disablePersistence: boolean
  logId?: string
  journalPersistenceFailed?: boolean
  interruptedRequests?: InterruptedRequest[]
  /**
   * 本 thread 当前在飞 turn 的 drain promise（每轮 turn/send 重建）。thread/stop 必须 abort 后 await 它再
   * disposeThreadState——否则 turn 收尾期内核 accessor 找不到已删的 thread State 会回落 GLOBAL_STATE 污染全局
   * （per-thread 隔离命门，#threadstop-disposes-state-before-inflight）。
   */
  turnDone?: Promise<void>
  /**
   * A4：per-thread 归一化器（lazy：typedEvents=true 时首轮 turn 构造，之后复用）。
   * tickMs=0 关闭心跳（daemon 内测试直接用 fake runner，不需要 timer）。
   * subactivity tick 通过 io.write 流出，标 threadId，与普通 turn 事件同管道。
   */
  normalizer?: AppServerNormalizer
  /**
   * 会话净差异（spec 2026-09-07-composer-diff-summary §6.2/§6.3）：thread/start 用宿主
   * sessionId + cwd 打开；订阅回调把快照经 io.write 直接 emit（session_changes，常驻推送，
   * 不依赖 turn 队列 / 不等下一条模型 token flush）。available=false（写锁占用等）时为
   * undefined——聊天照常，统计覆盖降级，宿主经 read 拿到不可用原因。
   */
  sessionChanges?: { service: SessionChangesService; unsubscribe: () => void }
  /** thread.start.sessionId（宿主持久化身份；sessionKey 的组成部分，M1 语义）。 */
  hostSessionId?: string
}

const M = AppServerV1.APP_SERVER_METHODS

// thread.start.initialMessages 的运行时校验 schema（协议 SSOT InitialMessageSchema 的数组形态，
// 模块级 hoist 避免每请求重建 ZodArray）。
const INITIAL_MESSAGES_SCHEMA = AppServerV1.InitialMessageSchema.array()

/**
 * daemon 控制面主循环。纯函数式依赖注入，可独立单测。
 * 返回 Promise，在入站流结束（end_session / stdin EOF）时 resolve。
 */
export async function runAppServerDispatch(
  io: DaemonIO,
  runTurn: TurnRunner,
  options: {
    serverName?: string
    serverVersion?: string
    // permission/respond 路由（5.5 交互式 can_use_tool）：解析对应 thread 的 pending 审批。
    // updatedInput = 用户在弹窗里编辑过的工具入参（缺省用原始）；updatedPermissions = always_allow 持久化规则。
    onPermissionRespond?: (
      threadId: string,
      requestId: string,
      decision: string,
      updatedInput?: Record<string, unknown>,
      updatedPermissions?: Record<string, unknown>[],
    ) => boolean | void
    // thread/stop 路由：通知 TurnRunner 释放该 thread 的 per-thread session。
    onThreadStop?: (threadId: string) => void | Promise<void>
    // thread.start.permissionMode / thread/setPermissionMode 路由：热切该 thread 权限模式（D4）。
    onSetPermissionMode?: (threadId: string, mode: string) => unknown
    // thread.start.initialMessages 路由：把宿主历史灌进该 thread 的 mutableMessages（D3-A，D6 历史会话走 daemon）。
    // async：seed 内可能对超大历史图做兜底 resize（sharp），thread/start 回包须等 seed 完成保序。
    onSeedHistory?: (threadId: string, messages: { role: string; text: string; images?: { mediaType: string; data: string }[] }[]) => void | Promise<void>
    onResumeEngineSession?: (
      threadId: string,
      engineSessionId: string,
      forkResourceAliases?: AppServerV1.ConversationResourceAlias[],
    ) => Promise<void>
    onSetRecoveryFile?: (
      threadId: string,
      file: string,
      options?: { skipRestore?: boolean; createIfMissing?: boolean },
    ) => boolean | { restored: boolean; restoredMessageCount: number }
    onOpenSessionJournal?: (
      threadId: string,
      options: OpenJournalOptions,
    ) => Promise<{ logId: string; restored: boolean; restoredMessageCount: number; journalFile: string; artifactsDir: string }>
    onBeginTurnPersistence?: (threadId: string, runId: string, text: string, attachments?: AttachmentDescriptor[]) => { logId: string } | undefined
    onRecordAssistantMessage?: (threadId: string, runId: string, messageId: string, text: string) => { ok: boolean; error?: string }
    onFinalizeTurnPersistence?: (
      threadId: string,
      input: {
        runId: string
        status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
        errorCode?: string
        errorMessage?: string
        compacted: boolean
      },
    ) => Promise<{ persistenceFailed?: boolean; persistenceError?: string }>
    onGetInitialTokenUsage?: (threadId: string) => Record<string, unknown> | undefined
    // thread.start.appendSystemPromptFile 路由：读盘并缓存该 thread 的普通附加 prompt。
    onSetAppendSystemPrompt?: (threadId: string, file: string) => void
    // thread.start.identitySystemPromptFile 路由：必选身份提示词读盘失败须抛错并回滚 thread。
    onSetIdentitySystemPrompt?: (threadId: string, file: string) => void
    // thread.start.maxTurns 路由：缓存该 thread runaway 上限（对齐 legacy --max-turns，每轮 ask() 注入）。
    onSetMaxTurns?: (threadId: string, maxTurns: number) => void
    // Applied before any callback may create this thread's integration runtime.
    onSetIntegrationDelegationPolicy?: (threadId: string, policy: AppServerV1.IntegrationDelegationPolicy) => void
    // A2 thread/reloadCommands 路由：解析本 thread cwd 的 slash 命令 + agents（在 runInThread 上下文内调）。
    onReloadCommands?: (threadId: string) => Promise<AppServerV1.ThreadReloadCommandsResult>
    // A2 mcp/status 路由：返回 daemon 级 MCP server 状态（user-scope，无 thread 依赖）。
    onMcpStatus?: () => AppServerV1.McpServerStatus[]
    // A2(a) mcp/reconnect 路由：daemon 级重 prefetch user-scope MCP，返回刷新后状态（无 thread 依赖）。
    onMcpReconnect?: () => Promise<AppServerV1.McpServerStatus[]>
    /**
     * A4：typed-events 归一化器的 subactivity tick 间隔（毫秒）。0 = 不起 timer（测试 / 无心跳）。
     * 生产由 runAppServerDaemon 从 env 读取并注入；单测不传（默认 0 = 关心跳，避免 timer 泄漏）。
     */
    normalizerTickMs?: number
    /**
     * 会话净差异（spec 2026-09-07-composer-diff-summary §6.2）：thread/start 时用宿主
     * sessionId + cwd 打开服务的工厂。生产由 runAppServerDaemon 注入（真实 configDir）；
     * 测试不传时新域 RPC 回 unsupported（不破坏旧协议路径）。
     */
    openSessionChanges?: (input: { sessionId: string; cwd: string }) =>
      | { available: true; service: SessionChangesService }
      | { available: false; reason: string }
    /** 打开成功后把服务挂到 turn runner 的 per-thread session（ask 注入 QueryEngine）。 */
    onSessionChangesBound?: (threadId: string, service: SessionChangesService) => void
  } = {},
): Promise<void> {
  const normalizerTickMs = options.normalizerTickMs ?? 0
  const runtimes = new Map<string, ThreadRuntime>()
  // 进行中 turn 的 promise，daemon 退出前 await，避免悬挂（每 thread 至多一轮，busy 标志保证）。
  const inflight = new Set<Promise<void>>()

  const fail = (id: string | number | undefined, code: string, message: string): void => {
    if (id !== undefined) io.write({ id, error: { code, message } })
  }

  // initialize 保存的宿主 capabilities（spec §7 能力协商）：仅双方声明 session-changes-v1
  // 时启用新域；未协商时新 RPC 回 unsupported，旧协议路径不受影响。
  let hostSessionChangesCapable = false
  let directInitialized = false

  // thread 拆除序列（threadStart seeding 回滚 / thread/stop / EOF 清理共用）：先等 onThreadStop 排干并释放锁，
  // 再释放归一化器 timer、删 runtime 槽、释放内核 State 槽与 direct-provider 状态、清 sessionId 映射。
  const teardownThread = async (
    threadId: string,
    rt?: ThreadRuntime,
    beforeDisposeState?: () => Promise<void> | void,
  ): Promise<void> => {
    rt?.normalizer?.dispose()
    // 会话净差异：先停止接收（退订 → 迟到回调核对存活代数后才发布），再释放句柄。
    // 正常 stop 保留已提交基线（delete 才删除存储）。
    if (rt?.sessionChanges !== undefined) {
      rt.sessionChanges.unsubscribe()
      await rt.sessionChanges.service.dispose()
    }
    runtimes.delete(threadId)
    try {
      await beforeDisposeState?.()
    } finally {
      disposeThreadState(threadId)
      deleteDirectProviderThreadState(threadId)
      const sessionId = clearThreadSessionId(threadId)
      // 首日分区缓存按 sessionId 键，必须随 thread 一起翻页（codex 第 5 轮 P2）：daemon 长驻且
      // 宿主重开历史会话会复用同一 sessionId，不清就会让第二天的新 run 继续写进首日的旧分区 ——
      // 而宿主已按新日期建索引、只保护新分区，内核那半日志会被 retention/quota 回收掉。
      if (sessionId !== undefined) clearSessionDate(sessionId)
    }
  }

  for await (const incoming of io.read()) {
    let req = incoming
    const id = req.id
    // 请求级隔离（2026-07-03 spec A）：任一 handler 抛错只 fail 本请求 + stderr 诊断，不让
    // dispatch 循环 reject 带走共享本 daemon 的所有 tab。io.read() 迭代器自身的错误不经此层，
    // 由 cli.tsx 入口的 fail-fast catch 接住。turn/send 内层 catch（更精细的 turn 错误事件）保留，此为兜底。
    try {
      if (isDirectProviderMode()) {
        const checked = validateDirectProviderRpc(req, directInitialized, [...runtimes.keys()])
        if (!checked.ok) { fail(id, checked.code, checked.message); continue }
        req = checked.request
      }
      switch (req.method) {
        case M.initialize: {
          // Phase 6 终态：daemon 恒 emit typed v1 ServerEvent（迁移期 typed-events 协商已删，E1）。
          // 宿主声明的 capabilities 不再影响 turn 事件格式；仍读但不据此分流（forward-compat：未知 cap 忽略）。
          // 例外：session-changes-v1 是双端能力（spec §7），只有宿主也声明时才启用新域 RPC。
          const hostCapabilities = Array.isArray(req.params?.capabilities)
            ? (req.params.capabilities as unknown[]).filter((c): c is string => typeof c === 'string')
            : []
          hostSessionChangesCapable = !isDirectProviderMode() && hostCapabilities.includes('session-changes-v1')
          const result: AppServerV1.InitializeResult = {
            protocolVersion: AppServerV1.APP_SERVER_PROTOCOL_VERSION,
            serverInfo: {
              name: options.serverName ?? 'loom-app-server',
              version: options.serverVersion ?? '0.0.0',
            },
            capabilities: isDirectProviderMode()
              ? [
                  'thread-api',
                  SDK_SERVER_CAPABILITY_JOURNAL,
                  SDK_SERVER_CAPABILITY_SKILLS,
                  SDK_SERVER_CAPABILITY_OBSERVABILITY,
                  SDK_SERVER_CAPABILITY_THINKING,
                  SDK_SERVER_CAPABILITY_SUBMISSION_VALIDATION,
                  SDK_ATTACHMENT_CAPABILITY,
                  SDK_SERVER_CAPABILITY_WEB_TOOLS,
                ]
              : [...AppServerV1.KNOWN_SERVER_CAPABILITIES],
          }
          if (isDirectProviderMode()) directInitialized = true
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.authUpdate: {
          const parsed = AppServerV1.AuthUpdateParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            const issue = parsed.error.issues[0]
            fail(
              id,
              'invalid_params',
              `auth/update 校验失败${issue ? `（[${issue.path.join('.')}] ${issue.message}）` : ''}`,
            )
            break
          }
          const updatedKeys: string[] = []
          let envChanged = false
          if (parsed.data.clear) {
            const clearKeys = [
              'LOOM_API_CUSTOM_HEADERS',
              'LOOM_API_AUTH_TOKEN',
              'LOOM_API_API_KEY',
              'LOOM_OAUTH_TOKEN',
              'LOOM_INTERNAL_AUTH_BINDING',
              'LOOM_INTERNAL_AUTH_SCOPE',
            ] as const
            for (const key of clearKeys) {
              process.env[key] = ''
              updatedKeys.push(key)
            }
          }
          if (parsed.data.env) {
            for (const [key, val] of Object.entries(parsed.data.env)) {
              if (process.env[key] !== val) envChanged = true
              process.env[key] = val
              if (!updatedKeys.includes(key)) {
                updatedKeys.push(key)
              }
            }
          }
          const result: AppServerV1.AuthUpdateResult = {
            ok: true,
            updatedKeys,
          }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.threadStart: {
          const delegation = AppServerV1.ThreadStartParamsSchema.shape.integrationSubsessionDelegation.safeParse(req.params?.integrationSubsessionDelegation)
          if (!delegation.success) {
            fail(id, 'invalid_params', 'thread/start.integrationSubsessionDelegation must be a boolean')
            break
          }
          const recovery = AppServerV1.ThreadStartParamsSchema.shape.recoveryFile.safeParse(req.params?.recoveryFile)
          if (!recovery.success) {
            fail(id, 'invalid_params', 'thread/start.recoveryFile must be a non-empty string')
            break
          }
          if (recovery.data && !options.onSetRecoveryFile) {
            fail(id, isDirectProviderMode() ? 'session_recovery_failed' : 'unsupported', 'Native thread recovery is unavailable')
            break
          }
          const resumeEngineSessionIdResult =
            AppServerV1.ThreadStartParamsSchema.shape.resumeEngineSessionId.safeParse(
              req.params?.resumeEngineSessionId,
            )
          if (!resumeEngineSessionIdResult.success) {
            fail(id, 'invalid_params', 'thread/start.resumeEngineSessionId must be a string')
            break
          }
          const resumeEngineSessionId = resumeEngineSessionIdResult.data
          const forkResourceAliasesResult =
            AppServerV1.ThreadStartParamsSchema.shape.forkResourceAliases.safeParse(
              req.params?.forkResourceAliases,
            )
          if (!forkResourceAliasesResult.success) {
            fail(id, 'invalid_params', 'thread/start.forkResourceAliases is invalid')
            break
          }
          const forkResourceAliases = forkResourceAliasesResult.data
          if (resumeEngineSessionId && !options.onResumeEngineSession) {
            fail(id, 'resume_engine_session_error', 'Native engine session resume is unavailable')
            break
          }
          const cwd = typeof req.params?.cwd === 'string' ? req.params.cwd : process.cwd()
          const model = typeof req.params?.model === 'string' ? req.params.model : undefined
          const permissionMode = typeof req.params?.permissionMode === 'string' ? req.params.permissionMode : undefined
          const appendSystemPromptFile = typeof req.params?.appendSystemPromptFile === 'string' ? req.params.appendSystemPromptFile : undefined
          let rawModelConfig: DirectProviderModelConfig | undefined
          if (isDirectProviderMode()) {
            const parsedModel = DirectProviderModelConfigSchema.safeParse(req.params?.modelConfig)
            if (!parsedModel.success) {
              const issue = parsedModel.error.issues[0]
              fail(id, 'invalid_params', `thread/start.modelConfig.${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'Invalid model config'}`)
              break
            }
            rawModelConfig = parsedModel.data
          }
          const instructions = typeof req.params?.instructions === 'string' ? req.params.instructions : undefined
          const domainKnowledgeDir = typeof req.params?.domainKnowledgeDir === 'string' ? req.params.domainKnowledgeDir : undefined
          const domainKnowledgeMode =
            req.params?.domainKnowledgeMode === 'strict'
              ? 'strict'
              : req.params?.domainKnowledgeMode === 'hybrid'
                ? 'hybrid'
                : undefined
          const skillsDirs = Array.isArray(req.params?.skillsDirs)
            ? req.params.skillsDirs.filter((d): d is string => typeof d === 'string')
            : undefined
          const effectiveWorkspaceRoot =
            typeof req.params?.workspaceRoot === 'string' && req.params.workspaceRoot
              ? req.params.workspaceRoot
              : cwd
          const outputDir = typeof req.params?.outputDir === 'string' ? req.params.outputDir : undefined
          const verifySubmittedFiles = req.params?.verifySubmittedFiles === true
          const validateSubmittedResult = req.params?.validateSubmittedResult === true
          const disablePersistence = typeof req.params?.disablePersistence === 'boolean' ? req.params.disablePersistence : isDirectProviderMode()
          const persistenceMode = (typeof req.params?.persistenceMode === 'string'
            ? req.params.persistenceMode
            : disablePersistence
              ? 'disabled'
              : 'create_or_resume') as DirectProviderPersistenceMode
          const journalFile = typeof req.params?.journalFile === 'string' ? req.params.journalFile : undefined
          const lockFile = typeof req.params?.lockFile === 'string' ? req.params.lockFile : undefined
          const artifactsDir = typeof req.params?.artifactsDir === 'string' ? req.params.artifactsDir : undefined
          const projectKey = typeof req.params?.projectKey === 'string' ? req.params.projectKey : undefined
          const accountKey = typeof req.params?.accountKey === 'string' ? req.params.accountKey : undefined
          const allowedTools = Array.isArray(req.params?.allowedTools)
            ? req.params.allowedTools.filter((t): t is string => typeof t === 'string')
            : undefined
          const hasIdentitySystemPromptFile = Object.prototype.hasOwnProperty.call(
            req.params ?? {},
            'identitySystemPromptFile',
          )
          const rawIdentitySystemPromptFile = req.params?.identitySystemPromptFile
          if (
            hasIdentitySystemPromptFile &&
            (typeof rawIdentitySystemPromptFile !== 'string' || rawIdentitySystemPromptFile.length === 0)
          ) {
            fail(
              id,
              'invalid_params',
              'thread/start.identitySystemPromptFile 校验失败；期望非空字符串路径',
            )
            break
          }
          const identitySystemPromptFile = hasIdentitySystemPromptFile
            ? (rawIdentitySystemPromptFile as string)
            : undefined
          // 跨进程协议边界：initialMessages 逐项过协议 SSOT schema（loom-host-protocol
          // InitialMessageSchema）。此前裸 cast 会让缺 text 的 item 一路走到 buildPrompt 的
          // text.trim()（TypeError 杀 dispatch 循环）或造出 content undefined 的消息首轮才炸；
          // fail-closed：建 thread 前整体拒绝（2026-07-03 spec B）。
          let initialMessages: AppServerV1.InitialMessage[] | undefined
          if (req.params?.initialMessages !== undefined) {
            const parsed = INITIAL_MESSAGES_SCHEMA.safeParse(req.params.initialMessages)
            if (!parsed.success) {
              const issue = parsed.error.issues[0]
              fail(
                id,
                'invalid_params',
                `thread/start.initialMessages 校验失败${issue ? `（[${issue.path.join('.')}] ${issue.message}）` : ''}；` +
                  `期望 [{ role: string, text: string, images?: [{ mediaType, data }] }]`,
              )
              break
            }
            initialMessages = parsed.data
          }
          // runaway 上限（对齐 legacy --max-turns）：宿主已 sanitize 为非负整数；turn-runner setMaxTurns 再 fail-safe（仅 >0 生效）。
          const maxTurns = typeof req.params?.maxTurns === 'number' ? req.params.maxTurns : undefined
          // M1: 宿主会话 id（thread.start.sessionId）。用于内核 jsonl 归属和 LBS extra body session_id；
          // 与 State.sessionId 解耦。
          const sessionId = typeof req.params?.sessionId === 'string' ? req.params.sessionId : undefined
          const requestedThreadId = typeof req.params?.threadId === 'string' ? req.params.threadId : undefined
          if (isDirectProviderMode() && !disablePersistence && sessionId && requestedThreadId !== undefined && requestedThreadId !== sessionId) {
            fail(id, 'invalid_params', 'Persisted direct-provider threadId must match sessionId')
            break
          }
          const threadId = requestedThreadId ?? (isDirectProviderMode() && !disablePersistence && sessionId ? sessionId : randomUUID())
          if (runtimes.has(threadId)) {
            fail(id, 'thread_exists', `thread already exists: ${threadId}`)
            break
          }
          // createThreadState：真全局字段从 GLOBAL_STATE 继承、session 字段 fresh（Phase 2b）。
          createThreadState(threadId, {
            cwd,
            ...(model !== undefined ? { mainLoopModelOverride: model as never } : {}),
          })
          if (sessionId !== undefined) {
            setThreadSessionId(threadId, sessionId)
            // 首日分区缓存的**权威失效点是 run 起始**，不只是 teardown：内核侧 sessionLogger 的
            // 写入方几乎全是显式路由（emitKernelTrace 的 trace_request/network_detail、tunnelLog），
            // 而拆除时的清理挡不住「迟到回调在清理之后又把旧 id 塞回缓存」。在 run 起始清一次，
            // 让复活的陈旧条目最迟在下一次 run 被纠正 —— 语义也正是注释里写的「整个 run 复用
            // 起始日期，跨天 resume 另起」（codex R6 P2）。
            clearSessionDate(sessionId)
          }
          const integrationDelegationPolicy = runInThread({ threadId }, () => resolveIntegrationDelegationPolicy(
            getInitialSettings().integrationSubsessionDelegation,
            delegation.data,
          ))
          runtimes.set(threadId, {
            threadId,
            cwd,
            busy: false,
            turnGeneration: 0,
            abortController: new AbortController(),
            hostSessionId: sessionId,
            integrationDelegationPolicy,
            disablePersistence,
          })
          try {
            runInThread({ threadId }, () => options.onSetIntegrationDelegationPolicy?.(threadId, integrationDelegationPolicy))
            // 会话净差异（spec §6.2）：宿主 sessionId + cwd 打开服务并订阅。绑定服务显式保存
            // threadId / sessionId / cwd（快照回调从闭包取，不从旧 AsyncLocalStorage 上下文推断归属）。
            // available=false（写锁占用 / 身份缺失）时聊天照常，统计覆盖降级；read RPC 返回原因。
            const runtimeRef = runtimes.get(threadId)!
            if (
              hostSessionChangesCapable &&
              options.openSessionChanges !== undefined &&
              sessionId !== undefined &&
              sessionId !== ''
            ) {
              const opened = options.openSessionChanges({ sessionId, cwd })
              if (opened.available) {
                // 订阅回调核对本 thread 仍在 runtimes（teardownThread 先退订，迟到回调不再发布）。
                const unsubscribe = opened.service.subscribe(snapshot => {
                  const rt = runtimes.get(threadId)
                  if (rt !== runtimeRef) return
                  io.write({
                    method: 'event',
                    params: { threadId, event: { type: 'session_changes', snapshot } },
                  })
                })
                runtimeRef.sessionChanges = { service: opened.service, unsubscribe }
                // 挂到 turn runner 的 per-thread session：每轮 ask() 注入 QueryEngine，
                // 工具写入捕获（T3）经 ToolUseContext.sessionChanges 生效。
                options.onSessionChangesBound?.(threadId, opened.service)
              }
            }
            // 历史灌入（D3-A）+ 启动集成能力 bootstrap + 初始权限模式（D4）+ 身份强化 prompt（bugs#837）：
            // 均在 thread ALS 上下文内。即使无历史也调用空 seed，让 production runner 创建 per-thread
            // IntegrationGatewayRuntime；这里只启动不等待，首轮 runTurn 在独立任务里等待 ready，避免阻塞控制面。
            let initialTokenUsageFrame: Record<string, unknown> | undefined
            let recoveryOutcome: { restored: boolean; restoredMessageCount: number } | undefined
            let openedLogId: string | undefined
            let appliedPermissionMode = permissionMode
            await runInThread({ threadId }, async () => {
              if (isDirectProviderMode()) {
                setDirectProviderThreadState({
                  threadId,
                  sessionId,
                  workspaceRoot: effectiveWorkspaceRoot,
                  outputDir,
                  domainKnowledgeDir,
                  domainKnowledgeMode,
                  skillsDirs,
                  persistenceMode,
                  projectKey,
                  journalFile,
                  lockFile,
                  artifactsDir,
                  disablePersistence,
                  verifySubmittedFilesEnabled: verifySubmittedFiles,
                  validateSubmittedResultEnabled: validateSubmittedResult,
                  allowedTools,
                  modelConfig: rawModelConfig,
                  emit: (ev) => {
                    const validateMode = validateModeFromEnv()
                    if (validateMode !== 'off') {
                      const err = validateServerEvent(ev)
                      if (err !== null) {
                        if (validateMode === 'throw') throw new Error(`appServerDaemon direct-emit invalid event: ${err}`)
                        process.stderr.write(`[appServerDaemon] invalid direct-emit event: ${err}\n`)
                      }
                    }
                    if (ev.type === 'error' && ev.fatal === true) {
                      const dp = getDirectProviderThreadState(threadId)
                      if (dp) {
                        dp.turnFatalError = {
                          code: typeof ev.code === 'string' ? ev.code : undefined,
                          message: typeof ev.message === 'string' ? ev.message : undefined,
                        }
                      }
                    }
                    io.write({ method: 'event', params: { threadId, event: ev } })
                  },
                })
                if (instructions) {
                  options.onSetAppendSystemPrompt?.(threadId, `inline:${instructions}`)
                }
              }
              if (appendSystemPromptFile !== undefined) options.onSetAppendSystemPrompt?.(threadId, appendSystemPromptFile)
              if (identitySystemPromptFile !== undefined) options.onSetIdentitySystemPrompt?.(threadId, identitySystemPromptFile)
              if (isDirectProviderMode() && !disablePersistence) {
                if (!options.onOpenSessionJournal || !sessionId || !journalFile || !lockFile || !artifactsDir || !projectKey || persistenceMode === 'disabled') {
                  throw new SessionRecoveryError('Session journal persistence configuration is incomplete')
                }
                const opened = await options.onOpenSessionJournal(threadId, {
                  sdkHomeDir: process.env.LOOM_AGENT_SDK_HOME,
                  accountKey,
                  sessionId,
                  threadId,
                  workspaceRoot: effectiveWorkspaceRoot,
                  projectKey,
                  journalFile,
                  lockFile,
                  artifactsDir,
                  persistenceMode,
                  workspaceBinding: req.params?.workspaceBinding as OpenJournalOptions['workspaceBinding'],
                })
                openedLogId = opened.logId
                runtimeRef.logId = opened.logId
                recoveryOutcome = {
                  restored: opened.restored,
                  restoredMessageCount: opened.restoredMessageCount,
                }
              } else if (recovery.data) {
                const rawRecovery = options.onSetRecoveryFile?.(threadId, recovery.data, {
                  skipRestore: Boolean(resumeEngineSessionId),
                  createIfMissing: isDirectProviderMode() && !resumeEngineSessionId,
                })
                recoveryOutcome = typeof rawRecovery === 'boolean'
                  ? { restored: rawRecovery, restoredMessageCount: 0 }
                  : rawRecovery
              }
              const restored = recoveryOutcome?.restored ?? false
              // Explicit options override a recovered limit, including maxTurns=0.
              if (maxTurns !== undefined) options.onSetMaxTurns?.(threadId, maxTurns)
              if (resumeEngineSessionId) {
                await options.onResumeEngineSession!(threadId, resumeEngineSessionId, forkResourceAliases)
                await options.onSeedHistory?.(threadId, [])
                initialTokenUsageFrame = options.onGetInitialTokenUsage?.(threadId)
              } else {
                await options.onSeedHistory?.(threadId, restored ? [] : initialMessages ?? [])
              }
              const rawAppliedPermissionMode = permissionMode !== undefined
                ? options.onSetPermissionMode?.(threadId, permissionMode)
                : undefined
              appliedPermissionMode = typeof rawAppliedPermissionMode === 'string'
                ? rawAppliedPermissionMode
                : permissionMode
            })
            const recoveryFields = recoveryOutcome !== undefined
              ? {
                  ...(openedLogId ? { logId: openedLogId } : {}),
                  restored: recoveryOutcome.restored,
                  restoredMessageCount: recoveryOutcome.restoredMessageCount,
                }
              : {}
            const directPermissionFields = isDirectProviderMode() &&
              (appliedPermissionMode === 'default' || appliedPermissionMode === 'bypassPermissions')
              ? { permissionMode: appliedPermissionMode }
              : {}
            const result = isDirectProviderMode()
              ? { threadId, ...recoveryFields, ...directPermissionFields }
              : { threadId, integrationDelegationPolicy, ...recoveryFields }
            // 首帧先入宿主缓冲，再回启动响应；避免响应唤醒注册/flush 后，分块到达的用量无人消费。
            if (initialTokenUsageFrame !== undefined) {
              if (runtimeRef.normalizer === undefined) {
                runtimeRef.normalizer = new AppServerNormalizer({
                  tickMs: normalizerTickMs,
                  emitSubactivity: (ev) => io.write({ method: 'event', params: { threadId, event: ev } }),
                  perBlockTextIds: isDirectProviderMode(),
                })
              }
              for (const typedEv of runtimeRef.normalizer.process(initialTokenUsageFrame)) {
                io.write({ method: 'event', params: { threadId, event: typedEv } })
              }
            }
            if (id !== undefined) io.write({ id, result })
            break
          } catch (err) {
            // 初始化失败：回滚半初始化 thread（否则宿主重试同 threadId 撞 thread_exists），并镜像
            // thread/stop 通知 turn-runner 释放 per-thread session——初始化回调经 getSession 可能已建
            // session，不释放则同 threadId 重试会复用带半灌历史的脏 session。本请求回 internal_error，
            // daemon 继续服务其他 thread。
            await teardownThread(threadId, runtimes.get(threadId), () => options.onThreadStop?.(threadId))
            const rawCode = (err as { code?: string })?.code
            const errCode =
              err instanceof IdentitySystemPromptFileError
                ? err.code
                : rawCode === 'resume_engine_session_error'
                  ? 'resume_engine_session_error'
                  : err instanceof SessionNotFoundError || rawCode === 'session_not_found'
                    ? 'session_not_found'
                    : err instanceof SessionBusyError || rawCode === 'session_busy'
                      ? 'session_busy'
                      : rawCode === 'invalid_config'
                        ? 'invalid_config'
                        : err instanceof SessionRecoveryError || rawCode === 'session_recovery_failed'
                          ? 'session_recovery_failed'
                          : 'internal_error'
            fail(
              id,
              errCode,
              `thread/start 初始化失败: ${errorMessage(err)}`,
            )
            break
          }
        }

        case M.threadList: {
          const result: AppServerV1.ThreadListResult = {
            threads: [...runtimes.values()].map((r) => ({ threadId: r.threadId, cwd: r.cwd, busy: r.busy })),
          }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.threadStop: {
          // 宿主主动关 thread：abort 在飞 turn → disposeThreadState（释放内核 State 槽）→ 删 runtimes →
          // 通知 TurnRunner 释放 per-thread session（store/messages/cache）。daemon 仍存活。
          const threadId = String(req.params?.threadId ?? '')
          const rt = runtimes.get(threadId)
          if (rt === undefined) {
            fail(id, 'unknown_thread', `thread not found: ${threadId}`)
            break
          }
          // 带 'stop' reason（对齐 turnInterrupt case）：thread/stop 是宿主主动行为（关 tab / 切配置 /
          // 重启会话），无 reason 的 abort 会让内核注入 user-interruption 消息 → isResultSuccessful=false →
          // 必产 result(error_during_execution)，result_diagnostic 会把正常停止记成执行错误（假阳性）。
          // ⚠️ 假 error_during_execution 现由 queryHelpers 的打断标记 carve-out 解开（§5.5），
          // 与传什么 reason 无关；这里传 'stop' 是为了比特 B（拆 thread 时杀掉 bash 子进程）。
          //
          // ⚠️ 2026-08-14 之前这里传的是 'interrupt'，那是为了拿「不注入打断消息」这个比特，
          // 却被迫顺带表达了「bash 子进程留给后台化」——thread 都要拆了，留一个没人管的进程
          // 在那儿跑没有意义。当时靠一个 env（LOOM_NO_BACKGROUND_TASK_SURFACE）把后半截翻回来，
          // 现在两个比特各有判据，那条 env 已删。详见 utils/abortReason.ts。
          if (rt.activeTurn && !rt.activeTurn.sealing && !rt.activeTurn.cancelAccepted) {
            rt.activeTurn.interruptedByShutdown = true
          }
          rt.abortController.abort(ABORT_REASON_STOP)
          // 先等在飞 turn 真正收尾再释放 State 槽：turn 在 runInThread(threadId) 上下文里 unwind，期间内核 accessor
          // 仍须命中本 thread State；若此刻 disposeThreadState 先删，收尾写入会回落 GLOBAL_STATE 污染全局
          // （per-thread 隔离命门）。EOF 路径已是「allSettled(inflight) 后才 dispose」的正确序，此处对齐。
          await rt.turnDone?.catch(() => {})
          await flushSessionStorage().catch(() => {})
          await teardownThread(threadId, rt, () => options.onThreadStop?.(threadId))
          const result: AppServerV1.OkResult = { ok: true }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.threadReloadCommands: {
          // A2：本 thread cwd 的 slash 命令 + agents（daemon parity）。在 thread ALS 上下文内解析（getCwdState
          // 等 accessor 路由本 thread）；缺 responder（注入 fake runTurn 的测试）回空，宿主不发 slashCommands。
          const threadId = String(req.params?.threadId ?? '')
          if (!runtimes.has(threadId)) {
            fail(id, 'unknown_thread', `thread not found: ${threadId}`)
            break
          }
          const result: AppServerV1.ThreadReloadCommandsResult = options.onReloadCommands
            ? await runInThread({ threadId }, () => options.onReloadCommands!(threadId))
            : { commands: [], agents: [] }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.mcpStatus: {
          // A2：daemon 级 MCP server 状态（user-scope，无 thread 依赖）。缺 responder 回空列表。
          const result: AppServerV1.McpStatusResult = { mcpServers: options.onMcpStatus ? options.onMcpStatus() : [] }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.mcpReconnect: {
          // A2(a)：daemon 级重连——重 prefetch user-scope MCP，返回刷新后状态（无 thread 依赖）。缺 responder 回空。
          const result: AppServerV1.McpReconnectResult = {
            mcpServers: options.onMcpReconnect ? await options.onMcpReconnect() : [],
          }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.conversationFork: {
          const rawCheckpoint = req.params?.checkpoint
          const normalizedCheckpoint =
            typeof rawCheckpoint === 'object' && rawCheckpoint !== null && !Array.isArray(rawCheckpoint)
              ? { version: 1, ...(rawCheckpoint as Record<string, unknown>) }
              : rawCheckpoint
          const parsed = AppServerV1.ConversationForkParamsSchema.safeParse({
            ...(req.params ?? {}),
            checkpoint: normalizedCheckpoint,
          })
          if (!parsed.success) {
            const issue = parsed.error.issues[0]
            fail(
              id,
              'invalid_params',
              `conversation/fork 校验失败${issue ? `（[${issue.path.join('.')}] ${issue.message}）` : ''}`,
            )
            break
          }
          try {
            await flushSessionStorage()
            const result = await forkConversationSnapshot(parsed.data.cwd, {
              checkpoint: parsed.data.checkpoint,
              operationId: parsed.data.operationId,
            })
            if (id !== undefined) io.write({ id, result })
          } catch (err) {
            const code =
              err instanceof ConversationSnapshotError || err instanceof ConversationResourceError
                ? err.code
                : 'internal_error'
            fail(id, code, errorMessage(err))
          }
          break
        }

        case M.turnSend: {
          const threadId = String(req.params?.threadId ?? '')
          const text = typeof req.params?.text === 'string' ? req.params.text : ''
          const skill = typeof req.params?.skill === 'string' ? req.params.skill : undefined
          const skillArgs = typeof req.params?.skillArgs === 'string' ? req.params.skillArgs : undefined
          const images = Array.isArray(req.params?.images)
            ? (req.params.images as { mediaType: string; data: string }[])
            : undefined
          const attachments = req.params?.attachments as AttachmentDescriptor[] | undefined
          const rt = runtimes.get(threadId)
          if (rt === undefined) {
            fail(id, 'unknown_thread', `thread not found: ${threadId}`)
            break
          }
          if (rt.busy) {
            fail(id, 'thread_busy', `thread already running a turn: ${threadId}`)
            break
          }
          const directMode = isDirectProviderMode()
          const isDirectPersisted = directMode && !rt.disablePersistence
          const messageId = typeof req.params?.messageId === 'string' ? req.params.messageId : undefined
          const runId = messageId ?? randomUUID()

          if (isDirectPersisted) {
            if (rt.journalPersistenceFailed) {
              fail(id, 'session_persistence_failed', 'Session journal persistence has already failed; close and resume to recover')
              break
            }
            try {
              runInThread({ threadId }, () => {
                options.onBeginTurnPersistence?.(threadId, runId, text, attachments)
              })
            } catch (err) {
              rt.journalPersistenceFailed = true
              fail(
                id,
                err instanceof SessionPersistenceError || (err as { code?: string })?.code === 'session_persistence_failed'
                  ? 'session_persistence_failed'
                  : 'session_persistence_failed',
                errorMessage(err),
              )
              break
            }
            io.write({
              method: 'event',
              params: {
                threadId,
                event: {
                  type: 'turn_accepted',
                  logId: rt.logId ?? '',
                  runId,
                },
              },
            })
          }

          rt.busy = true
          rt.abortController = new AbortController()
          const turnGeneration = ++rt.turnGeneration
          const activeTurn: ActiveTurnState = {
            runId,
            sealing: false,
            cancelAccepted: false,
            interruptedByShutdown: false,
            donePromise: Promise.resolve(),
          }
          rt.activeTurn = activeTurn

          // turn 异步跑（不阻塞 dispatch loop，使并发 thread + interrupt 可工作）。事件标 threadId 流出，
          // turn 结束回 turn/send 的 ack。turn 执行整体包 runInThread → 内核 accessor 自动读本 thread State。
          const p = runInThread({ threadId, turnGeneration }, () => withSdkAttachmentAccess({
            threadId,
            runId,
            publish: request => {
              if (rt.activeTurn !== activeTurn || activeTurn.sealing) throw new Error('Attachment run has ended')
              io.write({ method: 'event', params: { threadId, event: { type: 'attachment_read_request', ...request } } })
            },
          }, async () => {
            let pendingResultEvent: (Record<string, unknown> & {
              type: 'result'
              subtype?: string
              isError?: boolean
              errorMessage?: string
              errorCode?: string
            }) | undefined
            let fatalErrorFromEvents: { code?: string; message?: string } | undefined
            let lastErrorFromEvents: { code?: string; message?: string } | undefined
            let lastAssistantText: string | undefined
            let rawResultErrorText: string | undefined
            let sawCompactBoundary = false
            let persistenceFailureMessage: string | undefined
            const modelApiKey = getDirectProviderThreadState(threadId)?.modelConfig?.apiKey ?? ''
            const toolEvidence = directMode ? new TurnToolEvidence(modelApiKey) : undefined

            const emitNormalized = (ev: Record<string, unknown>): void => {
              if (rt.normalizer === undefined) return
              if (ev.type === 'system' && ev.subtype === 'compact_boundary') {
                sawCompactBoundary = true
              }
              if (ev.type === 'result') {
                if (ev.is_error && typeof ev.result === 'string' && ev.result.trim()) {
                  rawResultErrorText = ev.result
                } else if (Array.isArray(ev.errors)) {
                  const detailErr = ev.errors.find(
                    (entry): entry is string => typeof entry === 'string' && !entry.startsWith('[ede_diagnostic]'),
                  )
                  if (detailErr) rawResultErrorText = detailErr
                }
              }
              for (const typedEv of rt.normalizer.process(ev)) {
                if (typedEv.type === 'error') {
                  const errInfo = {
                    code: typeof typedEv.code === 'string' ? typedEv.code : undefined,
                    message: typeof typedEv.message === 'string' ? typedEv.message : undefined,
                  }
                  lastErrorFromEvents = errInfo
                  if (typedEv.fatal === true) {
                    fatalErrorFromEvents = errInfo
                  }
                }
                if (typedEv.type === 'assistant_text' && typeof typedEv.text === 'string' && typedEv.text) {
                  lastAssistantText = typedEv.text
                }
                if (directMode && typedEv.type === 'result') {
                  pendingResultEvent = typedEv as typeof pendingResultEvent
                  continue
                }
                if (typedEv.type === 'tool_use') toolEvidence?.recordCall(typedEv)
                if (directMode && typedEv.type === 'tool_result') {
                  const execMeta = consumeDirectProviderToolExecution(threadId, typedEv.toolUseId)
                  if (execMeta !== undefined) {
                    typedEv.execution = execMeta
                  }
                  toolEvidence?.recordResult(typedEv, ev.type === 'user' ? ev.tool_use_result : undefined)
                }
                if (isDirectPersisted && typedEv.type === 'assistant_text') {
                  const persistRes = options.onRecordAssistantMessage?.(threadId, runId, typedEv.messageId, typedEv.text)
                  if (persistRes && !persistRes.ok) {
                    rt.journalPersistenceFailed = true
                    persistenceFailureMessage ??= persistRes.error ?? 'Failed to persist assistant message'
                  }
                }
                io.write({ method: 'event', params: { threadId, event: typedEv } })
              }
            }
            const flushThreadSdkEvents = (): void => {
              const drained = drainSdkEventsForThread(threadId, turnGeneration)
              for (const sdkEv of drained) emitNormalized(sdkEv as Record<string, unknown>)
            }
            const errorLogWatermark = getInMemoryErrors().at(-1)
            let failureMessage: string | undefined
            try {
              if (rt.normalizer === undefined) {
                rt.normalizer = new AppServerNormalizer({
                  tickMs: normalizerTickMs,
                  emitSubactivity: (ev) => io.write({ method: 'event', params: { threadId, event: ev } }),
                  perBlockTextIds: directMode,
                })
              }
              rt.normalizer.resetForNewTurn(runId)
              for await (const ev of runTurn({
                threadId, text, images, attachments, messageId, skill, skillArgs, abortController: rt.abortController,
                interruptedTurnContext: rt.interruptedRequests && formatInterruptedRequests(rt.interruptedRequests),
              })) {
                flushThreadSdkEvents()
                logResultErrorDiagnostic(threadId, ev as Record<string, unknown>)
                emitNormalized(ev as Record<string, unknown>)
              }
              flushThreadSdkEvents()
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              failureMessage = msg
              flushThreadSdkEvents()
              logTurnFailureDiagnostic(threadId, msg, () => {
                const all = getInMemoryErrors()
                const start = errorLogWatermark ? all.lastIndexOf(errorLogWatermark) + 1 : 0
                return all.slice(start).map(e => e.error)
              })
            } finally {
              // Enter sealing synchronously before awaiting persistence commit.
              activeTurn.sealing = true

              const dpState = directMode ? getDirectProviderThreadState(threadId) : undefined
              const fatalError = fatalErrorFromEvents ?? dpState?.turnFatalError
              let terminalStatus: 'completed' | 'failed' | 'cancelled' | 'interrupted' = 'completed'
              let terminalErrorCode: string | undefined
              let terminalErrorMessage: string | undefined

              if (activeTurn.cancelAccepted) {
                terminalStatus = 'cancelled'
              } else if (activeTurn.interruptedByShutdown) {
                terminalStatus = 'interrupted'
                terminalErrorCode = 'runtime_crashed'
                terminalErrorMessage = 'Runtime terminated before turn completion'
              } else if (failureMessage !== undefined) {
                terminalStatus = 'failed'
                terminalErrorMessage = failureMessage
              } else if (fatalError !== undefined) {
                terminalStatus = 'failed'
                terminalErrorCode = fatalError.code
                terminalErrorMessage = fatalError.message
              } else if (dpState?.unresolvedSubmitError !== undefined) {
                terminalStatus = 'failed'
                terminalErrorCode = 'invalid_result_submission'
                terminalErrorMessage = dpState.unresolvedSubmitError
              } else if (
                pendingResultEvent &&
                (pendingResultEvent.isError === true ||
                  (typeof pendingResultEvent.subtype === 'string' && pendingResultEvent.subtype !== 'success'))
              ) {
                terminalStatus = 'failed'
                terminalErrorCode =
                  (typeof pendingResultEvent.errorCode === 'string' ? pendingResultEvent.errorCode : undefined) ??
                  lastErrorFromEvents?.code
                const explicitResultError =
                  typeof pendingResultEvent.errorMessage === 'string' &&
                  pendingResultEvent.errorMessage.trim() &&
                  !pendingResultEvent.errorMessage.startsWith('[ede_diagnostic]')
                    ? pendingResultEvent.errorMessage
                    : undefined
                terminalErrorMessage =
                  explicitResultError ??
                  rawResultErrorText ??
                  lastErrorFromEvents?.message ??
                  (pendingResultEvent.subtype === 'success' && lastAssistantText
                    ? lastAssistantText
                    : typeof pendingResultEvent.errorMessage === 'string'
                      ? pendingResultEvent.errorMessage
                      : pendingResultEvent.subtype)
              }

              let finalizeRes: { persistenceFailed?: boolean; persistenceError?: string } | undefined
              if (directMode) {
                try {
                  finalizeRes = await options.onFinalizeTurnPersistence?.(threadId, {
                    runId,
                    status: terminalStatus,
                    errorCode: terminalErrorCode,
                    errorMessage: terminalErrorMessage,
                    compacted: sawCompactBoundary,
                  })
                } catch (err) {
                  rt.journalPersistenceFailed = true
                  finalizeRes = {
                    persistenceFailed: true,
                    persistenceError: err instanceof Error ? err.message : String(err),
                  }
                }
                if (finalizeRes?.persistenceFailed || rt.journalPersistenceFailed) {
                  rt.journalPersistenceFailed = true
                  persistenceFailureMessage ??= finalizeRes?.persistenceError ?? 'Session persistence failed'
                } else if (terminalStatus === 'completed') {
                  rt.interruptedRequests = undefined
                } else if (terminalStatus === 'failed' && toolEvidence &&
                  (terminalErrorCode === 'model_timeout' || terminalErrorCode === 'stream_interrupted')) {
                  rt.interruptedRequests = retainInterruptedRequest(
                    rt.interruptedRequests, text, toolEvidence.snapshot(), modelApiKey,
                  )
                }
              }

              if (directMode && pendingResultEvent !== undefined) {
                io.write({ method: 'event', params: { threadId, event: pendingResultEvent } })
              }

              if (directMode) {
                io.write({
                  method: 'event',
                  params: {
                    threadId,
                    event: {
                      type: 'turn_finished',
                      runId,
                      status: terminalStatus,
                      ...(terminalErrorCode !== undefined ? { errorCode: terminalErrorCode } : {}),
                      ...(terminalErrorMessage !== undefined ? { errorMessage: terminalErrorMessage } : {}),
                      ...(rt.journalPersistenceFailed
                        ? {
                            persistenceFailed: true,
                            persistenceError: persistenceFailureMessage ?? 'Session persistence failed',
                          }
                        : {}),
                    },
                  },
                })
              }

              rt.activeTurn = undefined
              rt.busy = false
              // The next accepted turn may follow this ACK immediately.
              // Publish it only after releasing the authoritative busy state.
              if (failureMessage !== undefined && !activeTurn.cancelAccepted && !activeTurn.interruptedByShutdown) fail(id, 'turn_failed', failureMessage)
              else if (id !== undefined) io.write({ id, result: { ok: true } })
            }
          }))
          activeTurn.donePromise = p
          rt.turnDone = p
          inflight.add(p)
          void p.finally(() => inflight.delete(p))
          break
        }

        case M.turnInterrupt: {
          const threadId = String(req.params?.threadId ?? '')
          const requestedRunId = typeof req.params?.runId === 'string' ? req.params.runId : undefined
          const rt = runtimes.get(threadId)
          const active = rt?.activeTurn
          if (active) {
            if (requestedRunId !== undefined && requestedRunId !== active.runId) {
              if (id !== undefined) io.write({ id, result: { ok: true } })
              break
            }
            if (!active.sealing) {
              active.cancelAccepted = true
              rt?.abortController.abort(ABORT_REASON_STOP)
            }
            await active.donePromise.catch(() => {})
          } else {
            rt?.abortController.abort(ABORT_REASON_STOP)
          }
          const result: AppServerV1.OkResult = { ok: true }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.sessionDelete: {
          try {
            const result = await deletePersistedSessionUnderLock({
              sdkHomeDir: process.env.LOOM_AGENT_SDK_HOME,
              accountKey: typeof req.params?.accountKey === 'string' ? req.params.accountKey : undefined,
              sessionId: String(req.params?.sessionId ?? ''),
              workspaceBinding: req.params?.workspaceBinding as Parameters<typeof deletePersistedSessionUnderLock>[0]['workspaceBinding'],
              expectedLogId: req.params?.expectedLogId as string | null | undefined,
            })
            if (id !== undefined) io.write({ id, result })
          } catch (err) {
            const rawCode = (err as { code?: string })?.code
            const code =
              err instanceof SessionBusyError || rawCode === 'session_busy'
                ? 'session_busy'
                : rawCode === 'invalid_config'
                  ? 'invalid_config'
                  : 'session_recovery_failed'
            fail(id, code, errorMessage(err))
          }
          break
        }

        case M.threadSetPermissionMode: {
          // 运行时热切某 thread 权限模式（D4）。在 thread ALS 上下文内调，使 transitionPermissionMode
          // 的 plan/auto 副作用作用于本 thread State 而非全局 fallback。
          const threadId = String(req.params?.threadId ?? '')
          const mode = typeof req.params?.mode === 'string' ? req.params.mode : ''
          if (!runtimes.has(threadId)) {
            fail(id, 'unknown_thread', `thread not found: ${threadId}`)
            break
          }
          await runInThread({ threadId }, async () => options.onSetPermissionMode?.(threadId, mode))
          const result: AppServerV1.OkResult = { ok: true }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case M.permissionRespond: {
          // 权限回填：路由到该 thread 的 pending can_use_tool（生产由 createProductionTurnRunner 的
          // respondPermission 解析；注入 fake runTurn 的测试无 responder 时仅 ack 占位）。
          const threadId = String(req.params?.threadId ?? '')
          const requestId = String(req.params?.requestId ?? '')
          const decision = typeof req.params?.decision === 'string' ? req.params.decision : 'deny'
          // 用户编辑过的入参 / always_allow 规则（缺省 undefined → 内核用原始 input、不落规则）。
          const ui = req.params?.updatedInput
          const updatedInput =
            ui !== null && typeof ui === 'object' && !Array.isArray(ui) ? (ui as Record<string, unknown>) : undefined
          const up = req.params?.updatedPermissions
          const updatedPermissions = Array.isArray(up) ? (up as Record<string, unknown>[]) : undefined
          if (isDirectProviderMode() && (
            (decision !== 'allow' && decision !== 'deny') || up !== undefined
          )) {
            fail(id, 'invalid_params', 'Direct-provider permissions only support one-time allow or deny')
            break
          }
          const accepted = options.onPermissionRespond?.(threadId, requestId, decision, updatedInput, updatedPermissions)
          const result: AppServerV1.OkResult = { ok: accepted !== false }
          if (id !== undefined) io.write({ id, result })
          break
        }

        case SDK_APP_SERVER_METHODS.attachmentReadRespond: {
          const ok = resolveSdkAttachment(String(req.params?.threadId), String(req.params?.requestId), req.params?.reply as AttachmentReadReply)
          if (id !== undefined) io.write({ id, result: { ok } })
          break
        }

        case SDK_APP_SERVER_METHODS.webToolRespond: {
          const parsed = WebToolRespondParamsSchema.safeParse(req.params)
          if (!parsed.success) {
            fail(id, 'invalid_params', 'Invalid host web tool result')
            break
          }
          if (id !== undefined) io.write({ id, result: { ok: respondToSdkWebTool(parsed.data) } })
          break
        }

        case SDK_APP_SERVER_METHODS.artifactVerifyRespond: {
          const threadId = String(req.params?.threadId ?? '')
          const requestId = String(req.params?.requestId ?? '')
          const ok = req.params?.ok === true
          const error = typeof req.params?.error === 'string' ? req.params.error : undefined
          const accepted = resolveDirectProviderArtifactVerification(threadId, requestId, ok, error)
          const result: AppServerV1.OkResult = { ok: accepted }
          if (id !== undefined) io.write({ id, result })
          break
        }

        // ---------- 会话净差异五个 RPC（spec 2026-09-07-composer-diff-summary §6.2）----------
        // 能力门控：仅 initialize 双方协商 session-changes-v1 后启用；未协商回 unsupported
        // （旧协议路径不受影响）。threadId 由 daemon 解析为已绑定服务，不作为存储自由寻址参数。

        case M.threadChangesRead: {
          if (!hostSessionChangesCapable) {
            fail(id, 'unsupported', 'session-changes-v1 未协商（initialize.capabilities 需含 session-changes-v1）')
            break
          }
          const parsed = AppServerV1.ThreadChangesReadParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail(id, 'invalid_params', `thread/changes/read 校验失败：${parsed.error.issues[0]?.message ?? ''}`)
            break
          }
          const rt = runtimes.get(parsed.data.threadId)
          if (rt?.sessionChanges === undefined) {
            fail(id, 'unknown_thread', `thread not found or session changes unavailable: ${parsed.data.threadId}`)
            break
          }
          const service = rt.sessionChanges.service
          if (parsed.data.fileId === undefined) {
            // 无 fileId：最新汇总。read 是宿主建立 storeId 的主入口（不依赖早于 thread/start
            // ACK 的单帧事件作为唯一初始化数据）；触发一次核实——恢复历史会话时磁盘可能已变，
            // 「历史恢复先展示缓存再核实」的核实步正是这里。完成后事件经订阅回调推送。
            const task = service.refresh().then(snapshot => {
              if (runtimes.get(rt.threadId) !== rt) fail(id, 'unknown_thread', 'thread stopped while reading changes')
              else if (id !== undefined) io.write({ id, result: { snapshot } })
            }).catch(error => fail(id, 'internal_error', errorMessage(error)))
            inflight.add(task)
            void task.finally(() => inflight.delete(task))
            break
          }
          // 带 fileId：该版本两侧内容描述 + 租约（详情必须匹配当前服务的 storeId / revision）。
          if (parsed.data.storeId !== service.readSnapshot().storeId) {
            fail(id, 'store_mismatch', '存储身份已变化，请刷新后重新打开')
            break
          }
          const detail = readDetailForService(service, parsed.data.fileId, parsed.data.revision!)
          if ('error' in detail) {
            fail(id, detail.code === 'revision_mismatch' ? 'revision_expired' : 'file_unknown', detail.error)
            break
          }
          if (id !== undefined) io.write({ id, result: { detail } })
          break
        }

        case M.threadChangesRefresh: {
          if (!hostSessionChangesCapable) {
            fail(id, 'unsupported', 'session-changes-v1 未协商')
            break
          }
          const parsed = AppServerV1.ThreadChangesRefreshParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail(id, 'invalid_params', 'thread/changes/refresh 需要 threadId')
            break
          }
          const rt = runtimes.get(parsed.data.threadId)
          if (rt?.sessionChanges === undefined) {
            fail(id, 'unknown_thread', `thread not found: ${parsed.data.threadId}`)
            break
          }
          // 空闲期可用：不创建 turn 队列；完成后事件经订阅回调推送。
          const task = rt.sessionChanges.service.refresh().then(snapshot => {
            if (runtimes.get(rt.threadId) !== rt) fail(id, 'unknown_thread', 'thread stopped while refreshing changes')
            else if (id !== undefined) io.write({ id, result: { snapshot } })
          }).catch(error => fail(id, 'internal_error', errorMessage(error)))
          inflight.add(task)
          void task.finally(() => inflight.delete(task))
          break
        }

        case M.threadChangesContent: {
          if (!hostSessionChangesCapable) {
            fail(id, 'unsupported', 'session-changes-v1 未协商')
            break
          }
          const parsed = AppServerV1.ThreadChangesContentParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail(id, 'invalid_params', `thread/changes/content 校验失败：${parsed.error.issues[0]?.message ?? ''}`)
            break
          }
          const rt = runtimes.get(parsed.data.threadId)
          if (rt?.sessionChanges === undefined) {
            fail(id, 'unknown_thread', `thread not found: ${parsed.data.threadId}`)
            break
          }
          // 租约读取只接受内容标识（contentId），不接受文件系统路径。
          const store = unwrapStore(rt.sessionChanges.service)
          const lease = store.findLease(parsed.data.leaseId)
          if (lease === undefined) {
            fail(id, 'lease_unknown', '租约不存在或已过期')
            break
          }
          try {
            const chunk = store.readChunk(lease, parsed.data.contentId, parsed.data.offset, parsed.data.maxBytes)
            if (id !== undefined) io.write({ id, result: chunk })
          } catch (err) {
            const code =
              err instanceof Error && 'code' in err
                ? String((err as unknown as { code: string }).code)
                : 'internal_error'
            fail(id, code, errorMessage(err))
          }
          break
        }

        case M.threadChangesRelease: {
          if (!hostSessionChangesCapable) {
            fail(id, 'unsupported', 'session-changes-v1 未协商')
            break
          }
          const parsed = AppServerV1.ThreadChangesReleaseParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail(id, 'invalid_params', 'thread/changes/release 需要 threadId / leaseId')
            break
          }
          const rt = runtimes.get(parsed.data.threadId)
          if (rt?.sessionChanges === undefined) {
            fail(id, 'unknown_thread', `thread not found: ${parsed.data.threadId}`)
            break
          }
          unwrapStore(rt.sessionChanges.service).releaseLease(parsed.data.leaseId) // 幂等
          if (id !== undefined) io.write({ id, result: { ok: true } })
          break
        }

        case M.sessionChangesDelete: {
          if (!hostSessionChangesCapable) {
            fail(id, 'unsupported', 'session-changes-v1 未协商')
            break
          }
          const parsed = AppServerV1.SessionChangesDeleteParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail(id, 'invalid_params', 'session/changes/delete 需要 sessionId / cwd')
            break
          }
          // 活动服务（本 daemon 或共享注册表内）拒绝删除；未知 / 已删除目录幂等成功。
          if (isSessionChangesActive(parsed.data.sessionId, parsed.data.cwd)) {
            fail(id, 'session_active', '会话服务活动中，先 thread/stop 后再删除')
            break
          }
          const configDir = resolveSessionChangesConfigDir()
          const outcome = deleteSessionChangesDomain({ ...parsed.data, configDir })
          if (!outcome.ok) {
            fail(id, 'internal_error', outcome.error)
            break
          }
          if (id !== undefined) io.write({ id, result: { ok: true } })
          break
        }

        default: {
          fail(id, 'unknown_method', `unsupported method: ${String(req.method)}`)
          break
        }
      }
    } catch (err) {
      const msg = errorMessage(err)
      // biome-ignore lint/suspicious/noConsole: daemon 诊断走 stderr（宿主 Loom 频道）
      console.error(`[app-server] handler error (${String(req.method)}): ${msg}`)
      fail(id, 'internal_error', msg)
    }
  }

  // 入站结束等价于宿主关闭 daemon：先给所有在途 turn 发送与 thread/stop 相同的干净停止信号，
  // 否则 runner 可能一直等待网络/子进程，下面的 allSettled 永远无法完成，daemon 只能留下残余工作。
  // 只处理 daemon 分支的 ThreadRuntime；legacy 子进程路径不经过本 dispatch。
  for (const rt of runtimes.values()) {
    if (rt.activeTurn && !rt.activeTurn.sealing && !rt.activeTurn.cancelAccepted) {
      rt.activeTurn.interruptedByShutdown = true
    }
    if (rt.busy) rt.abortController.abort(ABORT_REASON_STOP)
  }
  // 入站结束：等所有在跑的 turn 收尾 + 清理 thread State 槽 + 释放归一化器 timer。
  await Promise.allSettled([...inflight])
  const cleanupPromises: Promise<void>[] = []
  for (const [threadId, rt] of [...runtimes]) {
    cleanupPromises.push(teardownThread(threadId, rt, () => options.onThreadStop?.(threadId)))
  }
  await Promise.allSettled(cleanupPromises)
}

// ---------- 会话净差异 RPC 的 daemon 侧辅助（spec 2026-09-07-composer-diff-summary §6.2）----------

/** 取服务绑定的底层存储；不可用抛错（调用方 fail internal_error）。 */
function unwrapStore(service: SessionChangesService): import('../services/sessionChanges/store.js').SessionChangesStore {
  const store = getStoreOfService(service)
  if (store === undefined) throw new Error('session changes store unavailable')
  return store
}

/** daemon 的 configDir（session-changes-v1 存储根）。复用内核配置目录语义。 */
function resolveSessionChangesConfigDir(): string {
  return getClaudeConfigHomeDir()
}

/**
 * 生产入口：cli.tsx 的 LOOM_APP_SERVER flag-gate 调用。
 *
 * 组合三层（全程 flag-gated，cli.tsx LOOM_APP_SERVER 默认 off → legacy --print 字节不变）：
 * - 传输：createStdioDaemonIO（子片 5.1）—— 真实 stdin/stdout NDJSON。
 * - 控制面：runAppServerDispatch（已单测）—— initialize / thread 生命周期 / interrupt / 事件标 threadId。
 * - turn 执行：bootstrapDaemonRuntime（5.2，daemon 启动一次组合 bootstrap 砖块）+ createProductionTurnRunner
 *   （5.3/5.4，per-thread store + ask() 驱动；TurnRunner yield 原始 SDKMessage，dispatch 层按 typedEvents
 *   协商结果决定是否经 AppServerNormalizer 归一化为 typed v1 ServerEvent 再 emit）。
 *
 * 测试可注入内存 io / fake runTurn 跳过真实 bootstrap（见 appServerDaemon.test.ts）。
 */
export async function runAppServerDaemon(
  deps: { io?: DaemonIO; runTurn?: TurnRunner; cwd?: string; options?: { serverName?: string; serverVersion?: string } } = {},
): Promise<void> {
  await installKernelTraceHooksOnce()
  const { createStdioDaemonIO } = await import('./appServerDaemonIO.js')
  const io = deps.io ?? createStdioDaemonIO()
  let runTurn = deps.runTurn
  // 生产权限回填 / thread 释放路由；注入 fake runTurn 的测试不装配（permission/respond 仅 ack，thread/stop 仍释放 State）。
  let onPermissionRespond:
    | ((
        threadId: string,
        requestId: string,
        decision: string,
        updatedInput?: Record<string, unknown>,
        updatedPermissions?: Record<string, unknown>[],
      ) => boolean | void)
    | undefined
  let onThreadStop: ((threadId: string) => void | Promise<void>) | undefined
  let onSetPermissionMode: ((threadId: string, mode: string) => unknown) | undefined
  let onSeedHistory: ((threadId: string, messages: { role: string; text: string; images?: { mediaType: string; data: string }[] }[]) => void | Promise<void>) | undefined
  let onResumeEngineSession: ((threadId: string, engineSessionId: string, forkResourceAliases?: AppServerV1.ConversationResourceAlias[]) => Promise<void>) | undefined
  let onSetRecoveryFile: ((
    threadId: string,
    file: string,
    options?: { skipRestore?: boolean; createIfMissing?: boolean },
  ) => boolean | { restored: boolean; restoredMessageCount: number }) | undefined
  let onOpenSessionJournal: ((
    threadId: string,
    options: OpenJournalOptions,
  ) => Promise<{ logId: string; restored: boolean; restoredMessageCount: number; journalFile: string; artifactsDir: string }>) | undefined
  let onBeginTurnPersistence: ((threadId: string, runId: string, text: string, attachments?: AttachmentDescriptor[]) => { logId: string } | undefined) | undefined
  let onRecordAssistantMessage: ((threadId: string, runId: string, messageId: string, text: string) => { ok: boolean; error?: string }) | undefined
  let onFinalizeTurnPersistence: ((
    threadId: string,
    input: {
      runId: string
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
      errorCode?: string
      errorMessage?: string
      compacted: boolean
    },
  ) => Promise<{ persistenceFailed?: boolean; persistenceError?: string }>) | undefined
  let onGetInitialTokenUsage: ((threadId: string) => Record<string, unknown> | undefined) | undefined
  let onSetAppendSystemPrompt: ((threadId: string, file: string) => void) | undefined
  let onSetIdentitySystemPrompt: ((threadId: string, file: string) => void) | undefined
  let onSetMaxTurns: ((threadId: string, maxTurns: number) => void) | undefined
  let onSetIntegrationDelegationPolicy: ((threadId: string, policy: AppServerV1.IntegrationDelegationPolicy) => void) | undefined
  let onReloadCommands: ((threadId: string) => Promise<AppServerV1.ThreadReloadCommandsResult>) | undefined
  let onMcpStatus: (() => AppServerV1.McpServerStatus[]) | undefined
  let onMcpReconnect: (() => Promise<AppServerV1.McpServerStatus[]>) | undefined
  let onSessionChangesBound: ((threadId: string, service: SessionChangesService) => void) | undefined
  if (runTurn === undefined) {
    const { bootstrapDaemonRuntime, createProductionTurnRunner } = await import('./appServerTurnRunner.js')
    const runtime = await bootstrapDaemonRuntime(deps.cwd ?? process.cwd())
    const emit = (threadId: string, event: TurnEvent): void =>
      io.write({ method: 'event', params: { threadId, event } })
    const prod = createProductionTurnRunner(runtime, emit)
    runTurn = prod.runTurn
    onPermissionRespond = prod.respondPermission
    onThreadStop = prod.disposeThread
    onSetPermissionMode = prod.setThreadPermissionMode
    onSeedHistory = prod.seedInitialMessages
    onResumeEngineSession = prod.resumeEngineSession
    onSetRecoveryFile = prod.setRecoveryFile
    onOpenSessionJournal = prod.openSessionJournal
    onBeginTurnPersistence = prod.beginTurnPersistence
    onRecordAssistantMessage = prod.recordAssistantMessage
    onFinalizeTurnPersistence = prod.finalizeTurnPersistence
    onGetInitialTokenUsage = prod.getThreadTokenUsageEvent
    onSetAppendSystemPrompt = prod.setAppendSystemPromptFile
    onSetIdentitySystemPrompt = prod.setIdentitySystemPromptFile
    onSetMaxTurns = prod.setMaxTurns
    onSetIntegrationDelegationPolicy = prod.setIntegrationDelegationPolicy
    // A2：thread/reloadCommands 复用 turn-runner 的 per-cwd 缓存（getCwdState 路由本 thread）；mcp/status 读 daemon 级 runtime.mcp。
    onReloadCommands = prod.reloadCommands
    onMcpStatus = prod.mcpStatus
    onMcpReconnect = prod.reconnectMcp
    // 会话净差异：服务挂到 turn runner 的 per-thread session（ask 注入 QueryEngine）。
    onSessionChangesBound = (threadId, service) => prod.setSessionChanges(threadId, service)
  }
  // A4：normalizerTickMs 从 env 读。生产默认 5000ms，与 SDK SubactivityTracker 默认
  // （subactivityTracker.ts:70 `opts.tickMs ?? 5000`）对齐——旧值 200ms 是与 SDK 漂移的 25× 高频 emit
  // （注释自称"与 SDK 一致"但实际不一致）。修后行为：VSCode（user 改设置）/ IntelliJ / VS / loom-cli 在无显式
  // 注入时都拿 5000ms 默认，跨宿主体感统一。env 注入仍可覆写：VSCode `loom.subactivityTickMs` 经
  // appServerOptionsFromConfig 注入 LOOM_APP_SERVER_SUBACTIVITY_TICK_MS 走 user-tunable 路径。
  //
  // env="0" 显式禁用 timer（测试用 / 关闭心跳）：不能用 `|| 5000` falsy 兜底（0 || 5000 = 5000 致使 0 失效）；
  // 区分"env 未设/非数字"（→ 默认 5000）与"env 显式 0"（→ 0 不起 timer）用 Number.isFinite 判别。
  const rawTickEnv = Number(process.env.LOOM_APP_SERVER_SUBACTIVITY_TICK_MS)
  const normalizerTickMs = Number.isFinite(rawTickEnv) ? Math.max(0, rawTickEnv) : 5000
  await runAppServerDispatch(io, runTurn, {
    ...(deps.options ?? {}),
    onPermissionRespond,
    onThreadStop,
    onSetPermissionMode,
    onSeedHistory,
    onResumeEngineSession,
    onSetRecoveryFile,
    onOpenSessionJournal,
    onBeginTurnPersistence,
    onRecordAssistantMessage,
    onFinalizeTurnPersistence,
    onGetInitialTokenUsage,
    onSetAppendSystemPrompt,
    onSetIdentitySystemPrompt,
    onSetMaxTurns,
    onSetIntegrationDelegationPolicy,
    onReloadCommands,
    onMcpStatus,
    onMcpReconnect,
    onSessionChangesBound,
    normalizerTickMs,
    // 会话净差异：生产工厂（configDir = 内核配置根）。dispatch 只在宿主声明
    // session-changes-v1 且 thread.start 带 sessionId 时调用。
    openSessionChanges: (input) =>
      openSessionChanges({ ...input, configDir: resolveSessionChangesConfigDir() }),
  })
}

let kernelTraceHooksInstalled = false

async function installKernelTraceHooksOnce(): Promise<void> {
  if (kernelTraceHooksInstalled) return
  kernelTraceHooksInstalled = true
  try {
    const traceableHttp = await import('../utils/traceableHttp.js')
    const { emitKernelTrace } = await import('../entrypoints/sdk/emitKernelTrace.js')
    traceableHttp.installTraceId()
    traceableHttp.setKernelTraceHook({ onTrace: emitKernelTrace })
    traceableHttp.installKernelTrace()
  } catch (err) {
    // 诊断采集不能影响 daemon 主链路（与 main.tsx 的 legacy 装载语义一致）：吞掉异常不重抛。
    // 但 installed flag 已置位、不会重试，一次失败即永久禁用本 daemon 的 kernel_trace 捕获，
    // 用户只会看到空的 network/trace 视图却无任何线索。故落一行 stderr 诊断（stdout 是 NDJSON
    // 协议通道，禁止写日志；stderr 经 SubprocessTransport logger 进宿主 "Loom" channel）。
    process.stderr.write(
      `[app-server] kernel trace hook install failed: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
}
