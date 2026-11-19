# 03. 会话生命周期、状态机与进程回收

本章详解 `AgentSession` 的双层状态机、所有会话控制方法的前置约束与并发语义、两阶段取消、单飞销毁回收、宿主崩溃保护及界面恢复规则。

## 1. 公开接口与状态快照定义

```ts
export interface AgentSession {
  readonly sessionId: string

  send(input: RunInput): Promise<{ runId: string }>
  run(input: RunInput): Promise<RunResult>
  getState(): SessionState
  respond(input: InteractionResponse): Promise<ResponseReceipt>
  cancel(): Promise<{ confirmed: boolean }>
  dispose(): Promise<void>
}

export type RunStatus =
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface SessionState {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  lifecycle: 'ready' | 'closed' | 'unavailable'
  permissionMode: SessionPermissionMode
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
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
    invokedSkills: InvokedSkillRef[]
    compacting: boolean
  } | null
  persistence: SessionPersistenceState
  domainKnowledge?: DomainKnowledgeStatus
  skills?: SkillsStatus
  lastResult?: RunResult
}
```

## 2. 双层状态机

SDK 维护两个正交但联动的状态层面：**会话生命周期 (`SessionState.lifecycle`)** 与 **单次 Run 状态 (`activeRun.status` -> `RunResult.status`)**。

### 2.1 会话生命周期状态机

```mermaid
stateDiagram-v2
  [*] --> ready : createAgentSession() / resumeAgentSession() 成功
  ready --> unavailable : Runtime 意外退出 / 传输异常 / 协议校验失败 → session.state(unavailable)
  ready --> closed : dispose() 入口同步置位 → 回收完成后 session.state(closed)
  unavailable --> closed : dispose() 入口同步置位 → 幂等回收后 session.state(closed)
  closed --> [*] : 终态不可复用
  note right of ready
    启动阶段失败不产生可用会话，
    直接回收进程并 reject AgentSdkError
  end note
```

| lifecycle | 含义 | 可调用操作 | 宿主处理建议 |
|---|---|---|---|
| ready | 会话可用且子进程健康 | send()（需 activeRun === null）、respond()、cancel()、getState()、dispose() | 展示可用态；发送前检查 activeRun === null |
| unavailable | Runtime 已崩溃或发生协议不匹配，进程已不可用 | getState()、dispose()；send() 抛出 runtime_crashed；cancel() 直接返回 confirmed 为 true | 提示故障并调用 dispose() 回收残余资源，再重新 createAgentSession() |
| closed | 已开始或已完成 dispose() | getState()、dispose()（幂等等待）；send() 抛出 session_closed；cancel() 返回 confirmed 为 true | 视为彻底销毁，如需继续对话必须重新 createAgentSession() |

### 2.2 单次 Run 状态机

```mermaid
stateDiagram-v2
  [*] --> running : send() / run() 接纳后 → run.state(started)

  running --> waiting_input : 收到 AskUserQuestion → run.state(waiting_input)
  running --> waiting_approval : 收到工具审批请求 → run.state(waiting_approval)
  waiting_input --> waiting_approval : 并行收到审批请求 → run.state(waiting_approval)
  waiting_approval --> waiting_input : 并行收到 AskUserQuestion → run.state(waiting_input)
  waiting_input --> running : 全部挂起交互已解决或被撤销 → interaction.resolved
  waiting_approval --> running : 全部挂起交互已解决或被撤销 → interaction.resolved

  running --> cancelling : 调用 cancel() → run.state(cancelling)
  waiting_input --> cancelling : 调用 cancel() → interaction.resolved(cancelled) + run.state(cancelling)
  waiting_approval --> cancelling : 调用 cancel() → interaction.resolved(cancelled) + run.state(cancelling)

  running --> completed : 正常收敛 → run.completed(completed)
  running --> failed : 模型 / 资料 / 技能 / 提交错误或协议失配 → run.completed(failed)
  waiting_input --> failed : 致命错误或协议失配 → run.completed(failed)
  waiting_approval --> failed : 致命错误或协议失配 → run.completed(failed)

  cancelling --> cancelled : 中断收敛或与 completed 并发竞争 → run.completed(cancelled)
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

> 状态同步关键细节：
> 1. **持久化模式启动时机**：仅 `persistence: 'disabled'` 模式会在 `send()` 中同步发布 `run.state(started)`；持久化模式（`create_or_resume` / `resume_only`）虽会同步占位拦截并发 `send()`（返回 `session_busy`），但要等 Runtime 落盘并回传 `turn_accepted` 后才触发 `run.state(started)` 与 resolve `{ runId }`。
> 2. **事件值与快照值对应**：`run.state` 事件的 `'started'` 对应 `SessionState.activeRun.status` 的 `'running'`。
> 3. **交互恢复无二次 `started`**：交互通过 `respond()` 解决且已无其他挂起交互时，`activeRun.status` 恢复为 `'running'` 并仅触发 `interaction.resolved`，**不会**再发一条 `run.state('started')`。若模型并行触发多个审批工具，还有未解决的交互时会继续保持等待态，同样不切回 `'running'`。
> 4. **终态区分**：`protocol_mismatch` 或运行期 `fatal: true` 致命错会将等待或运行中的 Run 置为 `failed`；`runtime_crashed` 或 `dispose()` 置为 `interrupted`（若 `cancelling` 期间已落盘 `cancelled` 后才崩溃，按日志收敛为 `cancelled`）。如果 `cancel()` 与正常 `completed` 并发竞争，SDK 会将其收敛为 `cancelled`。

## 3. 方法行为与并发契约

### 3.1 `session.send(input)`

- **宿主前置校验（任一失败直接 reject）**：
  - `lifecycle === 'closed'` 抛出 `AgentSdkError('session_closed')`（含 `dispose()` 进行期间）。
  - `lifecycle === 'unavailable'` 抛出 `AgentSdkError('runtime_crashed')`。
  - 持久化落盘异常锁定抛出 `AgentSdkError('session_persistence_failed')`（需 `dispose()` 后恢复会话）。
  - `activeRun !== null` 抛出 `AgentSdkError('session_busy')`（含等待交互与取消阶段）。
  - `input` 非对象、`text` 非字符串或 `trim().length === 0` 抛出 `AgentSdkError('invalid_config')`。
  - 传入可选 `input.skill` 时：若当前会话未配置 `skillsDirs`，或技能名不匹配 `/^[a-z0-9][a-z0-9._-]{0,63}$/`、对象包含除 `name`/`args` 外的未知字段、`args` 非字符串或超过 16 KiB UTF-8，均同步抛出 `AgentSdkError('invalid_config')`。
- **接纳与完成边界**：resolve `{ runId }` 仅代表已接纳进入队列，不代表执行结束；宿主在收到 `run.completed` 事件后再发送下一条，不会触发 `session_busy`（内部协议要等到 Runtime 完成事务提交与 `turn_finished` 并对 RPC ACK 后才清理 `activeRun` 并发出 `run.completed`）。

### 3.2 `session.getState()`

- 同步返回独立快照。`sessionInstanceId` 标识当前 SDK 实例，`sequence` 是该实例最新已发布的事件序号，初始为 0；顶层同时暴露 `domainKnowledge` 与 `skills` 最新扫描状态。
- `activeRun` 提供接纳后的用户消息、已收到的助手文本、运行中工具的入参与末尾最多 1000 字符的进度预览、本轮已激活的 `invokedSkills` 列表，以及按到达顺序排列的全部 `pendingInteractions`。`pendingInteraction` 是第一项的兼容字段。历史正文通过宿主展示缓存或历史 API 获取。
- 持久化轮次在等待准入时也可能占用 `activeRun`，此时尚无 `userMessage`。窗口重载后以 `userMessage` 或后续的 `run.state(started)` 确认为已接纳。准入失败通过发起调用的 Promise 报告。

### 3.3 `session.cancel()`

`cancel()` 为有界两阶段软中断（不盲杀子进程），并发调用共享同一个 Promise：

1. 若当前没有 `activeRun` 或 `lifecycle !== 'ready'`（含 `unavailable` 与 `closed`），立即返回 `{ confirmed: true }` 且不新发事件。
2. 若在持久化模式尚在等待 Runtime `turn_accepted` 期间调用 `cancel()`：在被接纳前不会提前发孤立 `cancelling`；接纳后立即补发 `cancelling` 并发送 `turn/interrupt`。
3. 对已接纳 Run，首次 `cancel()` 会先同步将 `activeRun.status` 置为 `'cancelling'` 并撤销全部挂起交互（触发 `interaction.resolved(reason='run_cancelled')`），在下一微任务发出 `run.state(status='cancelling')`，随后等待最多 `15,000ms`（内部 `turn/interrupt` RPC 超时 `5,000ms` 已吞掉为 `{ confirmed: false }` 收敛，不会抛出 `model_timeout`）。
4. **返回含义**：
   - `{ confirmed: true }`：Run 已在窗口内收尾（最终态仍看 `run.completed.result.status`，可能为 `'cancelled'` 或竞态 `'failed'`）。
   - `{ confirmed: false }`：超时未收敛，Run 仍停留在 `'cancelling'` 且 Runtime 存活；可由 UI 提示用户是否强行 `dispose()` 重建。

### 3.4 `session.dispose()`

1. **单飞入口**：首次调用**同步将 `lifecycle` 设为 `'closed'`** 并立刻拒绝后续 `send()`；重复并发调用共享同一回收 Promise；若同时伴随子进程异常退出，SDK 先收敛退出处理并阻止再发 `'unavailable'`，再清理临时目录与租约。
2. **终止在途 Run**：先撤销该轮的挂起交互。已接纳的轮次交付 `run.completed(status='interrupted', error.code='session_closed')`，尚未接纳的轮次以 `session_closed` 拒绝原调用。
3. **优雅退场与强制回收时序**：
   - **Linux / macOS（最坏约 9.5 秒）**：`thread/stop`（最多 `1.5s`）-> 关闭 `stdin` 等待整棵进程树退出（最多 `5s`）-> 对 `-pid` 进程组发 `SIGTERM`（主进程等待最多 `0.5s` + 进程组退出等待最多 `2s`）-> 升级 `SIGKILL` 确认退出（最多 `0.5s`）。
   - **Windows（最坏约 12 秒）**：`thread/stop`（最多 `1.5s`）-> 关闭 `stdin` 等待优雅退出（最多 `5s`）-> 超时后依赖 `process.env.SystemRoot` 调用 `taskkill.exe /PID <pid> /T /F`（超时 `5s`）强制清理整棵子进程树并等待确认退出（最多 `0.5s`）。
4. **收尾通知**：清理完成后发出 `session.state(state='closed')`。进程树回收失败时 `dispose()` 拒绝，可再次调用重试。SDK 在确认回收后释放本地租约。

### 3.5 `session.run(input)`

与 `send()` 共用输入校验、持久化准入和单轮互斥。准入失败时拒绝 Promise。准入成功后返回与唯一 `run.completed` 事件一致的 `RunResult`，通过 `status` 判定完成、失败、取消或中断。交互仍由 `onEvent` 交给宿主，宿主按需回填或发起取消。

### 3.6 单会话托管器

`createSessionManager()` 在主进程维护单个当前会话。`replaceSession(options)` 创建或显式换会话，`resumeSession(options)` 同时返回恢复会话与历史首页。两者共用门控，并发切换或已有在途轮次时返回 `session_busy`。替换前预检配置，包括新建 `outputDir` 所需的父目录权限。`getSession()` 提供当前可用实例，`closeSession()` 显式回收当前实例并允许下次打开。`dispose()` 关闭托管器，等待已受理的创建或续聊以及进程清理。清理失败时允许重复调用。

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
