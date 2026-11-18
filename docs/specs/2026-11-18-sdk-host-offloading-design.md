# SDK 宿主减负与下放能力设计

日期 2026-11-18。设计基线为 `main`（`904ce86` / 源于 `feat/permission-mode` `042e58c`）。本文记录经仓库现有实现与 Electron 示例接入审查后，建议继续下放到 `@loom/agent-sdk` 的高、中价值通用能力、接口契约、实现约束与分阶段实施规划；本文为设计规范，不包含未获授权的代码修改。

## 1. 背景与现状痛点

当前 SDK 已承担子进程隔离、密钥内存注入与脱敏、私有 `v1` 控制协议、行业资料只读守卫、`permissionMode` 权限开关、结构化成果校验及持久化历史读写删能力。但在排查接入示例代码 [main.ts](../../examples/electron/main.ts)、[renderer.js](../../examples/electron/renderer.js) 及集成文档 [05 事件流](../integration/05-events-and-message-formats.md)、[07 人机交互](../integration/07-interactions-and-human-in-the-loop.md)、[10 Electron 接线](../integration/10-electron-ipc-and-deployment.md)、[11 会话历史与隔离](../integration/11-session-history-and-isolation.md) 后，业务宿主仍不得不重复编写大量与产品业务无关、且极易产生并发或边界缺陷的样板代码：

1. 多会话互斥与退场回收分散在业务侧：宿主必须自建 `sessionCreation` 互斥锁、按 `(sessionId, userId)` 自建映射表（因为 `AgentSession` 不直接返回 `userId`），在删除历史前手动比对并释放活跃会话，还要在 `before-quit` 中处理创建中 Promise 与批量回收竞态。
2. 状态快照与事件归并需要各家自研：文档 [05 事件流](../integration/05-events-and-message-formats.md#L80-L246) 要求每家接入方复制约 170 行状态归并代码（用户消息占位 ID 回绑、增量文本覆盖、工具卡片归并、交互关闭恢复状态）；且 [SessionState.activeRun.pendingInteraction](../../src/types.ts#L246) 为单数引用，并行多交互挂起时仅返回第一条。
3. 历史列表缺少可读摘要：当前 [PersistedSessionSummary](../../src/types.ts#L256-L261) 仅含 `sessionId`、`workspaceRoot`、`createdAt`、`updatedAt`，导致界面只能展示短 ID 与目录名；要展示标题或首句预览，宿主不得不针对列表逐条额外调用 `getSessionMessages()`。
4. 交互与单轮运行 ergonomics 不足：审批请求事件尚未传递人类可读 `reason` 风险说明，前端需自行解析工具参数；非 UI 脚本等待单轮结束需自行用 `Promise` 封装 `run.completed` 与 `unavailable` 监听；表单预校验需复制 `userId` 与 `sessionId` 正则规则。

## 2. 下放范围与架构边界（SSOT 原则）

### 2.1 下放能力分级总览

| 编号 | 能力名称 | 价值分级 | 目标形态与导出位置 | 解决的核心接入痛点 |
|---|---|---|---|---|
| H1 | 全量挂起交互与状态归并器 | 高 | SessionState 新增字段，新增子路径 @loom/agent-sdk/state | 解决并行审批恢复漏项，消除 170 行手抄事件与历史水合归并代码 |
| H2 | 审批原因填充、subscribe 与 run | 高 | Runtime reason 打通，AgentSession 新增方法 | 避免前端解析工具 JSON 猜风险，支持多订阅者与 Promise 级单轮调用 |
| H3 | 历史摘要、重命名与一键续聊 | 高 | 扩展 PersistedSessionSummary，新增 rename 与 resume 封装 | 消除侧边栏列表逐条反查正文，消除预览后续聊竞态与失败回退样板 |
| H4 | SessionManager 与会话元信息 | 高 | 根入口导出 createSessionManager，扩展 SessionState 元数据 | 统一解决并发创建锁、按账号映射、先停再删与退出全量回收 |
| M1 | 公共校验函数与环境连通性自检 | 中 | 根入口导出校验辅助与 probeEnvironment / probeModelConnection | 消除表单正则复制，提供打包后权限、noexec 与模型鉴权无痕预检 |
| M2 | Electron IPC 安全适配器 | 中 | 新增可选子路径 @loom/agent-sdk/electron | 封装 sender 与 frame 校验、标准句柄注册与 quit 保护，保持零强依赖 |
| M3 | 创建期工具安全裁剪开关 | 中 | SessionOptions 新增可选 disableBash 或工具裁剪子集 | 允许非容器场景在放行工作区读写的同时彻底禁用 Bash（禁止扩充工具） |

### 2.2 刻意保留在业务方的边界

严格沿用项目边界约定，以下职责**不下放**到 SDK：

- **UI 渲染与交互组件**：聊天气泡、Markdown 渲染、审批/提问表单组件样式与交互设计由宿主前端框架决定。
- **凭证加密存储与产品鉴权**：Windows `safeStorage`、系统 Keychain、0600 配置文件格式与业务端用户登录态认证留在宿主安全域；SDK 仅接收 `ModelConfig` 与标准化 `userId`。
- **领域结果二次校验**：SDK 负责 `submit_result` 的基础 JSON、非空及允许目录文件校验；业务字段结构、数值范围与业务状态约束由宿主自行校验。
- **产品扩展与多 Agent 能力**：不回流多 Agent 团队编排、个人全局 `.loom/settings.json` 权限规则、MCP 市场与自定义工具注入。

## 3. 第一梯队（高价值）详细设计

### 3.1 H1：全量挂起交互恢复与 `@loom/agent-sdk/state` 纯归并模块

#### 问题与契约缺陷

1. [sessionOwner.ts](../../src/sessionOwner.ts#L728-L746) 内部已在 `pendingInteractions: Map<string, InternalPendingInteraction>` 持有全部挂起交互，但 `getState()` 仅截取首个条目赋给 `activeRun.pendingInteraction`。模型在同轮并发调用多个需审批工具时，渲染层刷新页面通过 `getState()` 只能恢复第一张卡片。
2. 主进程与渲染层均需重复编写流式文本增量合帧、工具卡片状态机、`context.compaction` 与持久化历史水合去重逻辑。

#### 公开接口与类型设计

```ts
// 1. src/types.ts（保持向后兼容）
export interface SessionState {
  sessionId: string
  lifecycle: 'ready' | 'closed' | 'unavailable'
  permissionMode: SessionPermissionMode
  userId?: string
  workspaceRoot: string
  createdAt: number
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
    activeTools: Array<{ toolUseId: string; toolName: string }>
    pendingInteraction?: PendingInteraction
    pendingInteractions: PendingInteraction[]
    compacting: boolean
  } | null
  persistence: SessionPersistenceState
  domainKnowledge?: DomainKnowledgeStatus
  lastResult?: RunResult
}
```

```ts
// 2. 新增零 Node 依赖子路径：@loom/agent-sdk/state（browser 与 node 均可直接引入）
export interface UiChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  runId?: string
}

export interface UiToolCard {
  toolUseId: string
  toolName: string
  input: Record<string, unknown>
  progressText: string
  status: 'running' | 'completed' | 'error'
  outputPreview?: string
}

export interface UiSessionStore {
  lifecycle: 'ready' | 'closed' | 'unavailable'
  permissionMode?: 'default' | 'bypassPermissions'
  runStatus: 'running' | 'waiting_input' | 'waiting_approval' | 'cancelling' | null
  compacting: boolean
  messages: UiChatMessage[]
  toolsByUseId: Record<string, UiToolCard>
  pendingInteractions: Record<string, PendingInteraction>
  domainKnowledge?: DomainKnowledgeStatus
  usage?: {
    inputTokens: number
    outputTokens: number
    estimatedContextTokens: number
    maxContextTokens: number
  }
  diagnostics: Array<{ level: 'info' | 'warn' | 'error'; code?: AgentErrorCode; message: string }>
  lastResult?: RunResult
}

export declare function createUiSessionStore(initialState?: SessionState | null): UiSessionStore
export declare function syncSessionState(store: UiSessionStore, state: SessionState): void
export declare function hydratePersistedTurns(store: UiSessionStore, turns: PersistedTurn[], mode?: 'append' | 'prepend'): void
export declare function registerSentUserMessage(store: UiSessionStore, tempId: string, text: string): UiChatMessage
export declare function bindSentUserRunId(store: UiSessionStore, tempId: string, runId: string): void
export declare function rejectSentUserMessage(store: UiSessionStore, tempId: string): void
export declare function applyAgentEvent(store: UiSessionStore, event: AgentEvent): void
```

#### 实现与构建约束

- **状态兼容**：`SessionState.activeRun.pendingInteraction` 保留（等价于 `pendingInteractions[0]`），同时 `pendingInteractions` 始终为快照数组（无挂起时为空数组 `[]`，经 `structuredClone` 返回，防外部篡改）。
- **零 Node 依赖约束**：`@loom/agent-sdk/state` 与 `src/state/` 模块严禁引入任何 `node:*` 模块、`zod` 运行时或文件系统逻辑，仅使用纯 TypeScript 类型与纯函数变换（或不可变/原地安全更新可选）。[build-sdk.mjs](../../scripts/build-sdk.mjs) 构建时额外产出 `dist/esm/state.js` 与 `dist/cjs/state.js`（及其独立 `.d.ts`）。
- **与既有文档收敛**：落地后，[05 事件流](../integration/05-events-and-message-formats.md#L110) 中的手抄代码段可直接替换为 `import { ... } from '@loom/agent-sdk/state'`。

---

### 3.2 H2：审批风险 `reason` 打通、`subscribe()` 与单轮 `run()` 收敛

#### 现状缺口

1. [PermissionRequestEventSchema](../../src/protocol/v1.ts#L258-L265) 已预留 `reason: z.string().optional()`，[sessionOwner.ts](../../src/sessionOwner.ts#L1144) 也已透传 `event.reason`，但 Runtime [appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L865-L872) 在发出 `permission_request` 时未读取权限判定结果的 `message` 与 `decisionReason`，导致审批卡片始终拿不到人类可读风险说明。
2. 当前 [AgentSession](../../src/types.ts#L53-L61) 仅支持通过 `SessionOptions.onEvent` 绑定单一回调，且 `send()` 只返回 `{ runId }`，无等待单轮终态的标准 `Promise` 入口。

#### 公开接口与协议打通

```ts
export interface AgentSession {
  readonly sessionId: string

  send(input: { text: string }): Promise<{ runId: string }>
  run(input: { text: string }): Promise<RunResult>
  waitForRun(runId: string): Promise<RunResult>
  subscribe(listener: (event: AgentEvent) => void): () => void
  getState(): SessionState
  respond(input: InteractionResponse): Promise<ResponseReceipt>
  cancel(): Promise<{ confirmed: boolean }>
  dispose(): Promise<void>
}
```

#### 关键语义与安全守卫

- **Runtime `reason` 归一化规则**：在 `makeCanUseTool`（[appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L842-L872)）中，按权限判定来源提取简明脱敏 `reason`：
  - `decisionReason.type === 'safetyCheck'`：标明敏感配置/版本库写入检查原因（如受保护 `.git/` 或 `.claude/settings*.json` 目标）；
  - `tool.name === 'Bash'`：标明前台 Shell 命令执行一次确认要求；
  - 目录外读写或 `Glob` 越界：使用脱敏后的 `result.message`（禁止回显环境变量或敏感系统路径以外的非必要信息），并在 SDK 侧经 `scrubApiKey()` 再过滤一次。
- **`SessionOptions.onEvent` 兼容**：将 `SessionOptions.onEvent` 变为可选项（`onEvent?: (event: AgentEvent) => void`）或保持必填/推荐并在构造函数中自动注册为首个 `subscribe` 监听器；`subscribe(listener)` 返回幂等退订函数 `() => void`。所有监听器均沿用既有的内部状态先更新后投递、同步异常 `try/catch` 隔离与脱敏 `diagnostic` 日志逻辑，互不影响。
- **`run(input)` 与 `waitForRun(runId)` 收敛规则**：
  - `run(input)` 内部调用 `send(input)` 取得 `runId` 后等待该 `runId` 唯一终态 `run.completed` 并 resolve 其 `RunResult`；注意不得在 `send()` 接纳之前注册丢失事件的竞态窗口，应在 `send()` 返回后或统一由 `ActiveRunState.settledPromise` 读取该 `runId` 最终结果。
  - 若会话在该轮完成前因异常退出（`unavailable`）或 `dispose()` 终止，`finalizeActiveRun` 一定会触发 `run.completed`（`interrupted` 或 `failed`），`waitForRun` 必定同步收敛返回对应的终态 `RunResult`（绝不永久挂起，也不抛未定义异常；若传入已结束的历史 `runId` 且恰好匹配 `lastResult.runId` 则直接返回 `lastResult`，否则抛出 `invalid_config`）。

---

### 3.3 H3：历史会话摘要、标题持久化与原子续聊

#### 现状与兼容性约束

[sessionStore.ts](../../src/sessionStore.ts#L272-L278) 的 `listPersistedSessions()` 目前只打开每个 `.jsonl` 日志读取首行（`session.created`）与文件 `mtimeMs`。直接改为全文件解析所有历史日志会随会话文件增长带来显著的启动与列表 I/O 开销，且必须严格向后兼容已落盘的 `version: 1` 旧 `.jsonl` 文件。

#### 公开接口设计

```ts
export interface PersistedSessionSummary {
  sessionId: string
  workspaceRoot: string
  createdAt: number
  updatedAt: number
  title?: string
  firstUserMessagePreview?: string
  lastMessagePreview?: string
  turnCount?: number
  lastStatus?: HistoryRunStatus
}

export declare function renamePersistedSession(options: {
  sessionId: string
  title: string
  userId?: string
}): Promise<void>

export declare function resumeAgentSession(
  options: Omit<SessionOptions, 'sessionId' | 'persistence'> & {
    sessionId: string
    historyLimitTurns?: number
  },
): Promise<{
  session: AgentSession
  turns: PersistedTurn[]
  nextCursor: string | null
}>
```

#### 存储与读写方案对比与选型

| 方案 | 优点 | 缺点与风险 | 结论 |
|---|---|---|---|
| A. 每次 listSessions 读取每个 JSONL 头与尾有限窗口 | 零新增磁盘文件，天然兼容全部历史日志 | 每轮需扫尾部并估算统计，100 个大文件下无法低成本获取精确 turnCount 与自定义 title | 仅作兜底回退，不作唯一机制 |
| B. 集中式全局索引文件或 SQLite | 列表查询单次读取 | 引入跨工作区集中写锁竞争，单索引损坏波及全局，违背按会话隔离原则 | 否决 |
| C. 同目录 per-session sidecar 元数据（与 jsonl 同级的 meta.json）+ JSONL 头尾有界回退 | 仍保持每会话目录级隔离；listSessions 只读 1KB 小文件即可拿到 title/预览/turnCount/lastStatus；JSONL 仍为 SSOT，sidecar 缺失或损坏时自动降级从 JSONL 提取摘要 | 需处理原子写入与权限链路校验 | 推荐采用 |

具体落盘与校验规则：

1. **路径与安全边界**：sidecar 文件位于同一项目目录下 `<sessionId>.meta.json`（即与 [sessionStore.ts](../../src/sessionStore.ts#L251) 的 `<sessionId>.jsonl` 同级；`listSessions` 仍只枚举 `*.jsonl` 作为会话存在性权威来源，零孤立 `.meta.json` 污染历史列表；`deletePersistedSession` 同步原子清理关联 `.meta.json`；Runtime 侧受保护目录守卫对 `*.meta.json` 同样直接 `deny`）。
2. **字段与更新时机**：
   - schema 含 `sessionId`、`logId`、`projectKey`、`accountKey?`、`title?`（最大 120 字符，过滤控制字符与孤立代理项）、`firstUserMessagePreview?`、`lastMessagePreview?`（截断至 <= 160 字符）、`turnCount`、`lastStatus`。
   - Runtime 每在 `beginTurnPersistence` 与 `finalizeTurnPersistence` 成功同步 `.jsonl` 提交点之后，best-effort 以同目录临时文件 + `fsync` + `rename` 原子刷新 `<sessionId>.meta.json`（写入失败不阻塞主对话，不影响 JSONL SSOT）。
   - `renamePersistedSession()` 使用同级排他锁保护（避免与活跃 Runtime 写冲突或基于无损重试保护），若会话当前正由本机进程或他进程锁住且 `meta` 更新需跨进程协同，则校验持锁状态或在锁外按独立原子规则写标题并由 Runtime 更新摘要时不覆盖人工 `title`。更简单的做法：**将自定义重命名视为控制面/静态元数据操作，当该 `(sessionId, userId)` 正被活跃持有锁时抛 `session_busy`（或支持 `agentSession.setTitle(title)` 在持有期经安全链路同步写入）**。为保持简洁，建议同时在 `AgentSession` 提供 `setTitle(title)`，而在未打开会话时 `renamePersistedSession()` 走同一套 `acquireSessionLock`（若被他进程持有则返回 `session_busy`）。
3. **向后兼容回退**：若旧日志缺少 `.meta.json` 或 `.meta.json` `logId` 校验不匹配，`listSessions` 自动执行一次**有界读**（从 `headerEndOffset` 向后读不超过 16 KiB 找第一条 `turn.started` 提取 `firstUserMessagePreview`，并从文件尾读不超过 16 KiB 找最后一条 `turn.finished` / `turn.started` 提取 `lastStatus` 与 `lastMessagePreview`，不遍历中间完整消息）。
4. **`resumeAgentSession()` 原子时序**：先内部 `getSessionMessages({ sessionId, userId, limitTurns: historyLimitTurns ?? 20 })` 取得已落盘历史，再调用 `createAgentSession({ ..., sessionId, persistence: 'resume_only' })`；若启动失败直接透传 `AgentSdkError` 并确保无进程或租约泄漏，省去业务方在页面切换时写双阶段回退状态。

---

### 3.4 H4：`SessionManager` 多会话托管与退出回收器

#### 设计目标

将 [examples/electron/main.ts](../../examples/electron/main.ts#L199-L285) 与 [10 Electron 接线 § 3.3](../integration/10-electron-ipc-and-deployment.md#L283-L291) 中业务方重复实现的「互斥创建、多会话表、按 `(sessionId, userId)` 安全删除、`before-quit` 并行销毁」收口为一个可选托管器。

#### 公开接口设计

```ts
export interface SessionManagerOptions {
  maxActiveSessions?: number
  onSessionAdded?: (session: AgentSession) => void
  onSessionRemoved?: (sessionId: string, userId?: string) => void
}

export interface AgentSessionManager {
  openSession(options: SessionOptions): Promise<AgentSession>
  replaceSession(slotKey: string, options: SessionOptions): Promise<AgentSession>
  getSession(sessionId: string, userId?: string): AgentSession | undefined
  listActiveSessions(): SessionState[]
  closeSession(sessionId: string, userId?: string): Promise<void>
  deleteSession(options: { sessionId: string; userId?: string }): Promise<boolean>
  disposeAll(): Promise<void>
}

export declare function createSessionManager(options?: SessionManagerOptions): AgentSessionManager
```

#### 核心不变式（解决宿主并发踩坑）

1. **复合身份键统一由 SDK 规范化**：内部以与 [sessionOwner.ts](../../src/sessionOwner.ts#L101-L103) 同构的 `(resolveAccountKeyFromUserId(userId), sessionId)` 作为池主键；宿主不再自行拼接字符串或额外记录 `Map<sessionId, userId>`（同时 `SessionState` 已补充 `userId`）。
2. **串行创建 / 槽位替换互斥（single-flight）**：
   - 单窗口切换场景调用 `replaceSession('default', nextOptions)` 时，管理器内部排队等待同一槽位进行中的前一次创建/销毁完成，**自动先 `await previous.dispose()` 再创建新会话**，避免双击配置触发两路 `createAgentSession` 相互抢占 `session_busy` 甚至引发孤儿进程。
   - 若正在 `disposeAll()`（应用准备退出），任何在后进入的 `openSession` / `replaceSession` 立即拒绝（`session_closed`），而已在创建途中的 Promise 会等待完成后被立即销毁，彻底消除 `main.ts` 的 `quitting` + `sessionCreation` 样板竞态。
3. **原子先停再删**：`deleteSession({ sessionId, userId })` 自动检查管理器中是否存在匹配的活跃实例；存在则先 `await closeSession(...)` 彻底 `dispose()` 释放 OS 文件锁，再调用 `deletePersistedSession(...)`。
4. **明确不做的事**：`SessionManager` **不共享单个 Runtime 进程给多个线程**，仍然为每个活跃会话持有独立的 `SessionOwner` 与子进程边界，彻底守住崩溃隔离与环境隔离红线。

## 4. 第二梯队（中价值）详细设计

### 4.1 M1：校验函数导出与环境/模型连通性预检

#### 公开接口

```ts
export interface EnvironmentProbeResult {
  platform: NodeJS.Platform
  arch: string
  runtimeExecutable: { ok: boolean; path?: string; error?: string }
  ripgrepExecutable: { ok: boolean; path?: string; error?: string }
  sdkHomeWritable: { ok: boolean; path?: string; error?: string }
  bypassPermissionsPolicy: {
    allowed: boolean
    downgradeReason?: string
  }
}

export interface ModelConnectionProbeResult {
  ok: boolean
  latencyMs: number
  error?: { code: AgentErrorCode; message: string }
}

export declare function validateSessionId(sessionId: unknown): string
export declare function validateUserId(userId: unknown): string | undefined
export declare function validateModelConfig(model: unknown): ModelConfig
export declare function probeEnvironment(options?: { userId?: string }): Promise<EnvironmentProbeResult>
export declare function probeModelConnection(model: ModelConfig): Promise<ModelConnectionProbeResult>
```

#### 实现与安全约束

- **单一校验来源（SSOT）**：`validateSessionId` 直接复用 `validateSessionIdInput`；`validateUserId` 直接复用 `resolveAccountKeyFromUserId` 验证逻辑并原样返回规范验证后的字符串；`validateModelConfig` 直接使用内部 `ModelConfigSchema` 与 `normalizeBaseUrl`（返回规范化后的 `ModelConfig`，非法抛出 `AgentSdkError('invalid_config', ...)`），[examples/electron/main.ts](../../examples/electron/main.ts#L172-L197) 不再维护重复正则。
- **`probeEnvironment()`**：复用 [runtimeResolver.ts](../../src/runtimeResolver.ts#L43-L80) 检查 `loom-runtime` 与同级 `rg`（含 `app.asar.unpacked` 状态与可执行位）、检查账户主目录 `~/.loom/agent-sdk` 链安全及可写性、检查 POSIX `process.getuid?.() === 0 && process.env.IS_SANDBOX !== '1'` 并给出清晰的 `downgradeReason`，**不启动真实模型会话、不产生历史文件**。
- **`probeModelConnection(model)`**：仅在测试连通性时发起最小化无持久化、带 `maxOutputTokens: 1` 的轻探测（直接调用脱敏后的原生 HTTP/SSE 请求或一次性 `ephemeral` 校验，严格限制超时如 10 秒并经 `scrubApiKey` 脱敏返回 `AgentErrorCode` 映射如 `model_auth_error` / `model_rate_limited` / `model_timeout`，不写入 `~/.loom/projects/agent-sdk` 历史列表）。

---

### 4.2 M2：可选 Electron 主进程 IPC 安全适配器（`@loom/agent-sdk/electron`）

#### 设计目标与打包约束

1. **可选子路径原则**：在 `package.json` 新增 `./electron` 导出与 `"peerDependencies": { "electron": ">=28.0.0" }`、`peerDependenciesMeta.electron.optional: true`，并在 `scripts/build-sdk.mjs` 中将 `'electron'` 设为 external。纯 Node.js / 服务端接入方不安装 Electron 时，只要不 `import '@loom/agent-sdk/electron'` 即完全不受影响；`tests/unit/deliveryBuild.test.ts` 保持主入口 zero runtime dependencies 门禁不破。
2. **仅封装安全通道，不侵入凭据磁盘存储**：

```ts
// @loom/agent-sdk/electron
export interface ElectronIpcBridgeOptions {
  ipcMain: Pick<Electron.IpcMain, 'handle' | 'removeHandler'>
  getWindow: () => Electron.BrowserWindow | null
  trustedUrls: string[] | ((url: string) => boolean)
  channelPrefix?: string // 默认 'agent'，即 'agent:send'、'agent:event' 等
  manager: AgentSessionManager
  resolveSessionOptions: (input: Record<string, unknown>) => Promise<SessionOptions> | SessionOptions
}

export interface ElectronIpcBridge {
  dispose(): Promise<void>
}

export declare function bindElectronAgentIpc(options: ElectronIpcBridgeOptions): ElectronIpcBridge
```

3. **内建安全基线（对齐 [10 Electron 接线 § 1](../integration/10-electron-ipc-and-deployment.md#L5-L10)）**：
   - 自动注册与统一校验 `sender === win.webContents`、`senderFrame === win.webContents.mainFrame`、及来源 URL 白名单；
   - 自动白名单校验并暴露 `configure`/`replace`、`send`、`respond`、`cancel`、`getState`、`listSessions`、`getSessionMessages`、`hasPersistedSession`、`deletePersistedSession`、`renameSession` 等标准通道，且**绝不在响应或事件中泄露 `apiKey` 明文**（密钥合并由宿主 `resolveSessionOptions` 注入）；
   - 将活跃会话事件经受信任 `webContents.send(`${prefix}:event`, event)` 推送至渲染层；`dispose()` 自动注销全部 IPC handler 并调用 `manager.disposeAll()`。

---

### 4.3 M3：细粒度工具安全裁剪开关

#### 设计方案

在不破坏「固定 8 工具白名单、禁止自定义工具注入」的前提下，针对希望**允许 AI 在工作区内/外读写代码与检索，但彻底禁止任何 Shell 命令执行**的非容器化桌面客户端，在 `SessionOptions` 增设创建期配置：

```ts
export type SdkBuiltinToolName =
  | 'Read'
  | 'Glob'
  | 'Grep'
  | 'Edit'
  | 'Write'
  | 'Bash'
  | 'AskUserQuestion'
  | 'submit_result'

export interface SessionOptions {
  // ...既有字段
  disableBash?: boolean
  // 或二选一：allowedTools?: ReadonlyArray<SdkBuiltinToolName>（建议优先简洁字段 disableBash?: boolean）
}
```

#### 实现与安全边界

- 优先推荐 **`disableBash?: boolean`**（默认 `false`；或允许从固定 8 工具集剔除可选执行工具 `Bash`/`Edit`/`Write`），避免引入 `allowedTools` 与文档既有「禁止传入自定义 `allowedTools` 扩展权限」语义混淆。
- [ThreadStartParamsSchema](../../src/protocol/v1.ts#L79) 新增 `disableBash: z.boolean().optional()`；[directProviderRpc.ts](../../runtime/icode/src/cli/directProviderRpc.ts) 仍严格拒绝外部传任意 `allowedTools` 白名单扩权；Runtime [appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L298-L303) 构造本 thread 工具池时若 `disableBash === true` 直接过滤掉 `Bash`（比在审批层每次拦截更干净：模型工具列表完全看不见 `Bash`，减少无效重试且行为对齐 Windows 平台既有的 `Bash` 剔除策略）。

## 5. 数据流与模块关系概览

```mermaid
flowchart TD
  Renderer["渲染层 UI (@loom/agent-sdk/state)"]
  Main["宿主主进程 / Electron IPC (@loom/agent-sdk/electron)"]
  Manager["SessionManager (并发锁/账号槽位/原子删/before-quit)"]
  Owner["SessionOwner (subscribe/run/pendingInteractions/reason)"]
  Store["SessionStore (.jsonl + .meta.json sidecar)"]
  Probe["校验与自检 (validate*/probeEnvironment/probeModel)"]
  Runtime["loom-runtime (permissionMode + reason + disableBash)"]

  Renderer <-->|"纯事件与快照 / IPC"| Main
  Main --> Manager
  Main --> Probe
  Manager --> Owner
  Manager --> Store
  Owner <-->|"stdin/stdout v1 RPC"| Runtime
  Runtime -.->|"原子同步 journal 与 meta"| Store
```

## 6. 建议分阶段实施顺序与验收清单

遵循最小增量切片、避免破坏已有 `0.1.0` 接入契约的演进原则，建议按三个阶段独立交付：

### 阶段 1：非破坏性高频减负（优先推荐）

- **范围**：
  1. `SessionState` 补齐 `pendingInteractions: PendingInteraction[]`、`userId`、`workspaceRoot`、`createdAt`；
  2. Runtime 打通 `permission_request.reason`（H2 一部分）；
  3. `AgentSession` 新增 `subscribe()`、`run()`、`waitForRun()`，并将 `SessionOptions.onEvent` 变为可选；
  4. 新增零 Node 依赖导出 `@loom/agent-sdk/state`（H1 状态归并器）与根导出 `validateSessionId` / `validateUserId` / `validateModelConfig`（M1 部分）。
- **核心验收**：
  - 并行触发 2 个 `Bash` / `Write` 审批后重新调用 `getState()`，验证 `pendingInteractions.length === 2`；
  - 分别对 `.git/config` 写入、工作区外 `Read`、`Bash` 验证 `PendingInteraction.reason` 非空且已脱敏；
  - 在仅支持浏览器 API 的环境导入 `@loom/agent-sdk/state`，验证打包结果无 `node:*` 与 `zod` 引用且能正确归并多轮流式文本与历史水合；
  - 验证 `session.run()` 在正常结束、`dispose()`、Runtime 崩溃三种状态下均能确定收敛且不悬挂；
  - `npm run pack:delivery` 与现有全部门禁通过，所有旧用法零修改向后兼容。

### 阶段 2：历史摘要与多会话托管

- **范围**：
  1. `PersistedSessionSummary` 摘要字段与 `.meta.json` 衍生元数据、`renamePersistedSession()`、`AgentSession.setTitle()`、`resumeAgentSession()`（H3）；
  2. `createSessionManager()`（H4）；
  3. `probeEnvironment()` 与 `probeModelConnection()`（M1 其余部分）。
- **核心验收**：
  - 构造 10 年/历史格式不含 `.meta.json` 的真实 `version: 1` `.jsonl` 日志文件与新生成日志并存，验证 `listSessions()` 均能返回摘要与 `lastStatus`；损坏 `.meta.json` 或伪造 `logId` 时安全回退 JSONL 且不污染列表；
  - 模拟连续并发调用 `manager.replaceSession('tab-1', ...)` 与退出前并发 `disposeAll()`，验证零 `session_busy` 误报、零孤儿子进程残留；
  - 在缺 `rg`、`noexec` 模拟权限、POSIX root 无 sandbox 下验证 `probeEnvironment()` 准确报告问题且不写任何 `~/.loom/projects/agent-sdk` 脏记录。

### 阶段 3：Electron 可选适配器与工具裁剪

- **范围**：
  1. 新增 `@loom/agent-sdk/electron` 标准化 IPC 安全适配子路径（M2）；
  2. 新增 `SessionOptions.disableBash?: boolean`（M3）；
  3. 同步精简 [examples/electron/main.ts](../../examples/electron/main.ts) 与 [examples/electron/renderer.js](../../examples/electron/renderer.js) 及全套集成文档。
- **核心验收**：
  - 未安装 `electron` 的纯 Node.js 环境安装 `.tgz` 并 `import '@loom/agent-sdk'` 与 `'@loom/agent-sdk/state'` 正常通过；
  - Electron 冒烟测试验证跨 Frame / 非法来源 URL IPC 调用被适配器拒绝，`before-quit` 在建会话期间安全回收；
  - 开启 `disableBash: true` 启动真实 Runtime，确认向模型请求携带的工具列表不含 `Bash`，即使设置 `permissionMode: 'bypassPermissions'` 也不会向模型暴露 shell 执行入口。
