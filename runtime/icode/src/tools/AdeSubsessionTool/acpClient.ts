import { extractRawError, sanitizeLogMeta, type RawErrorDiagnostics } from '@loom/host-protocol'
import { parseAdeIntegrationSubsessionCapabilities, parseAdeSubagentCapabilities } from '@loom/acp-codec'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { acpLog } from '../../services/acp/acpLog.js'
import { AcpRpcCore, HEARTBEAT_FRAME, initializeParams } from '../../services/acp/socketRpc.js'
import { SubsessionActivityBudget } from '../../services/acp/subsessionActivityBudget.js'
import {
  createAdeTurnCollector,
  snapshotAdeTurnCollector,
  type AdeTurnCollector,
  type AdeTurnResult,
  type SubsessionActivity,
} from '../../services/acp/adeTurnCollector.js'
import { LOOM_SESSION_TYPE_A2A } from '../../services/loomSessionType.js'
import type { AdeSubsessionErrorCode, AdeSubsessionResult, InitializeGuard, InitializeGuardDiagnostics, InitializeGuardResult, SubsessionDelegation, SubsessionFailureStage, SubsessionIdentity, SubsessionRunMeta, TeardownOutcome } from './types.js'

export type { SubsessionActivity } from '../../services/acp/adeTurnCollector.js'

export type SubsessionInitializeObservation = {
  sessionId: string
  response: unknown
  protocolVersion: unknown
  dialect: 'v2' | 'ade' | 'mixed' | 'invalid'
  outcome: 'ok' | 'rejected'
  delegation: SubsessionDelegation
  delegationError?: string
  errorCode?: AdeSubsessionErrorCode
  errorReason?: string
  guardDiagnostics?: InitializeGuardDiagnostics
}

/** 每子会话活动事件上限（防洪水，超出静默丢弃并计数，spec §5.6） */
export const ACTIVITY_MAX = 200

export interface AcpSocket {
  send(data: string): void
  close(): void
}
export interface AcpSocketEvents {
  onMessage: (data: string) => void
  onClose: (code: number | null) => void
  onError: (err: Error) => void
}
export interface AcpSocketOpts {
  /** WS upgrade 请求头（loom-dev 实测：网关层拦无 Authorization 的升级请求回 401；
   *  ACP 应用层 authMethods=[] 无二次认证——鉴权在网关反代层） */
  headers?: Record<string, string>
}
export type AcpSocketFactory = (url: string, ev: AcpSocketEvents, opts?: AcpSocketOpts) => Promise<AcpSocket>

interface RunOpts {
  factory: AcpSocketFactory
  endpoint: string
  identity: SubsessionIdentity
  prompt: string
  title?: string
  processMode: string
  /** 预建会话 id（http 模式，2026-07-07 对照 feat/acp_lqs 改序）：ade 服务端 connect 必须带 session_id
   *  query、initialize 期 register 查库要求会话已存在 → REST create 在工具层先行，此处直传 id、跳过
   *  session/new。与 createViaSessionNew 二选一，两者都缺即配置错误（fail-closed 抛错，见装配处）。 */
  externalSessionId?: string
  /** acp 模式（无 externalSessionId）：走 ade session/new 建会话（顶层 snake_case，2026-07-21 实测契约 §1）。
   *  **不传 user_session_id**——2026-07-23 决策「平台会话 id 唯一来源是服务端」：adeworker
   *  `_handle_new_session` 对缺省 user_session_id 自动生成 `session_<12hex>`，建成后回写连接级
   *  session_id（acp_api.py `session_state["session_id"] = new_session_id`），后续帧的 sessionId
   *  与连接级绑定天然一致（服务端 `_validate_session_id` 逐帧校验的正是这个）。
   *  配套：connect URL **不拼 session_id query**（服务端仅对首帧 session/new 放行无 session_id 的连接）。 */
  createViaSessionNew?: boolean
  signal: AbortSignal
  /** 握手死线：覆盖 WS connect → 建会话 + initialize → prompt 发出这段（不含 prompt 之后的流式等待）。
   *  建会话与 initialize 的先后顺序按模式不同、非固定序（详见下方 sessionId 装配处的注释）：
   *  acp 模式（opts.createViaSessionNew）是 session/new 先、initialize 后；externalSessionId（REST 预建）
   *  会话已就绪，只发 initialize。 */
  connectTimeoutMs: number
  /** 活性 idle 超时：prompt 发出后，任何入站消息（帧 / response / heartbeat_ack）重置；彻底静默达此时长判死。 */
  idleTimeoutMs: number
  /** 绝对上限：runner 起算的墙钟兜底，兜「服务端一直有活性但永不收口」的病态；不被入站重置。 */
  absoluteTimeoutMs: number
  /** 心跳间隔：socket open 后周期发 {type:'heartbeat'}（保活服务端 receive + 提供活性信号）；0=关闭。 */
  heartbeatIntervalMs: number
  budgetChars: number
  /** 子会话活动可视化（spec §5.6）：thinking / 正文按消息边界聚合后 emit，tool_use / tool_result 即时 emit。
   *  回调异常被吞（不坏主流程）；超 ACTIVITY_MAX 停发。缺省不 emit（零行为变化）。 */
  onActivity?: (activity: SubsessionActivity) => void
  /** 追加在 text block 之后的 prompt ContentBlock（如 skill resource_link，spec 2026-07-07 §3.1）。
   *  缺省 = 单 text block（零行为变化）。调用方负责 block 合法性（构造走 skillLink.ts SSOT）。 */
  extraPromptBlocks?: unknown[]
  /** 端到端 trace 关联（adeworker acp_api._start_acp_span 逐帧提取 params._meta.traceId 绑定服务端
   *  perf/trace 上下文）：提供时注入全部出站帧 _meta；缺省不注入（帧形状零变化，wire-contract 基线不动）。 */
  traceId?: string
  /** 调用方业务元数据：仅附在 session/prompt，由 withTrace 最后合并 traceId。 */
  promptMeta?: Record<string, unknown>
  /** 仅 integration 入口配置；缺省保持原 session/new 与 prompt 帧。 */
  delegatedSubagent?: string
  /** 仅在 initialize 核验为 effective 后使用；降级保留 prompt。 */
  delegatedPrompt?: string
  /** 基础 dialect 校验通过后校验调用方所需的远端能力；失败时不发送 prompt。 */
  initializeGuard?: InitializeGuard
  /** initialize 响应诊断钩子；日志失败不得影响握手或业务结果。 */
  onInitializeResponse?: (observation: SubsessionInitializeObservation) => void
  /** WS upgrade 请求头（网关层 Bearer 鉴权，loom-dev 实测缺失回 401）；缺省不带（内网直连场景） */
  connectHeaders?: Record<string, string>
  /** 收尾时在 session/close 之后追加 session/delete，回收服务端会话记录（messages + session + checkpoint）。
   *  服务端 session/close 与 session/cancel 共用 _handle_cancel（只取消 agent 任务、不删会话），故需显式删。
   *  仅 ask_knowledge_base 这类「一问一会话、记录对用户无价值」的链路开；通用 ade_subsession 会话对用户
   *  可见（ADE 会话列表），删掉是数据损失。缺省 false = 零行为变化（守 wire-contract 默认帧序）。
   *  spec: docs/specs/2026-07-09-subsession-delete-on-close-design.md */
  deleteOnClose?: boolean
}

class JsonRpcError extends Error {
  constructor(
    public rpcCode: number | undefined,
    msg: string,
    public rpcData?: unknown,
  ) {
    super(msg)
    this.name = 'JsonRpcError'
  }
}
class ProtocolError extends Error {}
class InitializeGuardError extends Error {
  constructor(public readonly guardResult: Exclude<InitializeGuardResult, { ok: true }>) {
    super(guardResult.message)
  }
}

/** ade 服务端 connect 端点的 query：已有平台会话 id 时必带 session_id（否则除 session/new 外的首帧
 *  被 close 1000），user_id 可选。sessionId 传空串 = 尚无会话（acp 模式先 session/new 由服务端建、
 *  服务端建成后回写连接级 session_id），此时**不拼** session_id key——服务端 `query_params.get` 取到
 *  空串同样落 falsy 分支，但不拼更贴合语义、也不会在服务端日志里留下一个空 id。
 *  encodeURIComponent 防注入；已有 query 的 endpoint 用 & 续接。 */
export function buildConnectUrl(endpoint: string, sessionId: string, userId: string): string {
  const sep = endpoint.includes('?') ? '&' : '?'
  const userPart = userId ? `user_id=${encodeURIComponent(userId)}` : ''
  if (!sessionId) return userPart ? `${endpoint}${sep}${userPart}` : endpoint
  return `${endpoint}${sep}session_id=${encodeURIComponent(sessionId)}${userPart ? `&${userPart}` : ''}`
}
class AbortErr extends Error {
  constructor() {
    super('aborted')
  }
}
type TimeoutPhase = 'connect' | 'idle' | 'absolute'
class TimeoutErr extends Error {
  constructor(public phase: TimeoutPhase = 'idle') {
    super(`timeout:${phase}`)
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, phase: TimeoutPhase = 'idle'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutErr(phase)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

function mapError(err: unknown): AdeSubsessionResult['error'] {
  if (err instanceof AbortErr) return { code: 'cancelled', message: 'cancelled', retryable: false }
  if (err instanceof TimeoutErr) return { code: 'timeout', message: `timeout:${err.phase}`, retryable: true }
  if (err instanceof InitializeGuardError) return { code: err.guardResult.code, message: err.guardResult.message.slice(0, 200), retryable: false }
  if (err instanceof ProtocolError) return { code: 'protocol_error', message: err.message.slice(0, 200), retryable: false }
  if (err instanceof JsonRpcError) return { code: 'backend_error', message: err.message.slice(0, 200), retryable: false }
  return { code: 'unavailable', message: (err instanceof Error ? err.message : String(err)).slice(0, 200), retryable: true }
}

export async function runAcpSubsession(opts: RunOpts): Promise<{ result: AdeSubsessionResult; meta: SubsessionRunMeta }> {
  const { factory, endpoint, identity, prompt, title, processMode, externalSessionId, signal, connectTimeoutMs, idleTimeoutMs, absoluteTimeoutMs, heartbeatIntervalMs, budgetChars } = opts
  // 远端 ACP sessionId 不参与日志路由；在 socket 回调丢失 ALS 或 thread 拆除前固定宿主归属。
  const hostSessionId = resolveHostSessionId()

  // 超时模型（活性优先，替代旧「全程平铺死线」）：
  //  - 握手期（connect → initialize → session/new → prompt 发出）用 connect 死线 ∩ 绝对上限，服务端不理即快速失败
  //  - prompt 发出后进流式期：idle 计时器，任何入站消息（帧/response/heartbeat_ack）重置，彻底静默才判死
  //  - 绝对上限贯穿全程，兜「一直有活性但永不收口」的病态
  const startedAt = Date.now()
  const absoluteDeadlineAt = startedAt + absoluteTimeoutMs
  const connectDeadlineAt = startedAt + connectTimeoutMs
  // 握手期有效剩余 = min(connect, absolute) - now；withConnect 供 connect / initialize / session/new 用
  const withConnect = <T,>(p: Promise<T>): Promise<T> =>
    withTimeout(p, Math.max(1, Math.min(connectDeadlineAt, absoluteDeadlineAt) - Date.now()), 'connect')

  let socket: AcpSocket | undefined
  /** factory 原始 promise：withConnect 超时判负后仍保留引用，供 finally 兜底关闭晚到 resolve 的孤儿 socket */
  let socketPromise: Promise<AcpSocket> | undefined
  /** onClose 已触发（服务端/网络断连）：finally 阶段跳过向死连接发 session/close，防止空等满 2s 小超时 */
  let socketClosed = false
  /** ACP JSON-RPC 协议机械（pending 分发 / heartbeat_ack / -32601 / 帧构造 / batch 展开）——协议面
   *  SSOT 在 services/acp/socketRpc.ts；本函数只留一次性会话生命周期策略（idle/absolute/teardown）。
   *  onActivity = 「合法进度帧才续命」口径（响应 / 服务端 request / heartbeat_ack）；本会话 update
   *  的活性在 handleNotification 内自行 resetIdle（外来会话帧不续命，review #2）。 */
  const rpc = new AcpRpcCore({
    sendToLive: (d) => socket!.send(d),
    onFrame: (msg) => handleFrameSynchronously(msg),
    onActivity: () => resetIdle(),
    onNotification: (msg) => handleNotification(msg),
    mapRpcError: (e) => new JsonRpcError(e.code, String(e.message ?? 'jsonrpc error'), e.data),
    mapOutboundParams: (p) => withTrace(p),
    onRequestEnd: (info) => {
      if (info.status === 'error' || info.status === 'rejected') {
        acpLog(
          'acp_rpc_request_end',
          {
            channel: 'subsession',
            sessionId: sessionIdRef.value || externalSessionId || null,
            traceId: info.traceId ?? opts.traceId ?? null,
            rpcId: info.id,
            method: info.method ?? null,
            durationMs: info.durationMs ?? null,
            status: info.status,
            ...(info.rpcCode !== undefined ? { rpcCode: info.rpcCode } : {}),
            ...(info.error !== undefined ? { rawError: extractRawError(info.error) } : {}),
          },
          { level: 'warn', sessionId: hostSessionId },
        )
      }
    },
  })
  let collector: AdeTurnCollector | undefined
  let turnResult: AdeTurnResult | undefined
  let activePromptId: number | undefined
  /** collector 建立前收到的 session/update 与旧 sessionIdRef 为空口径一致，均计为外来帧。 */
  let preCollectorForeignFrames = 0
  let idleResets = 0
  let heartbeatsSent = 0
  const updateKindCounts: Record<string, number> = {}
  const sessionIdRef = { value: '' as string }
  const activityBudget = new SubsessionActivityBudget({ maxActivities: ACTIVITY_MAX })
  let currentStage: SubsessionFailureStage = 'connect'
  let delegation: SubsessionDelegation = 'off'
  let delegationError: string | undefined
  /** buildMeta() 产出的对象引用：finally 里的收尾结果回填到它（return 值持有同一引用，且 finally 有
   *  await → 调用方看到的是回填后的值）。⚠️ 回填依赖 finally 在 promise settle 前完成，别把收尾改成
   *  fire-and-forget，否则 closeOutcome/deleteOutcome 会读到 undefined。 */
  let metaOut: SubsessionRunMeta | undefined
  /** 唯一构造点：try / catch 两条 return 路径共用，新增计数器只改这一处 */
  function buildMeta(
    timeoutPhase?: 'connect' | 'idle' | 'absolute',
    failureStage?: SubsessionFailureStage,
    rpcCode?: number,
    rpcData?: unknown,
    rawError?: RawErrorDiagnostics,
  ): SubsessionRunMeta {
    const snapshot = collector ? snapshotAdeTurnCollector(collector) : undefined
    metaOut = {
      delegation,
      ...(delegationError ? { delegationError } : {}),
      updateFrames: snapshot?.updateFrames ?? 0,
      unknownUpdates: snapshot?.unknownUpdates ?? 0,
      activityDropped: activityBudget.droppedCount,
      foreignFrames: preCollectorForeignFrames + (snapshot?.foreignFrames ?? 0),
      idleResets,
      heartbeatsSent,
      timeoutPhase,
      ...(failureStage ? { failureStage } : {}),
      ...(rpcCode !== undefined ? { rpcCode } : {}),
      ...(rpcData !== undefined ? { rpcData: sanitizeLogMeta(rpcData) } : {}),
      ...(rawError ? { rawError } : {}),
      ...(Object.keys(updateKindCounts).length > 0 ? { updateKindCounts: { ...updateKindCounts } } : {}),
    }
    return metaOut
  }

  // 活性/绝对/心跳计时器（armIdle/absolute 在 done 定义后挂，resetIdle 只在已 arm 时重置——握手期为 no-op）
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let absoluteTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null

  let settled = false
  const raw = { resolve: () => {}, reject: (_e: Error) => {} }
  const idlePromise = new Promise<void>((res, rej) => {
    raw.resolve = res
    raw.reject = rej
  })
  // 吞未被 await 的拒绝（如 initialize 阶段就 throw 时，finally 的 socket.close → onClose 会 reject idlePromise）；
  // 真正 await 该 promise 的路径仍能看到拒绝（await 直接读原 promise 状态）。
  void idlePromise.catch(() => {})
  const done = {
    resolve: () => {
      if (settled) return
      settled = true
      raw.resolve()
    },
    reject: (e: Error) => {
      if (settled) return
      settled = true
      collector?.cancel(e)
      raw.reject(e)
    },
  }

  function clearTimers() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    if (absoluteTimer) { clearTimeout(absoluteTimer); absoluteTimer = null }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null }
  }
  /** 进流式期时起活性计时器（prompt 发出后调）：静默达 idleTimeoutMs → 判死（reject done，phase=idle）。 */
  function armIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => done.reject(new TimeoutErr('idle')), idleTimeoutMs)
  }
  /** 任何入站消息调用：已 arm（流式期）才重置——握手期 idleTimer 为 null，此处 no-op。 */
  function resetIdle() {
    if (idleTimer) { idleResets++; armIdle() }
  }

  // ── 子会话活动可视化（spec §5.6）──────────────────────────────────
  function emitActivity(a: SubsessionActivity) {
    if (!opts.onActivity) return
    deliverActivities(activityBudget.push(a))
  }

  function deliverActivities(activities: SubsessionActivity[]) {
    for (const activity of activities) {
      try {
        opts.onActivity?.(activity)
      } catch {
        /* 可视化失败不改变实际调用结果。 */
      }
    }
  }

  function finishActivities() {
    if (opts.onActivity) deliverActivities(activityBudget.finish())
  }

  function startCollector(sessionId: string) {
    collector = createAdeTurnCollector({
      sessionId,
      budgetChars,
      onActivity: emitActivity,
      onProgressFrame: resetIdle,
    })
    collector.waitForTerminal().then(
      (result) => {
        turnResult = result
        done.resolve()
      },
      (error: Error) => done.reject(error),
    )
  }

  /** collector 的 Promise 回调必进 microtask；连接若在 idle 后同步 close，必须在当前调用栈先让终态胜出。 */
  function settleCollectorTerminalSynchronously() {
    if (!collector) return
    const snapshot = snapshotAdeTurnCollector(collector)
    if (snapshot.settlement !== 'resolved') return
    turnResult = { content: snapshot.content, stopReason: snapshot.stopReason, truncated: snapshot.truncated }
    done.resolve()
  }

  /** prompt response 与 socket close 可能在同一调用栈到达；在 pending Promise
   *  的 microtask 前同步消费 stopReason，避免健康终态被 close 覆盖为 unavailable。 */
  function handleFrameSynchronously(msg: Record<string, unknown>) {
    if (activePromptId === undefined || msg.id !== activePromptId) return
    if (msg.error && typeof msg.error === 'object') {
      const error = msg.error as Record<string, unknown>
      done.reject(
        new JsonRpcError(
          typeof error.code === 'number' ? error.code : undefined,
          String(error.message ?? 'jsonrpc error'),
          error.data,
        ),
      )
      return
    }
    if (msg.result === undefined) return
    collector?.handlePromptResult(msg.result)
    settleCollectorTerminalSynchronously()
  }

  /** rpc core 分派后的 method 通知（响应 / heartbeat_ack / -32601 已在 core 处理；core 的活性
   *  口径见 rpc hooks 注释）。畸形帧（parse 失败）与外来会话帧（sessionId 不匹配）不算进度/
   *  活性，不重置 idle —— 让 idle 真正探测「无进度」而非「无字节」（review #2）。 */
  function handleNotification(msg: any) {
    if (msg.method === 'session/update') {
      const updateKind =
        msg.params?.update &&
        typeof msg.params.update === 'object' &&
        typeof msg.params.update.sessionUpdate === 'string'
          ? (msg.params.update.sessionUpdate as string)
          : 'unknown'
      updateKindCounts[updateKind] = (updateKindCounts[updateKind] ?? 0) + 1
      if (collector) {
        collector.handleSessionUpdate(msg.params)
        settleCollectorTerminalSynchronously()
      } else preCollectorForeignFrames++
    }
  }

  /** traceId 注入（缺省 no-op）：合并进 params._meta，不覆盖既有扩展键（如 session/new 的 aicoda.tech） */
  function withTrace(params: unknown): unknown {
    if (!opts.traceId || params === null || typeof params !== 'object') return params
    const p = params as Record<string, unknown>
    const meta = p._meta !== null && typeof p._meta === 'object' ? (p._meta as Record<string, unknown>) : {}
    return { ...p, _meta: { ...meta, traceId: opts.traceId } }
  }

  // 裸 request：返回 pending 响应 promise，不自带超时。握手期调用点套 withConnect；
  // prompt 的响应归 idle/absolute 计时器管（见下），不套 withConnect。
  // withTrace 注入统一走 rpc 的 mapOutboundParams（teardown 帧与普通帧不漂移）。
  //
  // send 同步抛（socket 已断）必须回滚 pending 并把错误经**返回的 promise** 交给调用方：
  // 若让 request() 同步 throw，调用方拿到的是异常、而不是那个已注册的 promise —— 它无人持有、
  // 无 rejection handler，随后 failPending() 拒绝它就成了未处理拒绝，pending map 也残留。
  function request(method: string, params: unknown): Promise<unknown> {
    const id = rpc.nextId()
    const p = rpc.register(id)
    try {
      socket!.send(rpc.requestFrame(id, method, params))
    } catch (e) {
      rpc.rejectPending(id, e instanceof Error ? e : new Error(String(e)))
    }
    return p
  }
  function notify(method: string, params: unknown) {
    socket!.send(rpc.notifyFrame(method, params))
  }

  const onAbort = () => {
    try {
      if (sessionIdRef.value) notify('session/cancel', { sessionId: sessionIdRef.value })
    } catch {
      /* ignore */
    }
    rpc.failPending(new AbortErr())
    done.reject(new AbortErr())
  }

  try {
    // abort 必须在 connect **之前**就生效：WS 握手卡住时（服务端不理 / 网络黑洞）用户点停止，
    // 若 listener 等到 await 之后才挂，取消信号整整 connectTimeoutMs（默认 30s）无人接收 ——
    // UI 一直显示"生成中"，最终还错报成 timeout 而不是 cancelled。
    if (signal.aborted) throw new AbortErr() // 已取消：不必再建连接
    signal.addEventListener('abort', onAbort, { once: true })
    const abortDuringConnect = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new AbortErr()), { once: true })
    })
    socketPromise = factory(
      endpoint,
      {
        onMessage: (d) => rpc.handleFrame(d),
        onClose: (code) => {
          socketClosed = true
          const closeErr = Object.assign(new Error('socket closed before idle'), {
            ...(code !== null ? { closeCode: code } : {}),
          })
          rpc.failPending(closeErr)
          done.reject(closeErr)
        },
        onError: (e) => {
          // 对称 onClose：置 socketClosed，finally 不再对死连接发 session/close 空等 2s（review #4）
          socketClosed = true
          rpc.failPending(e)
          done.reject(e)
        },
      },
      opts.connectHeaders ? { headers: opts.connectHeaders } : undefined,
    )
    // race 而非只等 socketPromise：晚到 resolve 的 socket 由 finally 的 `!socket && socketPromise`
    // 兜底 close（与 connect 超时判负同一条孤儿回收路径）
    socket = await withConnect(Promise.race([socketPromise, abortDuringConnect]))

    // 绝对上限（流式期兜底，贯穿到 settle）：一直有活性但永不收口的病态也 10min 收口
    absoluteTimer = setTimeout(() => done.reject(new TimeoutErr('absolute')), Math.max(1, absoluteDeadlineAt - Date.now()))

    // initialize（fail-closed 双方言校验，按方言分支各自 strict——review P1 防交叉放行）：
    // v2 草案 = { protocolVersion: 2, capabilities: { session } }，version 必须 ===2（与主链路
    // acpSession/codec 同标准）；ade 服务端 = { protocolVersion(echo 客户端值或硬编码 1),
    // agentCapabilities: {...} }，version 接受 1|2。形状与 version 交叉（如 v2 形状回 1、任意数字）仍拒。
    // _meta.serviceMode：ade 必填（缺失 -32602 "Service mode not specified"），loom 场景恒 Agent；
    // withTrace 会把 traceId merge 进同一 _meta，两键共存。
    // 提为函数：握手顺序按方言分支不同（见下方建会话注释），initialize 调用点不再固定在前。
    const runInitialize = async (sessionId: string): Promise<void> => {
      currentStage = 'initialize'
      const initRes: any = await withConnect(request('initialize', initializeParams('Agent', 'loom-icode', { sessionId })))
      const version = initRes?.protocolVersion
      const v2Caps = initRes?.capabilities?.session
      const adeCaps = initRes?.agentCapabilities
      const v2Ok = version === 2 && typeof v2Caps === 'object' && v2Caps !== null
      const adeOk = (version === 1 || version === 2) && typeof adeCaps === 'object' && adeCaps !== null
      const dialect: SubsessionInitializeObservation['dialect'] =
        v2Ok && adeOk ? 'mixed' : v2Ok ? 'v2' : adeOk ? 'ade' : 'invalid'
      const observe = (
        outcome: SubsessionInitializeObservation['outcome'],
        errorCode?: AdeSubsessionErrorCode,
        errorReason?: string,
        guardDiagnostics?: InitializeGuardDiagnostics,
      ) => {
        try {
          opts.onInitializeResponse?.({
            sessionId,
            response: initRes,
            protocolVersion: version,
            dialect,
            outcome,
            delegation,
            ...(delegationError ? { delegationError } : {}),
            ...(errorCode ? { errorCode } : {}),
            ...(errorReason ? { errorReason } : {}),
            ...(guardDiagnostics ? { guardDiagnostics } : {}),
          })
        } catch {
          /* 诊断副作用 fail-safe：不得改变 initialize 结果 */
        }
      }
      if (!v2Ok && !adeOk) {
        const reason = 'initialize response failed validation (v2: version===2+capabilities.session / ade: version 1|2+agentCapabilities)'
        observe('rejected', 'protocol_error', reason)
        throw new ProtocolError(reason)
      }
      currentStage = 'initialize_guard'
      const guarded = opts.initializeGuard?.(initRes)
      if (guarded && !guarded.ok) {
        observe('rejected', guarded.code, guarded.message, guarded.diagnostics)
        throw new InitializeGuardError(guarded)
      }
      if (opts.delegatedSubagent) {
        const parsed = parseAdeSubagentCapabilities(adeCaps)
        const policy = parseAdeIntegrationSubsessionCapabilities(adeCaps)
        if (parsed.status === 'unsupported_engine') {
          delegation = 'unsupported_engine'
        } else if (parsed.status === 'invalid') {
          delegation = 'fallback_not_listed'
          delegationError = parsed.reason
        } else if (!parsed.names.includes(opts.delegatedSubagent)) {
          delegation = 'fallback_not_listed'
        } else if (policy.status !== 'supported') {
          delegation = 'unsupported_policy'
          if (policy.status === 'invalid') delegationError = policy.reason
        } else {
          currentStage = 'delegation_update'
          // 两种路径都在安全策略核验后才设置委派，旧服务端保持多 Agent。
          sessionIdRef.value = sessionId
          try {
            await withConnect(request('session/update', {
              sessionId,
              update: {
                sessionUpdate: 'delegated_subagent_update',
                delegatedSubagent: opts.delegatedSubagent,
              },
            }))
            delegation = 'effective'
          } catch (error) {
            delegation = 'update_failed'
            delegationError = error instanceof Error ? error.message : String(error)
            // 旧服务端拒绝委派更新可降级；取消、断连与握手超时不能继续发 prompt。
            if (!(error instanceof JsonRpcError) || signal.aborted || socketClosed) {
              const mapped = mapError(error)
              observe('rejected', mapped.code, mapped.message, guarded?.diagnostics)
              throw error
            }
          }
        }
      }
      observe('ok', undefined, undefined, guarded?.diagnostics)
    }

    // 建会话两条路，必落其一（工具层 AdeSubsessionTool 按 createMode 二选一注入）：
    //   http 模式 → externalSessionId：REST /session/create 已预建，id 由服务端生成，此处直用、不发 session/new
    //   acp 模式  → createViaSessionNew：发 ade session/new **不带 user_session_id**，会话 id 由服务端
    //               生成并从响应取回（2026-07-23 决策「平台会话 id 唯一来源是服务端」）
    // 两者都缺 = 调用方装配错误，fail-closed 抛可解释错误（曾有第三条「v2 草案 `_meta` 形状」分支，
    // 服务端从未实现该形状、生产不可达，2026-07-27 删除）。
    //
    // 握手顺序按模式分叉（2026-07-21 实测契约「握手顺序（关键：与 v2 相反）」，Task 14 真机 smoke
    // 复核补丁）：ade 服务端 initialize 内部 get_session_by_user_sid(连接级 session_id) 要求会话
    // 已存在，acp 模式此刻会话还不存在 → 必须 session/new 先、initialize 后（服务端也仅对首帧
    // session/new 放行无 session_id 的连接，见 acp_api.py `if not user_session_id and method !=
    // "session/new"`），否则 initialize 必回 -32602 "Session <id> not found"（真机实测复现）。
    // externalSessionId 路径会话在 initialize 前已就绪，initialize 仍先发、顺序不变。
    let sessionId: string
    if (opts.createViaSessionNew) {
      currentStage = 'session_new'
      // ade_role / process_mode 空值服务端各回 -32603（"ADE role 未注册" / "not a valid ProcessMode"），
      // 报错本身可解释但要多打一个握手往返；process_mode 在此兜底 default，ade_role 缺失是配置问题、
      // fail-closed 在发帧前拒绝（不把空值发给服务端）。
      if (!identity.ade_role) throw new ProtocolError('session/new missing identity.ade_role (LOOM_ADE_ROLE not configured)')
      const newRes: any = await withConnect(request('session/new', {
        workspace_id: identity.workspace_id,
        // user_id：会话归属字段，与 REST 路 httpCreate payload 同口径；connect query 同源 identity.user_id。
        // 客户端先行（服务端现仍按 workspace_metadata.user_id 归属，改造同步进行中）。未注入
        // ICODE_USER_ID 时整键省略——与上面 ade_role 一样，不把空值发给服务端。
        ...(identity.user_id ? { user_id: identity.user_id } : {}),
        ade_id: identity.ade_id,
        ade_role: identity.ade_role,
        project_id: identity.project_id,
        client_type: 'app',
        process_mode: processMode || 'default',
        // session_type=A2A(2)（2026-07-24 决策）：子会话是 agent 自建会话，与主 agent 的用户对话
        //（CHAT=0，LLM 隧道 / 宿主主会话）分开归类；REST 路 httpCreate 同口径。
        session_type: LOOM_SESSION_TYPE_A2A,
        title: title ?? '',
      }))
      // 响应里的 sessionId 就是会话身份：服务端建会话时同步回写了连接级 session_id，后续所有帧
      // （initialize / prompt / cancel / close / delete）与入站 session/update 都按它对齐，
      // 客户端不再自造 id，也就没有"回显不一致"这个分支需要处置。
      if (typeof newRes?.sessionId !== 'string' || !newRes.sessionId) throw new ProtocolError('session/new missing sessionId')
      sessionId = newRes.sessionId
      sessionIdRef.value = sessionId
      startCollector(sessionId)
      await runInitialize(sessionId)
    } else {
      // 缺 externalSessionId 即装配错误：会话既没预建、也没让本函数去建，继续跑只会让
      // sessionIdRef.value 恒空 —— 入站帧全被当外来会话丢弃（`sid !== sessionIdRef.value`）、
      // teardown 也因 `if (sessionIdRef.value)` 整段跳过，表现为子会话静默挂到超时。
      if (!externalSessionId) {
        currentStage = 'configuration'
        throw new ProtocolError('runAcpSubsession needs externalSessionId (http 预建) or createViaSessionNew (acp 模式)')
      }
      await runInitialize(externalSessionId)
      sessionId = externalSessionId
      sessionIdRef.value = sessionId
      startCollector(sessionId)
    }

    // 握手 ACK 与取消/断连可在同轮入站回调发生，不能在 await 恢复后抢发新任务。
    if (signal.aborted) throw new AbortErr()
    if (settled) await idlePromise

    // 进流式期：发 prompt 前 arm idle（此后任何入站消息重置 idle）。prompt 的响应归 idle/absolute
    // 计时器管、不套 connect 死线——ade 模式响应在整轮 agent turn 完成后才回、可远超握手期。
    // text 恒在首位，extraPromptBlocks（如 skill resource_link）追加其后。
    // 终态双方言（2026-07-07 对照 feat/acp_lqs）：
    // - ade：prompt response 带 { stopReason } → collector 以响应为终态
    // - v2：prompt response 仅空 ACK → collector 继续等 state_update(idle)
    currentStage = 'prompt'
    armIdle()
    // 心跳：握手完成、进流式期后才起（review #5）—— 避免慢握手时在 initialize 前插入非 JSON-RPC 帧
    // 惊扰严格服务端。周期发 {type:'heartbeat'}：服务端回 heartbeat_ack 续本端 idle，且每发一次重置
    // 服务端 receive 静默超时（撑 >360s 长 turn）。0 = 关闭。
    if (heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (settled) return
        try {
          socket!.send(HEARTBEAT_FRAME)
          heartbeatsSent++
        } catch {
          /* 连接已断：onClose/onError 会走既有 failPending，这里静默 */
        }
      }, heartbeatIntervalMs)
    }
    const promptId = rpc.nextId()
    activePromptId = promptId
    rpc.register(promptId).then(
      (res: any) => {
        collector!.handlePromptResult(res)
        settleCollectorTerminalSynchronously()
      },
      (e: Error) => done.reject(e),
    )
    socket!.send(rpc.requestFrame(promptId, 'session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: delegation === 'effective' ? opts.delegatedPrompt ?? prompt : prompt }, ...(opts.extraPromptBlocks ?? [])],
      ...(opts.promptMeta ? { _meta: opts.promptMeta } : {}),
    }))
    // 单一等待点：done 在终态 resolve；在 idle/absolute/断连/abort reject。
    await idlePromise

    const completed = turnResult ?? snapshotAdeTurnCollector(collector!)
    finishActivities()
    return {
      result: {
        user_session_id: sessionId,
        content: completed.content,
        stop_reason: completed.stopReason,
        truncated: completed.truncated,
        ...(completed.stopReason === 'cancelled' ? {
          error: { code: 'cancelled' as const, message: 'remote subsession cancelled', retryable: false },
        } : {}),
      },
      meta: buildMeta(),
    }
  } catch (err) {
    // signal 已 abort 时错误恒归 cancelled：防止 abort 与 createExternalSession（或其他回调）抛出的
    // 业务错误竞态时，被误归类成 backend_error/unavailable 等非取消语义（用户视角这就是一次取消）。
    if (signal.aborted) err = new AbortErr()
    const timeoutPhase = err instanceof TimeoutErr ? err.phase : undefined
    const partial = collector ? snapshotAdeTurnCollector(collector) : { content: '', truncated: false }
    finishActivities()
    return {
      result: {
        content: partial.content,
        truncated: partial.truncated,
        user_session_id: sessionIdRef.value || undefined,
        error: mapError(err),
      },
      meta: buildMeta(
        timeoutPhase,
        currentStage,
        err instanceof JsonRpcError ? err.rpcCode : undefined,
        err instanceof JsonRpcError ? err.rpcData : undefined,
        extractRawError(err),
      ),
    }
  } finally {
    activePromptId = undefined
    clearTimers()
    signal.removeEventListener('abort', onAbort)
    // 收尾 request 型帧（session/close、session/delete）：发帧并返回 ack promise（独立 2s 小超时
    // best-effort，不占已耗尽的全程 deadline）。未实现/-32601/超时/连接已断一律静默降级。
    const sendTeardown = (method: string, sessionId: string): { ack: Promise<TeardownOutcome>; sent: boolean } => {
      const id = rpc.nextId()
      const p = rpc.register(id)
      // 先挂 handler 再 send：若 send 同步抛出（连接已断），p 的 rejection handler 已就位，
      // 后续 failPending() 兜底 reject 该 pending entry 时不会冒出未处理拒绝
      const ack: Promise<TeardownOutcome> = withTimeout(p, 2_000).then(
        () => 'ok',
        () => 'failed',
      )
      try {
        socket!.send(rpc.requestFrame(id, method, { sessionId }))
      } catch {
        // 与 request() 同口径回滚。这里 ack 已挂 rejection handler（不会未处理拒绝），但 pending
        // 条目仍要删（discard 不 reject）：否则它一直残留到 finally 的 failPending 才被清，且会被那次遍历无谓地 reject
        rpc.discard(id)
        // sent=false 让调用方区分「帧未发出」与「已发未 ack」——close 的 not-awaited 捷径依赖前者（review P2）
        return { ack: Promise.resolve('failed'), sent: false }
      }
      return { ack, sent: true }
    }

    // 两帧背靠背发出、中间不 await：服务端 WS 循环顺序处理帧（`await _handle_X(...)` 完成才读下一帧），
    // 所以 close-before-delete 的次序由「发送顺序」保证，与 ack 无关。
    // ⚠️ 这个次序**不**消除服务端的写库竞态：_handle_cancel 只调 task.cancel() 不 await 任务收敛
    // （adeworker ade_executor.py），delete 的硬删仍可能与在途 append_message 交错。次序只保证
    // 「取消已发起」先于「硬删」，别把它当成竞态防线。
    // delete 的 sessionId 比 close 宽一档：REST 预建成功但 initialize 失败时 sessionIdRef 为空，而 socket
    // 仍活着、预建会话已落库，必须清理（服务端 _handle_delete_session 取连接级 user_session_id，不读
    // params.sessionId，连接绑在预建 id 上即删对）。
    const socketAlive = !!socket && !socketClosed
    const deleteSessionId = sessionIdRef.value || externalSessionId || ''
    const closeTd = socketAlive && sessionIdRef.value ? sendTeardown('session/close', sessionIdRef.value) : undefined
    // fail-safe（非 fail-closed）：清理不是安全边界，失败只落 meta 进日志，不污染已拿到的检索结果
    const deleteTd = socketAlive && opts.deleteOnClose && deleteSessionId ? sendTeardown('session/delete', deleteSessionId) : undefined

    // 「压根没发」的三种成因分开记，便于排查服务端会话泄漏
    const skipReason = (enabled: boolean, sessionId: string): TeardownOutcome =>
      !enabled ? 'disabled' : !sessionId ? 'no-session' : 'socket-dead'
    // close 的 send 同步抛（sent=false，帧未发出）如实记 failed，不凭 promise 存在冒充 not-awaited（review P2）
    let closeOutcome: TeardownOutcome = closeTd ? (closeTd.sent ? 'not-awaited' : 'failed') : skipReason(true, sessionIdRef.value)
    let deleteOutcome: TeardownOutcome = deleteTd ? 'failed' : skipReason(!!opts.deleteOnClose, deleteSessionId)

    if (deleteTd) {
      // 只等 delete 的 ack：它回来就证明同一连接上**先发**且成功发出的 close 已被服务端顺序处理完，
      // 无需再等 close 的 ack —— 真实 adeworker 把 close 当 notification 从不应答（_handle_cancel 无
      // _send_ws），等它必然白吃满 2s。closeTd.ack 的 rejection handler 已挂（不会 unhandled），其
      // pending 由随后 socket.close() → onClose → failPending 清掉。
      deleteOutcome = await deleteTd.ack
    } else if (closeTd) {
      // 无 delete（通用 ade_subsession）：仍 await close 的 ack，保持旧行为 —— 确保 close 帧在
      // socket.close() 之前完成一次往返，不依赖 WS 实现的 flush 语义。
      closeOutcome = await closeTd.ack
    }
    if (metaOut) {
      metaOut.closeOutcome = closeOutcome
      metaOut.deleteOutcome = deleteOutcome
      metaOut.cleanupVerification = !opts.deleteOnClose ? 'not_requested'
        : deleteOutcome === 'ok' ? 'acknowledged' : 'unconfirmed'
    }

    try {
      socket?.close()
    } catch {
      /* ignore */
    }
    // socket 未建立（connect 超时判负出局）但 factory promise 仍可能晚到 resolve：
    // 挂兜底 close，防孤儿 socket 泄漏（factory 真失败时该 promise 已在 withTimeout 内部 reject，此处 no-op）
    if (!socket && socketPromise) {
      socketPromise
        .then((s) => {
          try {
            s.close()
          } catch {
            /* ignore */
          }
        })
        .catch(() => {
          /* 已在 withTimeout 内部处理过，这里只是避免自身 .then 派生 promise 的 unhandled rejection */
        })
    }
  }
}
