# SDK 宿主减负与下放能力设计

日期 2026-11-18。设计基线为 `main`（`904ce86` / 源于 `feat/permission-mode` `042e58c`）。本文记录经仓库现有实现与 Electron 示例接入审查后，建议继续下放到 `@loom/agent-sdk` 的高、中价值通用能力、接口契约、实现约束与分阶段实施规划；本文为设计规范，不包含未获授权的代码修改。

## 1. 背景与现状痛点

当前 SDK 已承担子进程隔离、密钥内存注入与脱敏、私有 `v1` 控制协议、行业资料只读守卫、`permissionMode` 权限开关、结构化成果校验及持久化历史读写删能力。但在排查接入示例代码 [main.ts](../../examples/electron/main.ts)、[renderer.js](../../examples/electron/renderer.js) 及集成文档 [05 事件流](../integration/05-events-and-message-formats.md)、[07 人机交互](../integration/07-interactions-and-human-in-the-loop.md)、[10 Electron 接线](../integration/10-electron-ipc-and-deployment.md)、[11 会话历史与隔离](../integration/11-session-history-and-isolation.md) 后，业务宿主仍不得不重复编写大量与产品业务无关、且极易产生并发或边界缺陷的样板代码：

1. 多会话互斥与退场回收分散在业务侧：宿主必须自建 `sessionCreation` 互斥锁、按 `(sessionId, userId)` 自建映射表（因为 `AgentSession` 不直接返回 `userId`），在删除历史前手动比对并释放活跃会话，还要在 `before-quit` 中处理创建中 Promise 与批量回收竞态。
2. 状态快照与事件归并需要各家自研：文档 [05 事件流](../integration/05-events-and-message-formats.md#L80-L246) 要求每家接入方复制约 170 行状态归并代码（用户消息占位 ID 回绑、增量文本覆盖、工具卡片归并、交互关闭恢复状态）；且 [SessionState.activeRun.pendingInteraction](../../src/types.ts#L246) 为单数引用，并行多交互挂起时仅返回第一条。
3. 历史列表缺少可读摘要：当前 [PersistedSessionSummary](../../src/types.ts#L256-L261) 仅含 `sessionId`、`workspaceRoot`、`createdAt`、`updatedAt`，导致界面只能展示短 ID 与目录名；要展示标题或首句预览，宿主不得不针对列表逐条额外调用 `getSessionMessages()`。
4. 交互与单轮运行能力分散：审批请求事件尚未传递人类可读 `reason` 风险说明，前端需自行解析工具参数；非 UI 脚本等待单轮结束需自行用 `Promise` 封装 `run.completed` 与 `unavailable` 监听；表单预校验需复制 `userId` 与 `sessionId` 正则规则。

## 2. 下放范围与架构边界（SSOT 原则）

### 2.1 下放能力分级总览

| 编号 | 能力名称 | 价值分级 | 目标形态与导出位置 | 解决的核心接入痛点 |
|---|---|---|---|---|
| H1 | 全量挂起交互与状态归并器 | 高 | SessionState 新增字段，新增子路径 @loom/agent-sdk/state | 解决并行审批恢复漏项，消除 170 行手抄事件与历史水合归并代码 |
| H2 | 审批原因填充、subscribe 与 run | 高 | Runtime reason 打通，AgentSession 新增方法 | 避免前端解析工具 JSON 猜风险，支持多订阅者与 Promise 级单轮调用 |
| H3 | 历史摘要、重命名与一键续聊 | 高 | 扩展 PersistedSessionSummary，新增维护 RPC 重命名与 resume 封装 | 消除侧边栏列表逐条反查正文，消除预览后续聊竞态与失败回退样板 |
| H4 | SessionManager 与会话元信息 | 高 | 根入口导出 createSessionManager，扩展 SessionState 元数据 | 统一解决并发创建锁、按账号映射、先停再删与退出全量回收 |
| M1 | 公共校验函数与环境连通性自检 | 中 | 根入口导出校验辅助与 probeEnvironment / probeModelConnection | 消除表单正则复制，提供打包后权限、noexec 与模型鉴权无痕预检 |
| M2 | Electron IPC 安全适配器 | 中 | 新增可选子路径 @loom/agent-sdk/electron | 封装 sender 与 frame 校验、标准句柄注册与 quit 保护，保持零强依赖 |
| M3 | 创建期工具安全裁剪开关 | 中 | SessionOptions 新增可选 disableBash | 允许非容器场景在放行工作区读写的同时彻底禁用 Bash（禁止扩充工具） |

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
// 1. src/types.ts（向下兼容既有字段，扩展只读快照字段）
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

#### 实现与构建打包门禁闭环

- **快照稳定顺序与兼容**：`pendingInteractions` 固定按 Runtime 请求到达顺序升序排列，`pendingInteraction` 保持兼容语义并恒等于 `pendingInteractions[0]`；无挂起时为空数组 `[]`，整份返回值经 `structuredClone` 深拷贝防外部篡改。`workspaceRoot` 与 `createdAt` 属于新增只读字段，生产消费方向下兼容；阶段 1 需同步更新既有文档中 [03 生命周期与状态机](../integration/03-lifecycle-and-state-machine.md) 及精确断言全量 `SessionState` 的单测。
- **零 Node 依赖约束**：`@loom/agent-sdk/state` 源码（如 `src/state/`）严禁引入任何 `node:*` 模块、`zod` 运行时或文件系统接口，仅使用纯 TypeScript 类型与纯函数变换。
- **构建脚本与多入口打包门禁改造（必须随阶段 1 同步修改）**：
  1. `package.json` 的 `exports` 新增 `"./state"`（与阶段 3 新增的 `"./electron"`），分别映射对应的 `types`（`import`/`require`）、`dist/esm/*.js` 与 `dist/cjs/*.js`。
  2. [build-sdk.mjs](../../scripts/build-sdk.mjs) 增加 `./src/state/index.ts`（及 `./src/electron/index.ts`）构建步骤；其中 `state` 目标禁止 Node 内置依赖，`electron` 须配置 `--external:electron`。
  3. [bundle-declarations.mjs](../../scripts/bundle-declarations.mjs#L7-L73) 改造为按公开入口清单（`index.d.ts`、`state.d.ts`、可选 `electron.d.ts`）分别聚合引用类型、扁平化声明文件后，再删除内部子模块 `.d.ts`，不再硬编码清空非 `index.d.ts` 文件。
  4. [pack-delivery.mjs](../../scripts/pack-delivery.mjs#L91) 将 `forbidden` 过滤中的单入口正则改为明确白名单 `^package\/dist\/(esm|cjs)\/(?:index|state|electron)\.d\.ts$`，并同步更新 [deliveryBuild.test.ts](../../tests/unit/deliveryBuild.test.ts) 验证各导出子路径能在无外部依赖情况下独立加载与通过 TS 检查。
- **与既有文档收敛**：落地后，[05 事件流](../integration/05-events-and-message-formats.md#L110) 中的手抄归并代码替换为直接引用 `@loom/agent-sdk/state`。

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
  - 目录外读写或 `Glob` 越界：提取 `result.message`（禁止暴露无必要敏感细节），经 `v1` `permission_request.reason` 下发，并在 SDK 侧经 `scrubApiKey()` 再过滤一次。
- **保留 `SessionOptions.onEvent` 必填（防静默卡死）与 `subscribe()` 多播**：
  - `SessionOptions.onEvent` **继续保持必填**，避免接入方仅调用 `run()` 却未配置任何监听，在触发 `interaction.requested` 时因无人响应而导致无限等待。
  - `SessionOptions.onEvent` 在 `SessionOwner` 初始化时自动登记为首个监听器；`subscribe(listener)` 追加广播监听器并返回幂等退订函数 `() => void`。所有监听器共享相同的「内部状态先更新、再同步遍历投递、独立 `try/catch` 隔离异常并记录脱敏 `diagnostic`」语义，单个监听器异常或自我退订不影响同轮后续监听器派发。
- **`run(input)` 与 `waitForRun(runId)` 收敛及竞态消除规则**：
  - `run(input)` 与 `send(input)` 沿用同一并发互斥门控：若当前已有 `activeRun !== null` 或持久化锁定/已关闭/不可用，立即同步或拒绝返回对应 `session_busy` / `session_persistence_failed` / `session_closed` / `runtime_crashed` 错误。
  - `run(input)` 在创建 `ActiveRunState` 的同一执行路径内直接持有并关联该轮结果收敛 Promise（不得先 `await send()` 返回后再按 `runId` 二次查询，从而彻底消除快速结束模式下 `activeRun` 已被清算的竞态窗口）。
  - `SessionOwner` 在内存中维护最近有限数量（例如 8 条）已终结 Run 的有界 `completedRunResults` 映射表，供 `waitForRun(runId)` 在对应 Run 刚刚结束并清空 `activeRun` 后依然能够幂等读取该轮 `RunResult`；超出保留窗口或不存在的 `runId` 抛出 `invalid_config`。
  - 若运行期间会话崩溃（`unavailable`）或被调用 `dispose()`，`finalizeActiveRun` 会确保触发唯一终态，`run()` / `waitForRun()` 同步收敛返回 `status` 为 `'failed'` 或 `'interrupted'` 的 `RunResult`，绝不永久悬挂。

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

export interface AgentSession {
  // ...既有方法
  setTitle(title: string): Promise<void>
}

export declare function resumeAgentSession(
  options: Omit<SessionOptions, 'persistence'> & {
    sessionId: string
    historyLimitTurns?: number
  },
): Promise<{
  session: AgentSession
  turns: PersistedTurn[]
  nextCursor: string | null
}>
```

#### 存储、单写入者守卫与读写回退方案

| 方案 | 优点 | 缺点与风险 | 结论 |
|---|---|---|---|
| A. 每次 listSessions 读取每个 JSONL 头与尾有限窗口 | 零新增磁盘文件，天然兼容全部历史日志 | 每轮需扫尾部并估算统计，100 个大文件下无法低成本获取精确 turnCount 与自定义 title | 仅作兜底回退，不作唯一机制 |
| B. 集中式全局索引文件或 SQLite | 列表查询单次读取 | 引入跨工作区集中写锁竞争，单索引损坏波及全局，违背按会话隔离原则 | 否决 |
| C. Runtime 单写入者维护 per-session meta.json + JSONL 头尾有界回退 | 仍保持每会话目录级隔离与 Runtime 单写入者；listSessions 只读小文件即可拿到 title、摘要、turnCount 与 lastStatus；JSONL 仍为 SSOT | 需严格对齐清理路径、符号链接守卫与旧日志字段语义 | 推荐采用 |

具体落盘与边界守卫规则：

1. **保持 Runtime 单写入者（严禁 Node SDK 侧直接写入项目存档目录）**：
   - sidecar 文件位于同一项目目录下 `<sessionId>.meta.json`（与 `<sessionId>.jsonl` 同级）。Runtime 每在 `beginTurnPersistence` 与 `finalizeTurnPersistence` 成功同步 `.jsonl` 提交点之后，在既有 OS 会话锁内以同目录临时文件 + `fsync` + `rename` 原子更新 `<sessionId>.meta.json`（仅记录非敏感摘要，写入失败不影响 `.jsonl` 提交且不阻塞对话；更新摘要时保留既有自定义 `title`）。
   - **重命名写路径与活跃并发处理**：
     - 活跃会话调用 `agentSession.setTitle(title)` 时，通过已有控制面（新增 `v1` 内部 RPC `thread/setTitle`）交由持锁中的 Runtime 在锁内更新 `<sessionId>.meta.json`。
     - 非活跃会话调用 `renamePersistedSession({ sessionId, title, userId })` 时，**完全复刻 [deletePersistedSessionState](../../src/sessionOwner.ts#L125-L197) 的架构模式**：Node 侧仅作只读预检（检查本进程活跃租约及日志存在性；不存在则报 `session_not_found`，正被使用则直接报 `session_busy`），随后拉起短命维护 Runtime 调用内部 `session/rename` RPC，在 Runtime 的 `acquireSessionLock` 保护下校验日志头身份并原子写入 `.meta.json`。`title` 统一校验：非空非纯空白、过滤控制字符/零宽字符/孤立代理项、长度不超过 120 字符（非法抛 `invalid_config`）。
     - **与列表排序解耦**：更新 `title` 只修改 `<sessionId>.meta.json`，**不更改 `<sessionId>.jsonl` 的文件 `mtimeMs`**，因此重命名标题不会导致历史会话列表顺序突然跳变。
2. **安全读取与防残留闭环**：
   - `listSessions` 仍只以枚举合格 `*.jsonl` 作为会话存在性的唯一权威依据，零孤立 `.meta.json` 污染列表。
   - 打开 `<sessionId>.meta.json` 读取时，必须使用 `lstatSync` 检查为非符号链接、非目录且大小有界（如 `<= 16 KiB`）的普通文件，并用 Zod strict schema 校验 `sessionId`、`logId`、`projectKey`、`accountKey` 与当前 `.jsonl` 日志头完全一致；若损坏、为非法符号链接或 `logId` 不匹配，**单项容错静默降级**到步骤 3 的 JSONL 回退路径，绝不导致整个 `listSessions()` 崩溃或读穿外部 symlink。
   - **清理与新建防脏残留闭环**：扩展 [sessionOwner.ts](../../src/sessionOwner.ts#L164-L168) 的存在性检测、[sessionJournal.ts](../../runtime/icode/src/cli/sessionJournal.ts#L1184-L1205) 的 `deletePersistedSessionUnderLock` 以及建档/恢复检查逻辑，一并清理或核查 `<sessionId>.meta.json` 及 `.meta.json.tmp.*`，避免删档或强杀后同 `sessionId` 重建读到残留旧标题。
3. **旧 `version: 1` 日志向后兼容回退**：当既有历史 `.jsonl` 没有 `<sessionId>.meta.json`（或侧文件失效）时，`listSessions` 执行有界读（从 `headerEndOffset` 向后读不超过 16 KiB 找第一条 `turn.started` 提取 `firstUserMessagePreview`，并从文件尾向前回溯不超过 16 KiB 找最后一条 `turn.finished` / `turn.started` / `message.completed` 提取 `lastStatus` 与 `lastMessagePreview`）。**回退模式下不扫描全文件中间轮次，因此 `turnCount` 显式返回 `undefined`**，保证 O(1) 有界读取延迟。
4. **`resumeAgentSession()` 原子时序**：完整透传 `SessionOptions` 全部允许参数（含 `workspaceRoot`、`outputDir`、`model`、`instructions`、`domainKnowledgeDir`、`permissionMode`、`userId`、`onEvent` 及阶段 3 若启用的 `disableBash`），仅固定强制 `persistence: 'resume_only'`。先内部调用 `getSessionMessages({ sessionId, userId, limitTurns: historyLimitTurns ?? 20 })` 拉取展示首页历史，再启动会话；任一步失败均原子回滚不残留进程或租约。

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
  getSessionBySlot(slotKey: string): AgentSession | undefined
  listActiveSessions(): SessionState[]
  closeSession(sessionId: string, userId?: string): Promise<void>
  deleteSession(options: { sessionId: string; userId?: string }): Promise<boolean>
  disposeAll(): Promise<void>
}

export declare function createSessionManager(options?: SessionManagerOptions): AgentSessionManager
```

#### 核心不变式（消除键域失步与并发竞态）

1. **单一主索引与槽位别名双向同步**：
   - 池内部以 [sessionOwner.ts](../../src/sessionOwner.ts#L101-L103) 同构的 `(resolveAccountKeyFromUserId(userId), sessionId)` 作为**唯一主索引键**。
   - `slotKey`（如单窗口模式的 `'main'` 或页签 ID）仅维护在独立的双向别名索引 `slotToPrimaryKey` 中，遵循两条强约束：
     - 当 `replaceSession(slotKey, nextOptions)` 被调用时，管理器内部对该 `slotKey` 串行排队：等待进行中的同槽位变更完成，先 `await` 关闭旧绑定主索引对应的会话，解除旧双向映射后再创建新会话并建立新双向映射；如果目标 `(accountKey, nextOptions.sessionId)` 此时已被**另一不同槽位或 `openSession()`** 占用，立即抛出 `session_busy`，绝不跨槽抢占或造成双别名指针。
     - 调用 `closeSession()` 或 `deleteSession()` 释放会话时，**同步清理指向该主索引的任意 `slotKey` 绑定**，确保主索引与槽位别名零失步。
2. **串行互斥与退场回收**：
   - `maxActiveSessions` 超限时的回收规则：仅当存在处于空闲态（`getState().activeRun === null`）的最久未访问会话时，先将其 `dispose()` 后腾出配额；**若所有在池会话均有在途 Run（`activeRun !== null`），按 `fail-closed` 直接抛出 `session_busy`**，绝不悄悄中断正在执行工具的对话。
   - 调用 `disposeAll()` 后，管理器立刻切换为关闭态：任何后续进入的 `openSession` / `replaceSession` 直接 reject `session_closed`；正在创建中的 Promise 在 resolve 后会被立刻回收 `dispose()`，然后并发 `Promise.allSettled` 销毁全部剩余活跃实例，完全替代宿主手写的 `quitting` + `sessionCreation` 样板。
3. **原子先停再删**：`deleteSession({ sessionId, userId })` 若在本管理器内匹配到活跃会话，先执行 `await closeSession(...)` 彻底释放子进程与 OS 文件锁，再调用 `deletePersistedSession(...)`。
4. **进程级边界不变**：`SessionManager` **不共享单个 Runtime 进程给多个线程**，依然确保每会话独占 `SessionOwner` 与独立子进程隔离。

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
- **`probeModelConnection(model)`（明确最小直连探测范围）**：在 SDK 侧通过 `validateModelConfig(model)` 归一化后，向 `${baseUrl}/v1/messages` 发起一次最小直连 HTTP 请求（`max_tokens: 1`、关闭 thinking、不传递任何工具、严格 10s 超时、**显式配置 `redirect: 'manual'` 禁止 HTTP 重定向以防止将 `x-api-key` 发往非目标主机**、响应与报错经 `scrubApiKey()` 脱敏并复用既有的 HTTP 状态码向 `AgentErrorCode` 映射），不写任何 `~/.loom/projects/agent-sdk` 存档。文档与注释明确标定：该预检仅证明「当前主进程网络可达、TLS 信任正常、API Key 鉴权与 Model 名可用」，**不能替代真实 Runtime 与工具循环验收**（例如宿主自定义 CA、代理环境变量差异仍以隔离 Runtime 实测为准）。

---

### 4.2 M2：可选 Electron 主进程 IPC 安全适配器（`@loom/agent-sdk/electron`）

#### 设计目标与打包约束

1. **可选子路径原则**：在 `package.json` 新增 `./electron` 导出与 `"peerDependencies": { "electron": ">=28.0.0" }`、`peerDependenciesMeta.electron.optional: true`，并在 [build-sdk.mjs](../../scripts/build-sdk.mjs) 中将 `'electron'` 设为 external。纯 Node.js / 服务端接入方不安装 Electron 时，只要不 `import '@loom/agent-sdk/electron'` 即完全不受影响；[deliveryBuild.test.ts](../../tests/unit/deliveryBuild.test.ts) 保持主入口 zero runtime dependencies 门禁不破。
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
   - 自动注册与统一校验 `sender === win.webContents`、`senderFrame === win.webContents.mainFrame` 及来源 URL 白名单；
   - 自动白名单校验并暴露 `configure`/`replace`、`send`、`respond`、`cancel`、`getState`、`listSessions`、`getSessionMessages`、`hasPersistedSession`、`deletePersistedSession`、`renameSession` 等标准通道，且**绝不在响应或事件中泄露 `apiKey` 明文**（密钥合并由宿主 `resolveSessionOptions` 注入）；
   - 将活跃会话事件经受信任 `webContents.send(`${prefix}:event`, event)` 推送至渲染层；`dispose()` 自动注销全部 IPC handler 并调用 `manager.disposeAll()`。

---

### 4.3 M3：细粒度工具安全裁剪开关

#### 设计方案

在不破坏「固定 8 工具白名单、禁止自定义工具注入」的前提下，针对希望**允许 AI 在工作区内/外读写代码与检索，但彻底禁止任何 Shell 命令执行**的非容器化桌面客户端，在 `SessionOptions` 增设创建期配置：

```ts
export interface SessionOptions {
  // ...既有字段
  disableBash?: boolean
}
```

#### 实现与安全边界

- 仅暴露布尔裁剪开关 `disableBash?: boolean`（默认 `false`），避免引入开放式工具名列表与「禁止传入自定义 `allowedTools` 扩展权限」语义混淆。
- [ThreadStartParamsSchema](../../src/protocol/v1.ts#L79) 新增 `disableBash: z.boolean().optional()`；[directProviderRpc.ts](../../runtime/icode/src/cli/directProviderRpc.ts) 仍严格拒绝外部传入任何扩展工具白名单；Runtime [appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L298-L303) 构造本 thread 工具池时若 `disableBash === true` 直接过滤掉 `Bash`（对齐 Windows 平台既有的 `Bash` 剔除路径，模型工具列表完全看不见 `Bash`，减少无效重试）。
- **与持久化恢复交叉语义**：`disableBash` 仅作用于本次会话运行时工具可见集；若对一个早期曾执行过 `Bash` 的持久化会话以 `disableBash: true` 恢复续聊，仅禁用后续轮次的 `Bash` 工具，不会改写或删除历史消息中已记录的旧对话与上下文条目。

## 5. 数据流与模块关系概览

```mermaid
flowchart TD
  Renderer["渲染层 UI (@loom/agent-sdk/state)"]
  Main["宿主主进程 / Electron IPC (@loom/agent-sdk/electron)"]
  Manager["SessionManager (单一主索引/槽位别名/空闲LRU/disposeAll)"]
  Owner["SessionOwner (subscribe/run/pendingInteractions/reason)"]
  Store["SessionStore (只读列表 + 16KiB 回退 + meta校验)"]
  Probe["校验与自检 (validate*/probeEnvironment/probeModelConnection)"]
  Runtime["loom-runtime (单写入者 journal+meta / permissionMode / reason / disableBash)"]

  Renderer <-->|"纯事件与快照 / IPC"| Main
  Main --> Manager
  Main --> Probe
  Manager --> Owner
  Manager --> Store
  Owner <-->|"stdin/stdout v1 RPC"| Runtime
  Runtime -.->|"OS锁内原子写 journal 与 meta"| Store
```

## 6. 建议分阶段实施顺序与验收清单

遵循最小增量切片、避免破坏已有 `0.1.0` 接入契约的演进原则，建议按三个阶段独立交付：

### 阶段 1：非破坏性高频减负（优先推荐）

- **代码范围**：
  1. `SessionState` 补齐 `pendingInteractions: PendingInteraction[]`（按到达时间升序，保持 `pendingInteraction` 为首项）、`userId`、`workspaceRoot`、`createdAt`；
  2. Runtime 打通 `permission_request.reason` 并经 `scrubApiKey()` 脱敏（H2 一部分）；
  3. 保持 `SessionOptions.onEvent` 必填，在 `AgentSession` 新增 `subscribe()`、`run()`、`waitForRun()` 与最近 8 轮结果环形缓存；
  4. 新增零 Node 依赖导出 `@loom/agent-sdk/state`（H1）与根导出 `validateSessionId` / `validateUserId` / `validateModelConfig`（M1 部分）；
  5. 同步改造 [build-sdk.mjs](../../scripts/build-sdk.mjs)、[bundle-declarations.mjs](../../scripts/bundle-declarations.mjs)、[pack-delivery.mjs](../../scripts/pack-delivery.mjs)、`package.json` `exports` 及 [deliveryBuild.test.ts](../../tests/unit/deliveryBuild.test.ts)；
  6. 同步更新 [02 初始化与配置](../integration/02-initialization-and-configuration.md)、[03 生命周期与状态机](../integration/03-lifecycle-and-state-machine.md) 与 [05 事件流](../integration/05-events-and-message-formats.md)。
- **核心验收**：
  - 并行触发 2 个 `Bash` / `Write` 审批后调用 `getState()`，验证 `pendingInteractions` 长度为 2、顺序与触发一致且 `pendingInteraction === pendingInteractions[0]`；
  - 分别对 `.git/config` 写入、工作区外 `Read`、`Bash` 验证 `PendingInteraction.reason` 非空且不含凭据明文；
  - 在无 `node:*` 的浏览器模拟环境中打包引入 `@loom/agent-sdk/state`，验证包内零 `node:*` 与 `zod` 运行时依赖；
  - 验证 `session.run()` 在快速返回、在途 `session_busy` 拒绝、`dispose()`、Runtime 崩溃状态下均确定收敛，`waitForRun()` 可幂等读取刚完成轮次；
  - `npm run pack:delivery`（含多 `.d.ts` 白名单、声明扁平化及 CJS/ESM 导入检查）与全量 `npm test` 通过。

### 阶段 2：历史摘要与多会话托管

- **代码范围**：
  1. `PersistedSessionSummary` 摘要字段与 Runtime 单写入 `<sessionId>.meta.json`、`session/rename` 与 `thread/setTitle` RPC、`renamePersistedSession()`、`AgentSession.setTitle()`、`resumeAgentSession()`（H3）；
  2. `createSessionManager()`（H4）；
  3. `probeEnvironment()` 与 `probeModelConnection()`（M1 其余部分）；
  4. 同步更新 [11 会话历史与隔离](../integration/11-session-history-and-isolation.md) 与 [09 错误与排错](../integration/09-errors-and-troubleshooting.md)。
- **核心验收**：
  - 构造不含 `.meta.json` 的旧 `version: 1` `.jsonl` 日志、包含多轮对话的大日志文件与新生成日志并存，验证 `listSessions()` 在无 `.meta.json` 回退时能准确返回首尾预览与 `lastStatus`、`turnCount` 为 `undefined`；验证 symlink 伪造 `.meta.json` 或 `logId` 失配时安全降级、不读取外部目标，且重命名标题不改变 `.jsonl` 排序权重、删档彻底清除 `.meta.json` 与临时碎文件；
  - 验证同一 `(accountKey, sessionId)` 跨 `slotKey` 与 `openSession()` 冲突时抛出 `session_busy`，并发 `replaceSession()` 与 `disposeAll()` 零孤儿进程；验证 `maxActiveSessions` 满额时仅回收闲置会话、全部繁忙时 `fail-closed` 报 `session_busy`；
  - 在缺 `rg`、`noexec` 权限、POSIX `root` 无 sandbox 下验证 `probeEnvironment()` 准确告警；对受控 HTTP 本地端验证 `probeModelConnection()` 拒绝 3xx 重定向、401 映射 `model_auth_error` 且零历史残片生成。

### 阶段 3：Electron 可选适配器与工具裁剪

- **代码范围**：
  1. 新增 `@loom/agent-sdk/electron` 标准化 IPC 安全适配子路径并更新打包声明/导出配置（M2）；
  2. 新增 `SessionOptions.disableBash?: boolean`（M3）；
  3. 同步精简 [examples/electron/main.ts](../../examples/electron/main.ts) 与 [examples/electron/renderer.js](../../examples/electron/renderer.js) 及 [06 工具与权限](../integration/06-tools-and-permissions.md)、[10 Electron 接线](../integration/10-electron-ipc-and-deployment.md)。
- **核心验收**：
  - 未安装 `electron` 的纯 Node.js 环境安装 `.tgz` 并导入 `@loom/agent-sdk` 与 `@loom/agent-sdk/state` 正常通过；
  - Electron 冒烟测试验证跨 Frame / 非法来源 URL IPC 调用被适配器拒绝，`before-quit` 在建会话期间安全回收；
  - 开启 `disableBash: true` 启动真实 Runtime（包含从旧含 Bash 历史会话以 `resume_only` 恢复），确认模型工具池不含 `Bash`，即使设置 `permissionMode: 'bypassPermissions'` 也不暴露 shell 执行入口。
