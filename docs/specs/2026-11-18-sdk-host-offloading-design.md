# SDK 宿主减负与下放能力设计

日期 2026-11-18。实现基线为 `904ce86`。本文定义首批 SDK 接入减负范围及后续实施验收。

## 1. 首批范围

SDK 负责由自身会话状态、轮次终态、日志锁和 Runtime 进程决定的行为。接入方负责窗口与账户授权、凭证与配置、IPC 通道、界面和业务校验。首批以现有 Electron 示例为验收对象，每项能力都对应可以删掉的接入代码。

| 能力 | Electron 示例可删掉的逻辑 |
|---|---|
| 在途状态恢复 | 主进程和渲染层各自生成、回绑、撤销用户消息临时 ID，刷新时只恢复第一条挂起交互的分支 |
| 单轮结果等待 | 冒烟脚本轮询事件队列寻找轮次终态的循环 |
| 续聊首页 | 渲染层在恢复前预读首页、主进程恢复后再次读首页、用预读数据回填界面及处理两次结果差异的分支 |
| 最小会话托管 | 主进程自行维护创建 Promise、替换时手动销毁旧实例、退出时等待迟到的创建并再次清理 |

接入路径复用现有根入口、`AgentSession`、`SessionState` 和事件流。SDK 提供在途快照及其后续增量，宿主保留已结束对话的展示缓存，通过自己的 UI 和 IPC 使用这些数据。

## 2. 在途状态恢复

[当前 SessionOwner](../../src/sessionOwner.ts#L748) 只在快照中暴露第一条挂起交互和在途工具标识，已经收到的流式文本保留在 SDK 内部。[Electron 启动恢复](../../examples/electron/renderer.js#L1030) 从宿主历史缓存和该快照恢复页面。

- 在 `SessionState.activeRun` 中提供接纳后可用的 `userMessage`、当前轮次的 `assistantMessages`、运行中工具的参数和有界进度预览，以及全部 `pendingInteractions`。消息和工具分别沿用 `messageId` 和 `toolUseId`。助手最终全文覆盖同 ID 的增量文本。交互按请求到达顺序返回，`pendingInteraction` 保持为首项，无挂起时 `pendingInteractions` 返回空数组。
- 在现有 `run.state` 的 `started` 事件携带与快照同形的 `userMessage`，包含 `messageId` 和 `text`。用户消息沿用现有日志 `turn.started.messageId` 与 `runId` 一致的约定。Electron 示例在接纳后展示该消息，发送失败时由界面提示并按需回填输入。
- 为每个 SDK 会话实例分配独立的 `sessionInstanceId`。公开事件携带实例标识和从 1 开始的递增 `sequence`，快照同样携带实例标识及最后已反映的事件序号，初始为 0。事件派发前完成对应状态更新，`getState()` 返回独立副本。
- 渲染层在请求快照或切换会话前开始缓冲事件。主进程在同一个同步步骤捕获展示历史与 SDK 快照。渲染层按消息 ID 合并快照及展示历史，以 IPC 响应绑定实例，然后按序应用该实例序号大于快照的事件。主进程缓存已接纳的用户消息和已完成的助手消息，避免在取快照前轮次刚结束时丢失正文。

**验收** 删除 [主进程发送逻辑](../../examples/electron/main.ts#L447)中的临时消息记录、回绑和回滚，以及[渲染层发送逻辑](../../examples/electron/renderer.js#L986)中的 `localMsgSeq` 和对应 DOM 节点回绑。刷新和[返回实时会话](../../examples/electron/renderer.js#L252)共用 SDK 快照恢复路径，显示所有挂起审批或提问、正在输出的文本和运行中的工具。覆盖快照应答到达前收到新事件、取快照前轮次刚结束、同一 `sessionId` 替换实例三种情况，界面正文和交互卡片各出现一次，刷新期间在途轮次继续执行。

## 3. 单轮结果等待

在 `AgentSession` 上增加 `run(input: { text: string }): Promise<RunResult>`。`send()` 继续表示轮次已接纳，供交互式发送使用。`run()` 复用同一准入流程，在轮次创建时绑定结果等待器，避免快速完成时再按 ID 查找结果。

- 输入无效、会话忙、持久化准入失败，以及准入前关闭或 Runtime 退出，沿用 `send()` 的错误并拒绝 Promise。未接纳的轮次沿用现有事件语义。
- 已接纳的轮次以现有唯一终态产生的 `RunResult` 结算，结果与 `run.completed` 一致，包括完成、失败、取消和中断。持久化轮次遇到传输中断时，复用 SDK 的日志核对结果和既有终态判定。
- 人工交互继续通过 `onEvent` 发送并通过 `respond()` 回填。接入方负责响应交互或按产品策略发起 `cancel()`，也可通过 `dispose()` 关闭会话。`run()` 随实际轮次终态结算，取消的确认语义沿用现有契约。

**验收** 用 `run()` 替换 [Electron 冒烟脚本](../../examples/electron/main.ts#L547)中查找 `run.completed` 的计时器和轮询循环。通过示例 IPC 转发调用并返回结果，独立断言流式事件及其轮次归属。[README 示例](../../README.md#L33)直接等待 `run()`，删掉手写的终态 Promise。覆盖快速完成、并发拒绝、准入前异常、准入后取消和 Runtime 退出，Promise 与事件语义一致。

## 4. 续聊并返回历史首页

通过根入口新增 `resumeAgentSession()`，接收现有 `SessionOptions` 中除 `persistence` 外的配置，要求显式提供 `sessionId`，可指定 `historyLimitTurns`。返回 `{ session, turns, nextCursor }`，消息页和游标沿用 `getSessionMessages()` 的类型、默认页大小、顺序和分页语义。

1. 以 `resume_only` 启动 Runtime，等待它获得会话锁并完成恢复。[Runtime 恢复](../../runtime/icode/src/cli/sessionJournal.ts#L954)会补记上次崩溃遗留的未结束轮次。
2. SDK 在交付会话及发送可用通知前，从该 Runtime 持锁的同一份日志读取首页。以 Runtime 确认的 `logId` 校验日志身份，并沿用账户、路径及文件句柄的既有校验。成功后一起交付会话实例、轮次和游标。
3. 任一步失败时由 SDK 回收已启动的 Runtime 和租约，对外返回失败。若回收失败，SDK 保留清理引用以便重试，并报告清理错误。既有只读预览仍调用 `getSessionMessages()`，按需读取历史。

**验收** 删掉[渲染层续聊前的预读](../../examples/electron/renderer.js#L878)和[主进程恢复后的第二次读页](../../examples/electron/main.ts#L231)，一次续聊只读取一次展示首页。确认崩溃遗留轮次在首页显示为 `interrupted`，游标可以继续向前分页。覆盖同 ID 重建导致的日志身份变化、占用冲突及首页读取失败，确认恢复结果来自实际打开的日志，失败后可以再次打开会话。

## 5. 最小会话托管

根入口提供可选的 `createSessionManager()`。每个托管器持有一个当前会话，足以覆盖示例的新建、继续对话和切换配置。已有直接调用 `createAgentSession()` 的宿主仍可独立管理会话。

| 操作 | 契约 |
|---|---|
| replaceSession(options) | 显式替换当前会话，成功后返回新实例 |
| resumeSession(options) | 走相同的替换门控，调用续聊接口并返回新实例及历史首页 |
| getSession() | 返回当前可用实例，替换或关闭期间返回 undefined |
| closeSession() | 显式关闭当前实例并等待回收，托管器可再次创建会话 |
| dispose() | 开始永久关闭托管器，等待已受理的创建、续聊及关闭操作收敛后回收实例 |

- 创建、续聊和显式关闭共享同一互斥入口，冲突返回 `session_busy`。替换先复用现有配置校验，再检查旧实例的 `activeRun`。已有在途轮次时返回 `session_busy`，需要中断时由调用方显式关闭。旧实例空闲时，在检查后的同一同步步骤开始关闭，确认释放后启动新实例。目标启动失败时当前会话为空，错误返回给宿主。
- `dispose()` 先切换为关闭状态，拒绝新的生命周期操作。已受理的创建或续聊若在关闭开始后才产生实例，由托管器负责回收，原调用收到 `session_closed`。并发 `dispose()` 共享一次清理。确认子进程退出后才释放托管引用，回收失败时向调用方报告，允许再次调用 `dispose()` 重试。
- 继续使用 SDK 既有的账户和日志锁。宿主定义何时替换、关闭或删除历史，主动删档沿用现有 `deletePersistedSession()` 及其活跃锁保护。

**验收** 删掉 [Electron 主进程](../../examples/electron/main.ts#L199)的 `sessionCreation`、手动释放旧实例和清理创建 Promise 的分支。[退出处理](../../examples/electron/main.ts#L815)保留应用自身的退出流程，其 SDK 会话清理只调用并等待 `manager.dispose()`。覆盖连续切换、在途轮次被请求替换、启动失败、创建中退出、重复退出和回收失败。用真实 Runtime 核对成功退出后子进程已结束，原日志锁可重新获得。

## 6. 交付和后续范围

首批实施应同步简化 Electron 示例和对应的集成指南。验收记录按上述四项列出删除的文件和代码块，并附运行证据。对稳定的现有调用路径，确认 `send()`、IPC 的审批与取消、只读预览及分页仍可使用。保留 CJS 和 ESM 根入口的导入检查。协议和异常路径可用可控服务验证，子进程和日志锁回收通过真实 Runtime 验证，渲染层刷新与应用退出通过 Electron 验证。

以下能力在出现具体接入需求后单独评估：

- 审批原因补充、多监听者 `subscribe()`、按轮次 ID 回查结果、共享数据归并器。
- 历史标题与摘要、重命名和统计、SDK 统一管理的历史展示缓存。
- 多会话索引、槽位和容量策略、公共校验函数、环境和模型探针、Electron IPC 适配器。
- 按客户安全策略裁剪 Bash 等工具。
