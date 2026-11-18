import type { RawErrorDiagnostics } from '@loom/host-protocol'

export type AdeSubsessionErrorCode =
  | 'unavailable' // env/凭证缺失、WS 连不上、REST 前置缺失
  | 'timeout' // 45s 硬超时（单次运行不内层重试，retryable:true 交给模型侧重调）
  | 'protocol_error' // initialize 校验失败 / malformed 帧
  | 'backend_error' // REST 业务失败信封 / JSON-RPC error
  | 'cancelled' // abort 触发

export interface AdeSubsessionError {
  code: AdeSubsessionErrorCode
  message: string
  retryable: boolean
}

export interface AdeSubsessionResult {
  /** http 模式 = REST session/create 返回；acp 模式 = ACP sessionId（spec §9 ⑤） */
  user_session_id?: string
  /** agent_message(_chunk) 按 messageId 累积拼接的正文（预算截断后） */
  content: string
  /** state_update(idle) 携带的 stopReason */
  stop_reason?: string
  truncated: boolean
  error?: AdeSubsessionError
}

export type InitializeGuardDiagnostics = {
  validCount: number
  droppedCount: number
  droppedIssues: ReadonlyArray<{
    index: number
    name: string | null
    reason: string
  }>
  targetPresent: boolean
}

export type InitializeGuardResult =
  | { ok: true; diagnostics?: InitializeGuardDiagnostics }
  | {
      ok: false
      code: 'unavailable' | 'protocol_error'
      message: string
      diagnostics?: InitializeGuardDiagnostics
    }

/** initialize 完成基础 dialect 校验后执行的调用方能力校验。 */
export type InitializeGuard = (response: unknown) => InitializeGuardResult

/** 从 env 解析出的子会话身份（进 REST payload / ACP session/new _meta） */
export interface SubsessionIdentity {
  user_id: string
  ade_id: string
  workspace_id: string
  ade_role: string
  /** 当前 ADE 绑定项目（LOOM_PROJECT_ID）；未绑项目 / 老宿主缺省空串照发，
   *  服务端字段可选（spec 2026-07-10-subsession-project-id §D2） */
  project_id: string
}

/** 从 env 解析出的运行时配置 */
export interface SubsessionEnv {
  endpoint: string // LOOM_ACP_SUBSESSION_ENDPOINT（wss/ws）
  createMode: 'http' | 'acp' // LOOM_SUBSESSION_CREATE_MODE（仅显式 http 走 HTTP，其余→acp）
  serverUrl: string // LOOM_SERVER_URL（http 模式 REST base）
  adeResourceId: string // LOOM_ADE_RESOURCE_ID（http 模式 REST 路径段）
  bearer: string // 从 LOOM_API_CUSTOM_HEADERS 解析（http 模式用）
  identity: SubsessionIdentity
}

/** 收尾帧（session/close、session/delete）的结果，只进日志 metadata（spec 2026-07-09 §3.5，fail-safe 不改 result）。
 *  ok=收到 ack；failed=发出但 ack 超时/返回 error/send 抛错；not-awaited=已发出但有意不等 ack
 *  （close 专用：真实服务端把它当 notification 从不应答）；下面三个是「压根没发」的三种成因，分开记以便
 *  排查服务端会话泄漏时能区分是没开关、没会话 id、还是连接已断。 */
export type TeardownOutcome = 'ok' | 'failed' | 'not-awaited' | 'disabled' | 'no-session' | 'socket-dead'

/** effective 仅代表客户端目录核验和更新成功，真实 Agent 构建仍需服务端确认。 */
export type SubsessionDelegation = 'effective' | 'fallback_not_listed' | 'unsupported_engine' | 'unsupported_policy' | 'update_failed' | 'off'

export type SubsessionFailureStage =
  | 'configuration'
  | 'session_create'
  | 'connect'
  | 'session_new'
  | 'initialize'
  | 'initialize_guard'
  | 'delegation_update'
  | 'prompt'
  | 'teardown'

/** runAcpSubsession 一次运行的帧/计数统计，只进日志 metadata（不混入 result，result 会 JSON.stringify 给模型）。 */
export interface SubsessionRunMeta {
  delegation?: SubsessionDelegation
  /** 委派目录非法或更新被拒的诊断，只进入脱敏日志。 */
  delegationError?: string
  /** 收到的 session/update 帧总数 */
  updateFrames: number
  /** sessionUpdate 落入 default 分支（未识别类型）的帧数 */
  unknownUpdates: number
  /** 超 ACTIVITY_MAX 被静默丢弃的可视化活动数 */
  activityDropped: number
  /** sessionId 与本会话不匹配、被丢弃的帧数（wire 契约 §3；会话未建立时同样计入） */
  foreignFrames: number
  /** 活性 idle 计时器被入站消息（帧 / response / heartbeat_ack）重置的次数（可观测：反映流式活跃度） */
  idleResets: number
  /** 客户端发出的 {type:'heartbeat'} 心跳数 */
  heartbeatsSent: number
  /** 超时归因：命中的是握手死线 / 活性 idle / 绝对上限（未超时则缺省） */
  timeoutPhase?: 'connect' | 'idle' | 'absolute'
  /** 主流程失败发生在哪个协议阶段；成功时缺省。teardown 失败由日志出口结合 close/delete outcome 推导。 */
  failureStage?: SubsessionFailureStage
  /** JSON-RPC error code；仅服务端以 error response 拒绝当前阶段时存在。 */
  rpcCode?: number
  /** JSON-RPC error.data（已脱敏）；仅服务端以 error response 拒绝当前阶段时存在。 */
  rpcData?: unknown
  /** 底层原始错误诊断结构（含 message/code/errno/syscall/stack/rpcCode/rpcData/closeCode/cause 链），只进日志。 */
  rawError?: RawErrorDiagnostics
  /** 按 sessionUpdate 类型统计的帧数汇总。 */
  updateKindCounts?: Record<string, number>
  /** session/close 的收尾结果。有 delete 且 close 帧成功发出时为 'not-awaited'：delete 的 ack 已证明
   *  同一连接上先发的 close 被服务端处理完，再等 close 的 ack 只会白等满 2s（真实服务端从不应答 close）；
   *  send 同步抛（帧未发出）时如实记 'failed'。 */
  closeOutcome?: TeardownOutcome
  /** session/delete 的收尾结果（deleteOnClose 关时为 'disabled'）。 */
  deleteOutcome?: TeardownOutcome
  /** 仅表示清理请求应答情况；客户端没有物理存储的核验接口。 */
  cleanupVerification?: 'acknowledged' | 'unconfirmed' | 'not_requested'
  /** 端到端 trace 关联 id（orchestrate 生成，注入出站帧 _meta.traceId + 客户端日志行；
   *  服务端 _start_acp_span 以同 id 绑定 perf/trace 上下文）。 */
  traceId?: string
}
