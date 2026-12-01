# 11. 会话历史、恢复与多账户隔离

本章是接入会话持久化、侧边栏历史列表、聊天记录分页预览、跨进程续聊以及可选 `userId` 多账户隔离的完整指南。

本章的接口示例使用宿主模式。Docker 模式沿用分页与账户语义，并按工作区绑定过滤历史。容器状态目录、`executionTarget`、`workspaceRoot` 和锁内删除见 [12 历史、续聊与删除](12-docker-workspaces.md#4-历史续聊与删除)。

包根共导出 4 个免模型会话管理接口及对应历史类型（其中 3 个只读查询接口**无需启动 `loom-runtime`**，也无需填写模型配置或 `apiKey`）：

```ts
import type { AgentErrorCode } from '@loom/agent-sdk'

export type HistoryRunStatus = 'pending' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface PersistedSessionSummary {
  sessionId: string
  workspaceRoot: string
  createdAt: number
  updatedAt: number
}

export interface PersistedMessage {
  messageId: string
  role: 'user' | 'assistant'
  text: string
  timestamp: number
}

export interface PersistedTurn {
  runId: string
  status: HistoryRunStatus
  messages: PersistedMessage[]
  error?: {
    code: AgentErrorCode
    message: string
  }
}

export declare function listSessions(options?: {
  limit?: number
  cursor?: string
  userId?: string
}): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }>

export declare function getSessionMessages(options: {
  sessionId: string
  userId?: string
  before?: string
  limitTurns?: number
}): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }>

export declare function hasPersistedSession(options: {
  sessionId: string
  userId?: string
}): Promise<boolean>

export declare function deletePersistedSession(options: {
  sessionId: string
  userId?: string
}): Promise<boolean>
```

---

## 1. 常见业务接入场景（可直接复用）

### 1.1 拉取并分页加载侧边栏历史列表（支持按 `userId` 隔离）

`listSessions()` 按会话最后活跃时间（`updatedAt` 降序，同毫秒按 `sessionId` 降序）返回持久化摘要列表。每次拿到非空 `nextCursor` 后将其传给下一页即可实现无限滚动或翻页；切换 `userId` 时必须清空旧账号缓存的 `nextCursor` 再刷新列表（跨账户复用游标会报 `invalid_config`）：

```ts
import { listSessions, type PersistedSessionSummary } from '@loom/agent-sdk'

export async function fetchSidebarSessionsPage(params: {
  userId?: string
  cursor?: string
  limit?: number
}): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> {
  return listSessions({
    limit: params.limit ?? 20,
    ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
    ...(params.userId !== undefined ? { userId: params.userId } : {}),
  })
}
```

### 1.2 点击预览会话正文并向前分页（“加载更早轮次”）

`getSessionMessages()` 默认返回最新的 20 轮对话；返回的 `turns` 数组与每个 `turn.messages` **均已按日志 `seq`（时间）正序排列**，方便前端直接自上而下渲染。

当用户向上滚动点击「加载更早轮次」时，**仅当 `nextCursor !== null` 时**将其传给 `before`，再将新返回的 `turns` 插入现有消息列表**最顶部**即可：

```ts
import { getSessionMessages, type PersistedTurn } from '@loom/agent-sdk'

export async function loadInitialMessages(sessionId: string, userId?: string) {
  return getSessionMessages({
    sessionId,
    limitTurns: 20,
    ...(userId !== undefined ? { userId } : {}),
  })
}

export async function prependOlderTurns(
  existingTurns: PersistedTurn[],
  sessionId: string,
  beforeCursor: string,
  userId?: string,
) {
  const olderPage = await getSessionMessages({
    sessionId,
    before: beforeCursor,
    limitTurns: 20,
    ...(userId !== undefined ? { userId } : {}),
  })
  return {
    turns: [...olderPage.turns, ...existingTurns],
    nextCursor: olderPage.nextCursor,
  }
}
```

> 非完成轮次与 `'pending'` 处理：每个 `PersistedTurn` 带有 `status`（`pending` / `completed` / `failed` / `cancelled` / `interrupted`），在 `failed` 或 `interrupted` 轮次且日志记录了失败信息时同步暴露归一化并已脱敏的 `error?: { code: AgentErrorCode; message: string }`。对于非 `completed` 的轮次，历史接口仍保留用户已发消息及中断前已完结的助手文本块（系统 API 报错不再作为假助手消息写入历史）。其中 `status === 'pending'` 可能是当前活跃进程正在执行该轮，也可能是之前因崩溃（如 `SIGKILL`）尚未重新 `createAgentSession()` 补齐 `interrupted` 终态；UI 可结合 `session.getState().activeRun` 区分并附带轻量提示。

### 1.3 新建、强制续跑（`resume_only`）与安全删除

- **新建或直接续跑（推荐默认）**：保持默认 `persistence: 'create_or_resume'`。省略 `sessionId` 时由 SDK 生成新会话并立即建档进入历史列表；传入已存在的 `sessionId` 时会在锁内原子打开并自动恢复上下文（无需先调 `hasPersistedSession()` 再分支，避免多一步 TOCTOU 竞争）。
- **必须恢复既有会话（如用户点击历史列表「继续对话」）**：显式传入 `sessionId` 与 `persistence: 'resume_only'`；若该存档已被删除或属于其他 `userId`，SDK 会直接抛出 `AgentSdkError('session_not_found')` 且**不会**拉起 `loom-runtime`。注意若原先建档时的 `summary.workspaceRoot` 已在磁盘被删，仍原样传该旧目录会报 `invalid_config`，此时可直接传入当前有效的本地工作区目录实现跨工作区续跑（见 § 4.2）。
- **恢复时展示历史首页**：调用 `resumeAgentSession(options)` 或托管器的 `resumeSession(options)`，返回 `{ session, turns, nextCursor }`。只需传入 `sessionId`、原账户和常规启动配置，`historyLimitTurns` 可省略，默认 20，范围为 1 至 50。SDK 在 Runtime 持锁完成恢复后读取同一份日志，首页包含恢复时补记的中断状态。此前的只读预览及更早的分页仍走 `getSessionMessages()`。
- **按 `(sessionId, userId)` 对齐释放后再删除**：由于同一进程允许不同 `userId` 并发持有同名的 `sessionId`（且 `AgentSession` 实例不暴露 `userId`），宿主必须**同时比对 `sessionId` 与活跃会话所属 `userId`**，确认一致才先 `await activeSession.dispose()` 再删除，避免误杀其他账号的同 ID 活跃会话：

```ts
import {
  deletePersistedSession,
  resumeAgentSession,
  type AgentSession,
  type ResumeAgentSessionOptions,
  type ResumedAgentSession,
} from '@loom/agent-sdk'

export async function resumeExistingConversation(
  options: ResumeAgentSessionOptions,
): Promise<ResumedAgentSession> {
  return resumeAgentSession(options)
}

export async function removeConversationSafely(
  activeOwner: { session: AgentSession; userId?: string } | null,
  targetSessionId: string,
  userId?: string,
): Promise<{ deleted: boolean; clearedActive: boolean }> {
  let clearedActive = false
  if (
    activeOwner &&
    activeOwner.session.sessionId === targetSessionId &&
    activeOwner.userId === userId
  ) {
    await activeOwner.session.dispose()
    clearedActive = true
  }
  const deleted = await deletePersistedSession({
    sessionId: targetSessionId,
    ...(userId !== undefined ? { userId } : {}),
  })
  return { deleted, clearedActive }
}
```

### 1.4 与实时流按 messageId 与 runId 去重合并

刷新页面、切回正在运行的会话或继续对话时，按消息标识合并历史和在途状态，同时用实例标识、序号对齐快照与事件。见 [05. 事件流 § 4](05-events-and-message-formats.md#4-快照与实时事件衔接)。

1. **用户消息**：接纳后 `run.state` 的 `started` 事件携带 `userMessage`。按同一个 `messageId` 更新历史、快照和实时消息。这个标识等于该轮 `runId`。
2. **助手回复文本块**：每段助手文本块的 `message.delta`、`message.completed` 与持久化读出的 `PersistedMessage.messageId` 完全一致（形如 `runId:a:1`）。视图层用同一个 `Map<messageId, MessageNode>` 原地更新即可，绝不会出现重复气泡。
3. **撤回废弃消息**：收到 `message.discarded` 时，按 `event.messageIds` 从该 `Map` 中删除对应节点，确保视图与最终 `RunResult.text` 及持久化历史保持一致。

---

## 2. 接口契约、默认值与边界语义表

### 2.1 历史接口与续聊

| 接口 | 入参关键约束与默认值 | 返回值与排序规则 | 常见失败错误码（详见第 09 章） |
|---|---|---|---|
| listSessions(options?) | limit 默认 30（整数 1–100）；cursor 与 userId 可选 | 返回 sessions 与 nextCursor（无下一页为 null）；按 updatedAt 降序、同毫秒按 sessionId 降序 | invalid_config、session_recovery_failed |
| getSessionMessages(options) | sessionId 必填；limitTurns 默认 20（整数 1–50）；before 与 userId 可选 | 从尾部逆向扫描分页，返回按 seq 正序排列的 turns 与 nextCursor；before 绑定 logId | invalid_config、session_not_found、session_recovery_failed |
| resumeAgentSession(options) | sessionId 必填；historyLimitTurns 默认 20（1–50）；固定按 resume_only 执行（类型剔除 persistence 字段），其余同 SessionOptions | 返回 session、turns 与 nextCursor，首页与恢复后日志一致 | invalid_config、session_not_found、session_busy、session_recovery_failed 及启动错误 |
| hasPersistedSession(options) | sessionId 必填；userId 可选 | 返回 boolean；家目录未创建或无对应存档时返回 false | invalid_config、session_recovery_failed |
| deletePersistedSession(options) | sessionId 必填；userId 可选 | 无可清理数据时直接返回 false（不拉起 Runtime）；有存档或产物时加锁删除并返回 true | invalid_config、session_busy、runtime_unavailable、protocol_mismatch、runtime_crashed、model_timeout、session_recovery_failed |

> 多项目同 `sessionId` 冲突差异：若人工复制或误操作导致同一账户下两个不同 `<projectKey>` 目录出现相同的 `<sessionId>.jsonl`，`listSessions()` 会静默剔除冲突条目，而精确指定单个会话的 `getSessionMessages()`、`hasPersistedSession()`、`deletePersistedSession()` 与 `createAgentSession()` 会以 `session_recovery_failed` fail-closed 拒绝，避免误读误删错误工作区的存档。
> 单个坏文件容错：`listSessions()` 会静默跳过单个头损坏或归属不匹配的日志文件，确保侧边栏其余正常历史可用；点开该受损会话时由 `getSessionMessages()` / `hasPersistedSession()` / `createAgentSession()` 明确暴露 `session_recovery_failed`，确认后可调用 `deletePersistedSession()` 清理。

### 2.2 `SessionPersistenceMode` 与 `restoredMessageCount` 说明

| 模式 | sessionId 要求 | 存档不存在时行为 | 存档已存在时行为 |
|---|---|---|---|
| create_or_resume（默认） | 可选（省略自动生成 UUID，首次建档即写入历史列表） | 在 OS 锁内创建 JSONL 日志头与初始时间戳 | 校验日志头、锁定会话并恢复最新已提交检查点，restored 为 true |
| resume_only | 必填（1 至 64 位小写字母/数字/下划线/连字符且非 Windows 保留名，见 02 § 2） | 直接 reject session_not_found，不启动 Runtime | 同上 |
| disabled | 可选（省略自动生成 UUID） | 不创建主存档；仅校验并用临时 tmp 目录（dispose 时清理） | 不读取也不写入持久化对话日志（仅运行期按需将超大输入/工具产物暂存至临时 tmp 目录并在 dispose 时清理） |

> `SessionState.persistence.restoredMessageCount` 精确语义：该计数表示**底层恢复到模型原生上下文数组（`Message[]`）的条目数**（包含工具调用块、工具返回与压缩摘要），**不一定等于** `getSessionMessages()` 返回的 `user` + `assistant` 展示消息条数。只要以已有合法日志打开会话，`restored` 即为 `true`；若该会话此前只有建档尚无已提交的完成轮次，则 `restored: true` 且 `restoredMessageCount: 0`。

---

## 3. 多账户会话隔离（`userId`）

当桌面端存在账号切换或本地多用户工作区时，可在 `createAgentSession()`、`resumeAgentSession()`、`createSessionManager()` 的对应方法以及上述 4 个会话管理接口中同时传入可选参数 `userId?: string`：

1. **严格校验与按字节映射（不静默降级）**：
   - 传入 `userId` 时必须是非空、非纯空白、合法 Unicode（拒绝孤立 UTF-16 代理项）、UTF-8 不超过 1024 字节，且不包含 C0/DEL/C1 控制字符或零宽/BOM/双向控制字符；非法值直接抛出 `AgentSdkError('invalid_config')`。
   - SDK 按**精确 UTF-8 字节**计算定长 64 字符小写十六进制 SHA-256 摘要 `<accountKey>`（**保留大小写，不自动 `trim()`，也不做 NFC/NFD 归一化**）。原始 `userId` 明文**不会**出现在目录路径、日志头或子进程环境变量中。
2. **账户间完全隔离 + `runtime/` 全局共享**：
   - 未传 `userId` 时使用默认根路径并跳过 `users/` 目录；传入 `userId` 后，所有会话日志、文件锁、外置产物、临时目录、`listSessions` 分页游标与进程内活跃租约全部隔离到对应 `users/<accountKey>/` 子树。
   - **跨账户游标/删除拒绝**：把账户 A 的 `listSessions` `nextCursor` 传给账户 B（或默认空间）会直接报 `invalid_config`；用账户 B 调用 `deletePersistedSession` 无法跨账户删除账户 A 的会话（若账户 B 下无同名存档则返回 `false`）。
   - **通用配置保持共享**：`~/.loom/agent-sdk/runtime/` 为所有账户全局共享（只包含运行时基础非业务状态，模型对话日志捕获已被短路关闭）。
3. **同进程并发支持**：SDK 内部不使用进程级全局当前账户变量，同一个 Electron / Node.js 主进程可同时活跃持有不同 `userId` 下的不同（甚至同 `sessionId`）会话实例；对于同一 `userId` 下的同一个 `sessionId`，最多允许一个持久化实例，同时可与一个或多个 `disabled` 临时会话并存。

---

## 4. 底层持久化与安全边界参考（按需了解）

### 4.1 本机目录布局（固定从操作系统当前账户主目录解析，忽略外部 `LOOM_CONFIG_DIR`）

| 存储类型 | 未传 userId（默认空间） | 传入 userId |
|---|---|---|
| 主存档日志 | ~/.loom/projects/agent-sdk/{projectKey}/{sessionId}.jsonl | ~/.loom/projects/agent-sdk/users/{accountKey}/{projectKey}/{sessionId}.jsonl |
| 会话排他锁 | ~/.loom/agent-sdk/locks/{sessionId}.lock | ~/.loom/agent-sdk/users/{accountKey}/locks/{sessionId}.lock |
| 外置大产物 | ~/.loom/agent-sdk/artifacts/{sessionId}/ | ~/.loom/agent-sdk/users/{accountKey}/artifacts/{sessionId}/ |
| 临时产物（disabled 模式） | ~/.loom/agent-sdk/tmp/thread-{sessionId}-{instanceId}.artifacts/ | ~/.loom/agent-sdk/users/{accountKey}/tmp/thread-{sessionId}-{instanceId}.artifacts/ |
| Runtime 通用配置 | ~/.loom/agent-sdk/runtime/（全账户共享） | ~/.loom/agent-sdk/runtime/（全账户共享） |

### 4.2 跨进程一致性与安全防线

- **宿主模式的工作区记录**：`<projectKey>` 由首次创建会话时的 `workspaceRoot` 规范绝对路径哈希生成。宿主模式切换工作区再用同一 `(sessionId, userId)` 续跑时，日志和列表中的工作区仍对应首次建档目录。Docker 模式另有工程身份绑定。
- **运行时配置不落盘与正文纯净**：会话日志仅持久化对话与模型检查点，**不会**保存 `domainKnowledgeDir`、`skillsDirs`、`instructions` 或 `permissionMode`；续聊（`resumeAgentSession` / `resume_only`）时须由宿主按需重新传入。同时，行业资料预载块与显式 `skill` 注入的正文不会写入 `PersistedMessage.text`（历史查询始终返回干净用户原文），`PersistedTurn` 也不存储单轮的 `referenceFiles` 与 `invokedSkills`（仅在当轮 `RunResult` 与活跃快照提供）。
- **Turn 级事务与原生上下文对齐**：单轮进入前克隆上下文与文件读取缓存副本；取消、模型报错或未修正的 `submit_result` 校验失败时仅记录对应终态而不推进模型检查点，防止半成品污染下一轮推理；上下文压缩仅推进检查点，**压缩前的历史对话原文永远留在 JSONL 中供 `getSessionMessages()` 完整查阅**。
- **模型思考与续聊**。每次打开会话独立配置 `model.thinking`，续聊也须显式传入。持久化检查点可以包含原始思考块和签名，供 Runtime 续接模型上下文。公开历史接口返回用户消息和助手正文。
- **跨进程 OS 排他锁与崩溃清理**：持有持久化会话期间，Runtime 对 `.lock` 文件持有非阻塞排他锁（Linux/macOS 使用 `flock` 且设置 `FD_CLOEXEC` 防止工具子进程继承；Windows 使用 `LockFileEx`）。宿主崩溃后操作系统自动释放锁；只读查询会安全忽略末尾未完整换行的残片，由下次恢复打开时的 Runtime 负责截断尾部半行并补齐未封口 Turn 的 `interrupted` 终态。
- **临时产物按实例隔离**：每次打开非持久化会话都会创建独占临时目录，关闭时只清理该实例自己的目录。宿主强制退出可能留下该实例的目录，后续实例会使用新目录。
- **`workspaceRoot` 设为系统主目录时的保护**：全套工具严格阻断访问 `~/.loom/projects/agent-sdk/` 与 `~/.loom/agent-sdk/` 下任何账户日志与状态目录；仅放行当前会话自己的 `tool-results/` 与 `user-inputs/` 只读 `Read`。

---

上一章：[10. Electron IPC 接线与目标环境验收](10-electron-ipc-and-deployment.md) | 下一章：[12. Docker 工作区接入](12-docker-workspaces.md)
