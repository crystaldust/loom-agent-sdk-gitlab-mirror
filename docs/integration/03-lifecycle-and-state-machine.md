# 03. 会话生命周期、状态机与进程回收

本章详解 `AgentSession` 的双层状态机、所有会话控制方法的前置约束与并发语义、两阶段取消、单飞销毁回收、宿主崩溃保护及界面恢复规则。

## 1. 公开接口与状态快照定义

```ts
export interface RunOptions {
  signal?: AbortSignal
}

export interface AgentSession {
  readonly sessionId: string

  send(input: RunInput): Promise<{ runId: string }>
  run(input: RunInput, options?: RunOptions): Promise<RunResult>
  subscribe(listener: (event: AgentEvent) => void): () => void
  getState(): SessionState
  respond(input: InteractionResponse): Promise<ResponseReceipt>
  cancel(): Promise<{ confirmed: boolean }>
  dispose(): Promise<void>
}

export type SessionLifecycle = 'ready' | 'closing' | 'closed' | 'unavailable'

export type RunStatus =
  | 'admitting'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type RunPhase =
  | 'admitting'
  | 'preparing_context'
  | 'waiting_model'
  | 'streaming_text'
  | 'preparing_tool'
  | 'executing_tools'
  | 'compacting'
  | 'retrying_model'
  | 'recovering_output'
  | 'waiting_interaction'
  | 'committing'

export interface RunPhaseDetail {
  toolUseId?: string
  toolName?: string
  inputBytes?: number
  attempt?: number
  maxAttempts?: number
}

export type CompactionPhase = 'started' | 'completed' | 'failed' | 'skipped'
export type CompactionTrigger = 'auto' | 'manual'
export type CompactionReason = 'circuit_breaker_open' | 'not_enough_messages' | 'cancelled'

export interface CompactionUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
}

export interface CompactionSummary {
  phase: Exclude<CompactionPhase, 'started'>
  trigger: CompactionTrigger
  timestamp: number
  preTokens?: number
  postTokens?: number
  ptlTruncatedAttempts?: number
  usage?: CompactionUsage
  reason?: CompactionReason
  error?: { code: AgentErrorCode; message: string }
  consecutiveFailures?: number
  circuitBroken?: boolean
}

export type ContextWarningLevel = 'none' | 'approaching' | 'critical'
export type UsageUpdatePhase = 'pre_call' | 'message_stop' | 'post_compact' | 'turn_end'

export interface TokenUsageCounters {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export interface SessionUsageSnapshot {
  run: TokenUsageCounters
  session: TokenUsageCounters
  estimatedContextTokens: number
  maxContextTokens: number
  autoCompactThresholdTokens?: number
  contextWarning: ContextWarningLevel
  updatedAt: number
}

export interface RunRetryState {
  attempt: number
  maxRetries?: number
  retryDelayMs?: number
  errorStatus?: number | null
  errorCode?: AgentErrorCode
  errorCategory?: string
  message: string
  timestamp: number
}

export interface SessionState {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  lifecycle: SessionLifecycle
  error?: { code: AgentErrorCode; message: string }
  permissionMode: SessionPermissionMode
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
    phase: RunPhase
    phaseDetail?: RunPhaseDetail
    userMessage?: { messageId: string; text: string }
    assistantMessages: Array<{ messageId: string; text: string }>
    activeTools: Array<{
      toolUseId: string
      toolName: string
      input: Record<string, unknown>
      progressPreview: string
    }>
    pendingInteraction?: PendingInteraction
    pendingInteractions: PendingInteraction[]
    referenceFiles: string[]
    invokedSkills: InvokedSkillRef[]
    compacting: boolean
    retry?: RunRetryState
    usage?: SessionUsageSnapshot
  } | null
  persistence: SessionPersistenceState
  usage?: SessionUsageSnapshot
  lastCompaction?: CompactionSummary
  domainKnowledge?: DomainKnowledgeStatus
  skills?: SkillsStatus
  lastResult?: RunResult
}
```

## 2. 双层状态机

SDK 维护两个正交但联动的状态层面：**会话生命周期 (`SessionState.lifecycle`)** 与 **单次 Run 状态 (`activeRun.status` / `activeRun.phase` -> `RunResult.status`)**；同时在 `SessionState.persistence.{locked, error}` 中独立表达持久化写失败引发的只读锁定，不杀死健康的 Runtime。

### 2.1 会话生命周期状态机

```mermaid
stateDiagram-v2
  [*] --> ready : createAgentSession() / resumeAgentSession() 成功 (sequence=1 session.state ready)
  ready --> unavailable : Runtime 意外退出 / 传输异常 / 协议校验失败 → session.state(unavailable, error)
  ready --> closing : dispose() 入口同步置位 → session.state(closing)
  unavailable --> closing : dispose() 入口同步置位 → session.state(closing)
  closing --> closing : 进程树回收失败 (保留 closing + SessionState.error，可重试 dispose)
  closing --> closed : 进程树与租约回收确认 → session.state(closed)
  closed --> [*] : 终态不可复用
  note right of ready
    启动阶段失败不产生可用会话，
    直接回收进程并 reject AgentSdkError
  end note
```

| lifecycle | 含义 | 可调用操作 | 宿主处理建议 |
|---|---|---|---|
| ready | 会话可用且子进程健康（持久化若 locked 为 true 则仅读不可新发轮次） | send()（需 activeRun === null 且未持久化锁定）、run()、subscribe()、respond()、cancel()、getState()、dispose() | 展示可用态；发送前检查 activeRun === null 与 persistence.locked === false |
| unavailable | Runtime 已崩溃或发生协议不匹配，进程已不可用，根因保留在 SessionState.error | getState()、subscribe()、dispose()；send() 与 run() 抛出 runtime_crashed；cancel() 直接返回 confirmed 为 true | 结合 SessionState.error 提示故障并调用 dispose() 回收残余资源，再重新 createAgentSession() |
| closing | dispose() 已启动，正在优雅停止并回收 Runtime 进程树与租约；若回收失败会停留在本状态并写入 SessionState.error | getState()、dispose()（单飞等待或失败后重试）；send() 与 run() 立即抛出 session_closed；cancel() 返回 confirmed 为 true | 展示正在关闭态并禁用发送；若 dispose() 拒绝可再次调用 dispose() 重试回收 |
| closed | 进程树与租约已确认回收完成 | getState()、dispose()（立即 resolve）；send() 与 run() 抛出 session_closed；cancel() 返回 confirmed 为 true | 视为彻底销毁，如需继续对话必须重新 createAgentSession() |

### 2.2 单次 Run 状态机与细粒度阶段

```mermaid
stateDiagram-v2
  [*] --> admitting : 持久化模式 send() / run() 占位等待 turn_accepted
  admitting --> running : 收到 turn_accepted → run.state(started) + run.phase(waiting_model)
  [*] --> running : 非持久化模式 send() / run() → run.state(started) + run.phase(waiting_model)

  running --> waiting_input : 收到 AskUserQuestion → run.state(waiting_input)
  running --> waiting_approval : 收到工具审批请求 → run.state(waiting_approval)
  waiting_input --> waiting_approval : 队首提问解决后余队首为审批 → run.state(waiting_approval)
  waiting_approval --> waiting_input : 队首审批解决后余队首为提问 → run.state(waiting_input)
  waiting_input --> running : 全部挂起交互清空 → interaction.resolved + run.state(running)
  waiting_approval --> running : 全部挂起交互清空 → interaction.resolved + run.state(running)

  admitting --> cancelling : 准入前调用 cancel()
  running --> cancelling : 调用 cancel() → run.state(cancelling)
  waiting_input --> cancelling : 调用 cancel() → interaction.resolved(cancelled) + run.state(cancelling)
  waiting_approval --> cancelling : 调用 cancel() → interaction.resolved(cancelled) + run.state(cancelling)

  running --> completed : 正常收敛 → run.completed(completed)
  running --> failed : 模型 / 资料 / 技能 / 提交错误或协议失配 → run.completed(failed)
  waiting_input --> failed : 致命错误或协议失配 → run.completed(failed)
  waiting_approval --> failed : 致命错误或协议失配 → run.completed(failed)

  cancelling --> cancelled : 封口前中断生效收敛 → run.completed(cancelled)
  cancelling --> completed : 封口后竞态收敛 (权威 turn_finished 为 completed) → run.completed(completed)
  cancelling --> failed : 中断期间遭遇真实错误或协议失配 → run.completed(failed)

  running --> interrupted : dispose() 或 Runtime 崩溃 → run.completed(interrupted)
  waiting_input --> interrupted : dispose() 或 Runtime 崩溃 → run.completed(interrupted)
  waiting_approval --> interrupted : dispose() 或 Runtime 崩溃 → run.completed(interrupted)
  cancelling --> interrupted : dispose() 或 Runtime 崩溃 → run.completed(interrupted)

  completed --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

| activeRun.phase | 语义与触发场景 | phaseDetail 可选字段 |
|---|---|---|
| admitting | 持久化模式下等待 Runtime 写日志并确认 turn_accepted | 无 |
| preparing_context | 正在加载或扫描行业资料（domainKnowledgeDir）与本地技能（skillsDirs） | 无 |
| waiting_model | 等待模型首字节或工具执行完毕后等待下一轮推理 | 无 |
| streaming_text | 模型正在流式输出助手文本 | 无 |
| preparing_tool | 模型正在流式生成大体积工具入参（如 Write 大文件），收到 tool_input_started 或节流后的 tool_input_progress | toolUseId、toolName、inputBytes |
| executing_tools | 至少一个工具正在本机执行 | toolUseId、toolName |
| compacting | 正在执行上下文自动压缩（context.compaction.phase 为 started） | 无 |
| retrying_model | 模型请求命中可重试错误（如 429 或断流）正在退避重试 | attempt、maxAttempts |
| recovering_output | 模型输出触发 max_tokens 后正在执行自动续写恢复 | attempt、maxAttempts |
| waiting_interaction | 存在至少一条挂起的提问或工具审批交互 | 无 |
| committing | 轮次已收束，等待终态落盘确认与最终收敛 | 无 |

> 状态同步关键细节：
> 1. **首帧保序不变式**：正常启动路径下，`createAgentSession()` resolve 后会安排下一 tick 发射 `session.state('ready')`，若在此前立即调用 `send()`、`run()`、`cancel()`、`dispose()` 或收到服务端事件，SDK 会先同步刷出 `session.state('ready')`（及权限降级诊断）并取消定时器，确保 `ready` 先于业务事件以 `sequence === 1` 投递。若在首帧刷出前 Runtime 已意外退出或协议失配，则会跳过 `ready` 直接进入 `unavailable`。
> 2. **持久化模式启动时机**：仅 `persistence: 'disabled'` 模式会在 `send()` 中同步发布 `run.state(started)`；持久化模式（`create_or_resume` / `resume_only`）在等待 `turn_accepted` 期间 `activeRun.status` 与 `activeRun.phase` 均为 `'admitting'`（不提前发 `run.state`），收到 `turn_accepted` 后才触发 `run.state(started)`、`run.phase('waiting_model')` 与 resolve `{ runId }`。
> 3. **交互恢复补发 `run.state('running')` 与并发重算**：解决或撤销单条挂起交互后，SDK 会按剩余 `pendingInteractions[0].kind` 重算 `activeRun.status`（若类型变化则发出对应的 `waiting_input` / `waiting_approval`）；全部挂起交互清空时，在 `interaction.resolved` 之后显式补发 `run.state('running')` 并更新 `run.phase`，不再需要宿主自行猜状态。
> 4. **终态区分与封口竞态**：`protocol_mismatch` 或运行期 `fatal: true` 致命错会将等待或运行中的 Run 置为 `failed`；`runtime_crashed` 或 `dispose()` 置为 `interrupted`（若 `cancelling` 期间已落盘 `cancelled` 后才崩溃，按日志收敛为 `cancelled`）。当 `cancel()` 发生在 Runtime 封口前，中断生效并收敛为 `cancelled`；若 `cancel()` 到达时 Runtime 已进入封口阶段并发出权威 `turn_finished(status='completed')`，SDK 尊重已提交终态并收敛为 `completed`（仅无 `turn_finished` 兜底路径才按 `cancelled` 收敛）。
> 5. **快照结构注意**：`SessionState.usage` / `activeRun.usage` / `RunResult.usage` 使用嵌套结构 `SessionUsageSnapshot`（`usage.run.inputTokens`、`usage.session.inputTokens`），与 `usage.updated` 事件的扁平字段（`event.inputTokens`、`event.sessionTotals`）不同，消费时请勿混用。

## 3. 方法行为与并发契约

### 3.1 `session.send(input)`

- **宿主前置校验（任一失败直接 reject）**：
  - `lifecycle === 'closed'` 或 `lifecycle === 'closing'` 抛出 `AgentSdkError('session_closed')`。
  - `lifecycle === 'unavailable'` 抛出 `AgentSdkError('runtime_crashed')`。
  - 持久化落盘异常锁定（`persistence.locked === true`）抛出 `AgentSdkError('session_persistence_failed')`（需 `dispose()` 后恢复会话）。
  - `activeRun !== null` 抛出 `AgentSdkError('session_busy')`（含准入中、等待交互与取消阶段）。
  - `input` 非对象、`text` 非字符串或 `trim().length === 0` 抛出 `AgentSdkError('invalid_config')`。
  - 传入可选 `input.skill` 时：若当前会话未配置 `skillsDirs`，或技能名不匹配 `/^[a-z0-9][a-z0-9._-]{0,63}$/`、对象包含除 `name`/`args` 外的未知字段、`args` 非字符串或超过 16 KiB UTF-8，均直接 reject `AgentSdkError('invalid_config')`。
- **接纳与完成边界**：resolve `{ runId }` 仅代表已接纳进入队列，不代表执行结束；宿主在收到 `run.completed` 事件后再发送下一条，不会触发 `session_busy`（内部协议要等到 Runtime 完成事务提交与 `turn_finished` 并对 RPC ACK 后才清理 `activeRun` 并发出 `run.completed`）。

### 3.2 `session.getState()`

- 同步返回独立快照。`sessionInstanceId` 标识当前 SDK 实例，`sequence` 是该实例最新已发布的事件序号，初始为 0；顶层同时暴露 `error`（`unavailable` 或 `closing` 回收失败根因）、`persistence`（含 `locked` 与 `error`）、`usage`（会话累计与最新上下文水位）、`lastCompaction`（最近一次压缩终态摘要）、`domainKnowledge` 与 `skills` 最新扫描状态。
- `activeRun` 提供接纳后的用户消息、细粒度 `phase` / `phaseDetail`、已收到的助手文本、运行中工具的入参与末尾最多 1000 字符的进度预览、本轮实时查阅的 `referenceFiles` 与已激活的 `invokedSkills`、当前退避重试快照 `retry`、本轮用量快照 `usage`，以及按到达顺序排列的全部 `pendingInteractions`（`pendingInteraction` 为第一项兼容字段）。历史正文通过宿主展示缓存或历史 API 获取。
- 持久化轮次在等待准入时 `activeRun.status` 与 `activeRun.phase` 均为 `'admitting'` 且尚无 `userMessage`。窗口重载后以 `userMessage` 或后续的 `run.state(started)` 确认为已接纳。准入失败通过发起调用的 Promise 报告。

### 3.3 `session.cancel()`

`cancel()` 为有界两阶段软中断（不盲杀子进程），并发调用共享同一个 Promise：

1. 若当前没有 `activeRun` 或 `lifecycle !== 'ready'`（含 `unavailable`、`closing` 与 `closed`），立即返回 `{ confirmed: true }` 且不新发事件（若 `ready` 首帧尚未发出会先同步刷出）。
2. 若在持久化模式尚在等待 Runtime `turn_accepted` 期间调用 `cancel()`：在被接纳前不会提前发孤立 `cancelling`；接纳后立即补发 `cancelling` 并发送 `turn/interrupt`。
3. 对已接纳 Run，首次 `cancel()` 会先同步将 `activeRun.status` 置为 `'cancelling'` 并撤销全部挂起交互（触发 `interaction.resolved(reason='run_cancelled')`），在下一微任务发出 `run.state(status='cancelling')`，随后等待最多 `15,000ms`（内部 `turn/interrupt` RPC 超时 `5,000ms` 已吞掉为 `{ confirmed: false }` 收敛，不会抛出 `model_timeout`）。
4. **返回含义**：
   - `{ confirmed: true }`：Run 已在窗口内收尾（最终态仍以 `run.completed.result.status` 为准，可能为 `'cancelled'`、封口后竞态 `'completed'`、`'failed'` 或 `'interrupted'`）。
   - `{ confirmed: false }`：超时未收敛，Run 仍停留在 `'cancelling'` 且 Runtime 存活；可由 UI 提示用户是否强行 `dispose()` 重建。

### 3.4 `session.dispose()`

1. **单飞与 `closing` 过渡态**：首次调用**同步将 `lifecycle` 设为 `'closing'`**、立刻拒绝后续 `send()` / `run()`（抛 `session_closed`），并发出 `session.state(state='closing')`；重复并发调用共享同一回收 Promise；若同时伴随子进程异常退出，SDK 先收敛退出处理并阻止再发 `'unavailable'`。
2. **终止在途 Run**：先撤销该轮的挂起交互。已接纳的轮次交付 `run.completed(status='interrupted', error.code='session_closed')`，尚未接纳的轮次以 `session_closed` 拒绝原调用。
3. **优雅退场与强制回收时序**：
   - **Linux / macOS（最坏约 9.5 秒）**：`thread/stop`（最多 `1.5s`）-> 关闭 `stdin` 等待整棵进程树退出（最多 `5s`）-> 对 `-pid` 进程组发 `SIGTERM`（主进程等待最多 `0.5s` + 进程组退出等待最多 `2s`）-> 升级 `SIGKILL` 确认退出（最多 `0.5s`）。
   - **Windows（最坏约 12 秒）**：`thread/stop`（最多 `1.5s`）-> 关闭 `stdin` 等待优雅退出（最多 `5s`）-> 超时后依赖 `process.env.SystemRoot` 调用 `taskkill.exe /PID <pid> /T /F`（超时 `5s`）强制清理整棵子进程树并等待确认退出（最多 `0.5s`）。
4. **收尾通知与失败重试**：确认进程树与本地租约回收完成后，将 `lifecycle` 置为 `'closed'`、清除临时 `error` 并发出 `session.state(state='closed')`。若进程树回收失败，`lifecycle` 保持 `'closing'` 并将故障写入 `SessionState.error`，同时 `dispose()` 拒绝，允许宿主再次调用 `dispose()` 重试（重试不重复发 `closing`）。

### 3.5 `session.run(input, options?)` 与 `session.subscribe(listener)`

- **`run(input, options?)`**：与 `send()` 共用输入校验、持久化准入和单轮互斥；支持传入可选 `{ signal?: AbortSignal }`。若在通过前置校验（及刷出首帧 `ready`）后 `signal.aborted` 已为 `true`，直接返回 `status: 'cancelled'` 的空结果且**不触发 `run.state` / `run.completed`、不更新 `lastResult`**、不触达 Runtime；若在运行或准入途中触发 `abort`，自动按当前 `runId` 联动 `session.cancel()` 并在收敛后自动移除监听防泄漏。准入失败时拒绝 Promise；准入成功后返回与唯一 `run.completed` 事件一致的 `RunResult`。
- **`subscribe(listener)`**：注册额外事件监听器并返回幂等退订函数（同一函数重复注册各自独立退订）。每次事件派发按严格 FIFO 队列先调用构造期 `onEvent`，再向该事件派发前已注册的订阅者投递独立的 `structuredClone` 拷贝，且对单监听器同步异常做隔离，互不干扰；`session.state('closed')` 派发后自动清空订阅表。

### 3.6 单会话托管器

`createSessionManager()` 在主进程中以单飞门控维护单个当前会话，适合单窗口或单对话面板宿主：

```ts
export declare function createSessionManager(): AgentSessionManager

export interface AgentSessionManager {
  replaceSession(options: SessionOptions): Promise<AgentSession>
  resumeSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession>
  getSession(): AgentSession | undefined
  closeSession(): Promise<void>
  dispose(): Promise<void>
}
```

| 方法 | 行为与门控规则 | 失败与边界说明 |
|---|---|---|
| replaceSession(options) | 预检配置（含待创建 outputDir 父目录权限）后关闭空闲旧会话并创建新会话 | 并发切换或当前会话有在途 Run 时 reject session_busy；托管器已 dispose 时 reject session_closed |
| resumeSession(options) | 与 replaceSession 共用门控，按 resume_only 恢复会话并同时返回首页 turns 与 nextCursor | 门控与错误处理同上；存档不存在时 reject session_not_found 且不销毁旧会话 |
| getSession() | 同步返回当前可用 AgentSession 实例 | 无会话、正在切换/关闭、或当前会话已处于 unavailable / closing / closed 时返回 undefined |
| closeSession() | 显式回收当前会话并释放槽位，允许后续再次 replaceSession / resumeSession | 若清理失败可重试调用；托管器已 dispose 时 reject session_closed |
| dispose() | 永久关闭托管器，等待已受理的创建/续聊收敛并回收底层 Runtime 进程树 | 若某次启动与进程回收双失败，托管器会保留该失败句柄，允许再次调用 closeSession() 或 dispose() 重试清理 |

## 4. 宿主异常崩溃保护机制

宿主进程被 `SIGKILL` 强杀导致未走 `dispose()` 时，Runtime 仍可自保退出避免孤儿进程：

- **Linux / macOS**：SDK 额外挂载 `stdio[3]`（`LOOM_INTERNAL_HOST_LIVENESS_FD=3`）作为宿主存活管道；宿主死亡触发 `fd 3` EOF，Runtime 立即跳过慢钩子优先回收前台命令进程组后退出。
- **Windows**：监听 `stdin` EOF 触发退出清理。

## 5. 渲染层视图刷新与恢复要点

渲染层先缓冲事件，再通过 IPC 获取宿主展示历史和 SDK 快照。主进程同步采集两者。恢复快照中的消息、工具以及全部挂起交互后，按序处理同一 `sessionInstanceId` 且 `sequence` 大于快照序号的事件。详见 [事件流 § 4](05-events-and-message-formats.md#4-快照与实时事件衔接)。

## 6. 取消超时与异常会话安全重建示例

注意检查 **`confirmed && current.getState().lifecycle === 'ready'`**：若原会话其实已经 `unavailable`，`cancel()` 同样返回 `{ confirmed: true }`，绝不能把它原样退回；另外重建持久化会话时必须沿用 `current.sessionId`（`disabled` 模式无磁盘上下文可继承）：

```ts
import { createAgentSession, type AgentSession, type SessionOptions } from '@loom/agent-sdk'

export async function stopOrForceRecreateSession(
  current: AgentSession,
  options: SessionOptions,
  confirmForceStop: () => Promise<boolean>,
): Promise<AgentSession> {
  const { confirmed } = await current.cancel()
  const state = current.getState()
  if (confirmed && state.lifecycle === 'ready') {
    return current
  }

  // confirmed=false 表示 15s 超时未停；若 lifecycle 已是 unavailable 则直接清理重建
  if (state.lifecycle === 'ready') {
    const force = await confirmForceStop()
    if (!force) {
      return current
    }
  }

  await current.dispose()
  const nextOptions: SessionOptions =
    options.persistence === 'disabled'
      ? options
      : { ...options, sessionId: current.sessionId, persistence: options.persistence ?? 'create_or_resume' }
  return createAgentSession(nextOptions)
}
```

---

上一章：[02. 初始化、配置项与环境隔离](02-initialization-and-configuration.md) | 下一章：[04. 输入规范、结构化输出与成果交接](04-inputs-outputs-and-results.md)
