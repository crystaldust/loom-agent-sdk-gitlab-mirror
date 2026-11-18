# 会话持久化与按 sessionId 跨进程恢复设计

日期：2026-11-18。状态：S1–S4 与对抗性代码审查发现项已全部完成实施并在开发机通过可控服务验证；客户 Linux、Windows Electron 实包与真实 DeepSeek 部署尚未验收。

基线文档与代码范围：[首版设计文档](2026-11-17-agent-sdk-extraction-design.md)（v0.1.0，以下简称为首版设计）。一旦本设计核验通过并完成实施，将作为首版设计 §5.1、§6、§8 与 §12（A10）的能力增量替代。

---

## 1. 目标与边界

解决核心痛点：宿主进程重启、`dispose()` 销毁会话或重新打开历史对话时，**业务方无需自行总结、拼接或回传前序历史摘要**，只需继续携带同一 `sessionId` 与同一持久化 `configDir` 调用 `createAgentSession()`，即由 SDK 与 Runtime 自动恢复模型侧完整推理上下文。

设计约束：

1. **默认行为完全向后兼容**：调用方不传持久化参数时，默认 `persistence: 'disabled'`，保持「免历史持久化」行为，不在 `configDir/sessions` 留存对话历史。
2. **仅恢复模型推理上下文**：恢复对象为 Runtime 内存上下文数组 `mutableMessages`（包含历史问答、工具调用与工具结果、已压缩的 `compact_boundary` 与 `isCompactSummary` 摘要），**不接管宿主客户端的 UI 气泡历史展示库**，不引入 `.jsonl` 全局转录系统、全文检索索引或事件游标回放。
3. **同机同一持久化目录**：依赖业务方在重启前后使用相同的可读本地 `configDir`（以及同一会话对应的 `sessionId`），不做跨设备同步。

---

## 2. 方案选型与候选对比

针对「跨进程重启后由 SDK 自动接续会话上下文」，对比三个候选方向：

| 候选方案 | 核心机制 | 边界、错误路径与维护成本 | 结论 |
|---|---|---|---|
| 候选 A：单文件原子上下文检查点（复用 threadRecovery） | 在 configDir/sessions/ 下为每个持久化会话维护唯一 JSON 检查点与专属外置产物目录，通过 thread/start 放开受控 recoveryFile 与 disablePersistence=false，每轮按事务边界提交后原子覆写 | 复用已有 threadRecovery.ts 机制；脱离 cwd 编码路径，换 workspaceRoot 仍可定位；压缩后检查点同步缩小；通过 Turn 事务防半截污染与并发租约防多开覆盖 | 采用 |
| 候选 B：启用内核完整 .jsonl 转录与 resumeEngineSession | 全面放开传统 ~/.loom/projects/ 按目录编码的 .jsonl 追加日志与 forkCheckpoint | 引入复杂项目索引、追加写队列与元数据；强依赖工作目录路径编码，宿主更改 workspaceRoot 即失联；与首版不迁移会话库的目标相违背 | 不采用 |
| 候选 C：由业务方保存消息数组并在建会话时传入 initialMessages | 业务方从自有数据库提取文本历史作为初始上下文传给 SDK | 丢失内部 tool_use/tool_result 调用链、压缩摘要结构与精确 token 锚点；仍要求宿主承担摘要拼装成本 | 不采用 |

选择候选 A 的依据：Runtime 内已具备 [threadRecovery.ts](../../runtime/icode/src/cli/threadRecovery.ts) 及其单元测试 [threadRecovery.test.ts](../../runtime/icode/src/cli/threadRecovery.test.ts)，原生支持工具调用块、图片块、压缩边界以及临时文件原子替换写入。通过对齐跨平台路径规则、Turn 级提交事务、外置产物收口与错误码体系即可稳健落地。

---

## 3. 公开 API 与状态契约扩展

所有扩展位于 [src/types.ts](../../src/types.ts)、[src/errors.ts](../../src/errors.ts) 与 [src/index.ts](../../src/index.ts)：

```ts
export type SessionPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'

export type AgentErrorCode =
  | 'invalid_config'
  | 'runtime_unavailable'
  | 'protocol_mismatch'
  | 'domain_knowledge_unavailable'
  | 'session_busy'
  | 'session_closed'
  | 'session_not_found'
  | 'session_recovery_failed'
  | 'model_auth_error'
  | 'model_rate_limited'
  | 'model_timeout'
  | 'model_request_error'
  | 'stream_interrupted'
  | 'tool_execution_error'
  | 'invalid_result_submission'
  | 'runtime_crashed'

export interface SessionOptions {
  runtimePath?: string
  ripgrepPath?: string
  workspaceRoot: string
  outputDir?: string
  configDir: string
  model: ModelConfig
  instructions?: string
  domainKnowledgeDir?: string
  sessionId?: string
  persistence?: SessionPersistenceMode
  onEvent: (event: AgentEvent) => void
}

export interface SessionPersistenceState {
  mode: SessionPersistenceMode
  restored: boolean
  restoredMessageCount: number
}

export interface SessionState {
  sessionId: string
  lifecycle: 'ready' | 'closed' | 'unavailable'
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
    activeTools: Array<{ toolUseId: string; toolName: string }>
    pendingInteraction?: PendingInteraction
    compacting: boolean
  } | null
  persistence: SessionPersistenceState
  domainKnowledge?: DomainKnowledgeStatus
  lastResult?: RunResult
}

export declare function hasPersistedSession(options: {
  configDir: string
  sessionId: string
}): Promise<boolean>

export declare function deletePersistedSession(options: {
  configDir: string
  sessionId: string
}): Promise<boolean>
```

兼容性说明：在 `SessionState` 中新增必填字段 `persistence` 以及向 `AgentErrorCode` 新增两个错误码成员属于大功能迭代中的契约演进；若外部接入方对 `AgentErrorCode` 写了穷举 `switch`，编译阶段会提示补齐 `session_not_found` 与 `session_recovery_failed` 分支。`SessionOptions` 旧用法保持完全兼容。

### 3.1 参数组合行为矩阵

为杜绝「拼错 `sessionId` 却被静默当作新空白会话」的隐患，显式定义全部分支：

| persistence 取值 | sessionId 入参 | 磁盘检查点存在性 | createAgentSession() 行为 |
|---|---|---|---|
| 未传或 disabled | 未传 | 忽略 | 兼容 v0.1.0：生成小写 UUID，不读不写 sessions/ 检查点，persistence 为 mode=disabled, restored=false, restoredMessageCount=0 |
| 未传或 disabled | 已传合法值 | 忽略 | 使用指定 sessionId 作为会话标识（可用于链路追踪），不读不写 sessions/ 检查点 |
| create_or_resume | 未传 | 首次建档 | 生成随机小写 UUID 作为 sessionId，在 configDir/sessions/ 下写入初始空检查点，restored=false；宿主保存 session.sessionId 供下次重启传入 |
| create_or_resume | 已传合法值 | 不存在 | 以该 sessionId 初始化空白会话并在创建完成时写初始空检查点，restored=false |
| create_or_resume | 已传合法值 | 已存在且合法 | 加载历史上下文恢复 mutableMessages，restored=true，restoredMessageCount 为恢复消息条数（空存档也为 true 且 count=0） |
| resume_only | 未传 | 任意 | 立即拒绝并抛出 invalid_config（必须显式指定要恢复的 sessionId） |
| resume_only | 已传合法值 | 不存在 | 不启动 Runtime 子进程，直接抛出 session_not_found |
| resume_only | 已传合法值 | 已存在且合法 | 加载历史上下文恢复 mutableMessages，restored=true，restoredMessageCount 为恢复消息条数 |

辅助函数契约：

- `hasPersistedSession({ configDir, sessionId })`：对 `configDir`、`sessions/` 与主存档 `<sessionId>.json` 执行**只读**存在性与安全检查（不自动创建缺失目录）。主存档不存在（包括父目录不存在）时返回 `false`；发现符号链接/联接点或非常规文件时抛出 `session_recovery_failed`；非法参数抛出 `invalid_config`。
- `deletePersistedSession({ configDir, sessionId })`：若该 `(realpath(configDir), sessionId)` 正在同进程活跃租约中，抛出 `session_busy`；检查目录与目标安全后，删除 `<sessionId>.json`、精确前缀 `<sessionId>.json.tmp.` 的残余临时文件以及关联外置产物目录 `<sessionId>.artifacts/`。仅当主存档 `.json` 原本存在且被移除时返回 `true`（仅清理残余临时文件或均不存在时返回 `false`）。

---

## 4. 存储布局、安全校验与并发互斥

### 4.1 路径与 `sessionId` 合法性规则

1. **存储路径**：
   - 会话检查点：`<realpath(configDir)>/sessions/<sessionId>.json`
   - 持久化外置产物（大工具输出与超大用户输入）：`<realpath(configDir)>/sessions/<sessionId>.artifacts/`
2. **`sessionId` 跨平台严格小写白名单**（重要修订）：
   - 仅允许匹配 `/^[a-z0-9_-]{1,64}$/`（仅小写 ASCII 字母、数字、下划线与连字符）；
   - **禁止大写字母**：避免在 macOS（APFS 默认大小写不敏感）与 Windows（NTFS 大小写不敏感）上发生 `Conv-1` 与 `conv-1` 共享同一物理文件却绕过进程内租约及触发 `loadThreadRecovery` `threadId` 大小写校验分裂的问题。若业务方存在大写 UUID（如 `550E8400-...`），须在业务调用前自行统一转小写，SDK 入口直接拒收大写字母并明确提示 `invalid_config`；
   - 拦截路径分隔符、空白、`.`、`..` 及 Windows 保留设备名（`con`、`prn`、`aux`、`nul`、`com1`–`com9`、`lpt1`–`lpt9`）。
3. **无创建副作用的只读路径守卫与防符号链接校验**：
   - 注意复用现有的 `ensureWritableDirectory()`（[src/sessionOwner.ts](../../src/sessionOwner.ts#L69-L85)）会调用 `mkdirSync(..., { recursive: true })`；因此 `hasPersistedSession`、`deletePersistedSession` 与 `resume_only` 启动前检查**严禁**调用会创建目录的函数，必须使用独立只读路径校验；
   - 运行时创建目录（`sessions/`）与打开检查点前，均校验 `configDir`、`sessions`、`sessions/<sessionId>.json` 与 `<sessionId>.artifacts` 本身不是符号链接（POSIX 允许如 `/var -> /private/var`、`/tmp -> /private/tmp` 这类祖先系统链接经 `realpathSync(configDir)` 归一化，Windows 则全程走 `getWindowsLocalPathIssue` 逐级拦截 UNC 路径、设备路径与目录联接点）；
   - `loadThreadRecovery` 读取检查点改用 `openSync(file, O_RDONLY | O_NOFOLLOW)`（不支持 `O_NOFOLLOW` 的平台配合 `lstatSync` + `getWindowsLocalPathIssue`）并对打开句柄执行 `fstatSync(fd).isFile()`，消除读取前被调包为符号链接、FIFO 命名管道或设备文件的 TOCTOU 与阻塞风险。
4. **`threadId` 稳定派生**：
   - 沿用 `threadId = 'thread-' + sessionId` 规则，保障跨重启后通过 [threadRecovery.ts](../../runtime/icode/src/cli/threadRecovery.ts#L49-L51) 的 `parsed.data.threadId === threadId` 归属核验。

### 4.2 数据内容、权限与外置大消息目录收口

1. **内容与权限**：检查点沿用 `ThreadRecoverySchema`（`{ version: 1, threadId, messages, maxTurns }`），过滤 `progress` 流式帧，`sessions/` 目录权限 `0o700`，检查点文件权限 `0o600`，写入通过同目录 `<file>.tmp.<uuid>` 配合 `renameSync` 原子替换。
2. **凭证隔离边界**：`apiKey` 仅经内存 RPC 传递，不写入检查点或外置目录；恢复文件按 `0o600` 本机用户隔离权限明文存储（不内置固定静态加密密钥，如有全盘静态加密要求依赖操作系统级 LUKS / BitLocker / FileVault）。
3. **外置超长用户输入与大工具输出目录（`projects/` 彻底收口）**：
   - 经代码核查，原内核 [toolResultStorage.ts](../../runtime/icode/src/utils/toolResultStorage.ts#L98-L107) 与 [userInputStorage.ts](../../runtime/icode/src/utils/userInputStorage.ts#L20-L31) 在超长文本外置时未检查 `LOOM_DIRECT_PROVIDER` 或 `disablePersistence`，仍写入 `<configDir>/projects/<cwd>/<sessionId>/`。
   - **修正收口方案**：在 `LOOM_DIRECT_PROVIDER=1` 模式下统一收口 `getSessionDir()`（不再写入 `configDir/projects/`）：
     - `persistence: 'disabled'` 时，外置目录放入受控临时子目录 `<realpath(configDir)>/tmp/thread-<sessionId>.artifacts/`，并在 `SessionOwner.dispose()` 完成后一并清理，遵守免历史持久化与清理约定；
     - `persistence !== 'disabled'` 时，外置目录放入 `<realpath(configDir)>/sessions/<sessionId>.artifacts/`（彻底与 `workspaceRoot` 目录名解耦）。无论是首次启动、`disabled` 临时外置还是重启恢复检查点，Runtime 均通过 `checkSessionArtifactsAccess` 统一放行当前会话 `<artifactsDir>/tool-results` 与 `user-inputs` 的受控只读 `Read`（拦截跨出目录的符号链接逃逸），并显式 `deny` 工具向 `.artifacts/` 与 `sessions/` 写入；调用 `deletePersistedSession()` 时连同 `.json` 一并清除。

### 4.3 进程内同会话并发互斥（Session Lease）与释放时机

在 `SessionOwner` 模块级维护活跃持久化租约集合 `activePersistedSessions`（由 `realpathSync.native` 及 Windows 小写折叠后的规范目录与 `sessionId` 构成键）：

- **登记时机**：`createAgentSession()` 在通过全部静态路径与 `resume_only` 存在性校验后、启动 Runtime 子进程前登记租约；若同键已存在，立即抛出 `AgentSdkError('session_busy', ...)`。
- **删除互斥**：`deletePersistedSession()` 执行前检查同键是否被占用，占用中直接拒绝并抛出 `AgentSdkError('session_busy', ...)`。
- **安全释放时机（重要修订）**：绝不在刚把 `lifecycle` 标为 `'unavailable'` 或刚触发 `dispose()` 时提前释放（此时旧 Runtime 子进程可能仍处于 `5000ms` 优雅退出或等待强杀过程，`stdout-eof` 场景下子进程甚至可能尚在后台收尾）。**租约必须在 `await client.dispose()` 完成、确认旧进程树已经终止之后于 `finally` / 启动失败回滚清理完成后释放**（异常退出时由 `handleRuntimeExit` / `handleProtocolError` 驱动 `client.dispose()` 收敛后释放）。

---

## 5. 内部协议与 Runtime 详细改造点

### 5.1 双端协议同步扩展（`src/protocol/v1.ts` 与 `@loom/host-protocol`）

核对源码确认：[src/protocol/v1.ts](../../src/protocol/v1.ts#L26) 的 `AbsolutePathSchema` 目前硬编码 `value.startsWith('/')` 会拒绝 Windows 路径，且 `appServerDaemon.ts` 消费的 `AppServerV1` 来自 [runtime/packages/loom-host-protocol/src/app-server/v1/index.ts](../../runtime/packages/loom-host-protocol/src/app-server/v1/index.ts#L265-L314)。两者必须同步调整：

1. **[src/protocol/v1.ts](../../src/protocol/v1.ts)**：
   - 更新 `AbsolutePathSchema`（跨平台绝对本地路径：支持 POSIX `/` 开头或 Windows 盘符 `^[A-Za-z]:[\\/]`，拒绝相对路径及 `\\` 开头的 UNC/设备命名空间路径）；
   - `ThreadStartParamsSchema` 调整 `disablePersistence: z.boolean().default(true)`，新增 `recoveryFile: AbsolutePathSchema.optional()`，并以 `.superRefine` 强约束 `recoveryFile !== undefined` 当且仅当 `disablePersistence === false`（保证单独传 `{ disablePersistence: false }` 无 `recoveryFile` 仍被拒为 `invalid_params`，保持 `directProviderBridge.test.ts` 反证边界）；
   - `ThreadStartResultSchema` 新增可选字段 `restored: z.boolean().optional()` 与 `restoredMessageCount: z.number().int().nonnegative().optional()`。
2. **[runtime/packages/loom-host-protocol/src/app-server/v1/index.ts](../../runtime/packages/loom-host-protocol/src/app-server/v1/index.ts)**：
   - `ThreadStartParamsSchema` 同步补入可选 `disablePersistence: z.boolean().optional()`；
   - `ThreadStartResultSchema` 同步补入可选 `restored: z.boolean().optional()` 与 `restoredMessageCount: z.number().int().nonnegative().optional()`。

### 5.2 Runtime RPC 校验与初始化对齐（`directProviderRpc.ts`、`appServerDaemon.ts`）

1. **[directProviderRpc.ts](../../runtime/icode/src/cli/directProviderRpc.ts)**：
   - 校验 `recoveryFile` 与 `disablePersistence` 的一一对应关系；
   - 对 `recoveryFile` 执行 `getWindowsLocalPathIssue(recoveryFile)` 校验，校验所在父目录层级及 `sessions` 目录本身（若已存在）不为符号链接且是目录；若目标 `recoveryFile` 已存在，必须为常规非符号链接文件（否则返回精确错误码 `session_recovery_failed`）。
2. **[appServerDaemon.ts](../../runtime/icode/src/cli/appServerDaemon.ts)**：
   - `onSetRecoveryFile` 返回类型扩展为 `{ restored: boolean; restoredMessageCount: number }`（只要磁盘检查点文件存在且合法加载，哪怕消息数组为空 `restored` 仍为 `true`、`restoredMessageCount` 为 `0`）；
   - 仅当传入了 `recoveryFile` 且 `!restored`（即 `create_or_resume` 首次创建）时，在 `thread/start` 成功收口前写入初始空检查点 `{ version: 1, threadId, messages: [] }`；当 `restored === true` 时不经 `onSeedHistory(threadId, [])` 再次写盘覆写已有检查点（移除 [appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L930-L933) 中对空 `seedInitialMessages` 的无条件写盘，并同步更新 `appServerDaemon.recovery.test.ts`）；
   - 当 `onSetRecoveryFile` 失败抛出恢复异常或 `onSetRecoveryFile` 不可用时，返回明确错误码 `'session_recovery_failed'`，并在 `isDirectProviderMode()` 的 `thread/start` 响应体返回 `{ threadId, restored, restoredMessageCount }`。

### 5.3 Turn 级隔离事务、`cancel()` 辨别与配对完整性守卫（`appServerTurnRunner.ts`、`threadRecovery.ts`）

根据源码核查发现的 3 项关键隐患，制定以下防线：

1. **精确持久化开关（fail-closed）**：
   - [appServerTurnRunner.ts](../../runtime/icode/src/cli/appServerTurnRunner.ts#L597) `saveRecovery` 改为：`if (isDirectProviderMode() ? getDirectProviderThreadState(threadId)?.disablePersistence !== false : false) return`（在 direct-provider 模式下仅显式配置 `disablePersistence === false` 才允许持久化）。
2. **Turn 级快照事务 + `cancel()` / `submit_result` 失败辨别**：
   - `QueryEngine` 会在流式期间原地修改传入的 `mutableMessages` 且 `ask()` 在 `finally` 无条件回写 `readFileState`；用户触发 `cancel()`（`turn/interrupt`）时，内核会在消息尾追加打断标记并仍产出 `{ type: 'result', subtype: 'success', is_error: false }`；`submit_result` 校验失败且未修正时也会产出常规 `result`。
   - **事务改造**：在 `direct-provider` 且开启持久化（`disablePersistence === false`）的回合中，进入 `runTurnForThread` 前通过 `structuredClone(session.mutableMessages)` 与 `cloneFileStateCache(session.readFileState)` 建立隔离基线快照（并清空 `dpState.unresolvedSubmitError`）；
   - 只有同时满足以下 5 个条件，才将 `committedTurn` 设为 `true` 并调用 `saveRecovery`：
     1. `message.type === 'result' && !message.parent_tool_use_id`；
     2. `message.subtype === 'success' && !message.is_error`；
     3. 本轮未触发中止（`!params.abortController.signal.aborted` 且消息列表末尾不是 `isInterruptMarkerContent` 打断标记）；
     4. 未遗留未修正的 `submit_result` 校验失败（`!dpState?.unresolvedSubmitError`）；
     5. 通过写入前与加载时共用的配对结构校验（详见第 3 项）。
   - 若 `finally` 退出时 `!committedTurn`，立即将 `session.mutableMessages` 与 `session.readFileState` 同时回滚至轮次前快照基线，磁盘检查点保持在上一完整成功回合，确保「活会话重读文件不命中过期去重缓存」且不被脏回合毒化；
   - 对 `saveRecovery` 包裹 `try/catch`（Windows 下若遭遇杀软/索引器瞬时占用 `EBUSY`/`EPERM` 做有限短退避重试）：保存失败仅发出 `diagnostic`（`level: 'error'`）告知宿主，不中断已经完成的 `yield message` 与 `RunResult` 交付。
3. **归一化等价的 `tool_use` / `tool_result` 配对完整性校验**：
   - 在 `saveThreadRecovery` 过滤 `progress` 后，不假设“单条紧随 `user`”，而是复用或严格对齐 `normalizeMessagesForAPI` + `ensureToolResultPairing` 的多条/交错消息归并视角做只读结构验证：检查跨消息无重复 `tool_use.id`、无孤立 `tool_result`、所有 `assistant` 组产生的 `tool_use.id` 均在紧随其后的连续 `user(tool_result)` 消息组中完全闭合（允许中间夹 `attachment`/`system` 控制帧），且序列不以未闭合的 `tool_use` 结尾。发现不自洽则拒绝写入并抛错保留旧检查点。
4. **继续保持禁写盘能力**：`.jsonl` 转录、`flushSessionStorage` 与 `forkCheckpoint` 在 `direct-provider` 模式下继续保持禁用。

### 5.4 错误码全链路透传与功能联动

1. **避免错误码被路径名误匹配**：在 [src/errors.ts](../../src/errors.ts#L3-L18) 的 `SDK_ERROR_CODES` 注册 `'session_not_found'` 与 `'session_recovery_failed'`，并在 [threadRecovery.ts](../../runtime/icode/src/cli/threadRecovery.ts) 抛出带 `code: 'session_recovery_failed'` 的结构化异常，经 `appServerDaemon.ts` 与 `AppServerClient` 精确透传给 `SessionOwner`，防止路径名包含 `"401"`/`"timeout"`/`"eacces"` 等子串时被 `mapRuntimeErrorCode` 错判成模型或环境错误。
2. **重启后 `readFileState` 清空语义（有意保留安全基线）**：`createAgentSession()` 恢复旧检查点后，内存 `session.readFileState` 保持为空。因客户端关闭期间本地工作区文件可能被用户或外部工具修改，不从旧历史自动推填 `readFileState`；模型若在重启后试图直接对旧轮次编辑过的文件调用 `Edit` 或覆写 `Write`，内置工具会按既有防线拒绝并提示先执行 `Read`，促使模型重新核验当前磁盘文件后再修改。
3. **压缩与 `domainKnowledgeDir` 兼容**：恢复上下文内原有 `compact_boundary` 与 `isCompactSummary` 原样生效；新会话调小 `maxContextTokens` 时，首次 `send()` 前 `autoCompactIfNeeded` 会自动按新阈值重算压缩；`domainKnowledgeDir` 仍按每次 `send()` 动态扫描重注入，且 `RunResult.referenceFiles` 严格仅统计本轮新发生的 `Read` 读取。
4. **非持久化运行态复位**：每次恢复创建的新会话中，`getState().activeRun` 恒为 `null`，`getState().lastResult` 恒为 `undefined`。

---

## 6. 边界与错误恢复策略汇总

| 异常或边界场景 | 预期行为与对外表现 | 磁盘状态 |
|---|---|---|
| resume_only 且存档不存在（含 sessions 目录未建） | createAgentSession() 不启动子进程，直接抛出 session_not_found | 无任何目录或文件创建 |
| 存档 JSON 损坏、字段缺损、FIFO/符号链接或 threadId 不匹配 | 拒绝启动并抛出 session_recovery_failed（携带文件路径与原因）；由宿主提示用户「历史损坏，是否删除并重开」 | 原样保留损坏文件，绝不静默覆盖 |
| 传入非法 sessionId（含大写字母、路径符、.. 或 Windows 保留字） | SDK 入口抛出 invalid_config | 无磁盘操作 |
| 同一 configDir + sessionId 在进程内仍被占用或子进程尚未完全回收 | createAgentSession() 与 deletePersistedSession() 抛出 session_busy | 已有会话检查点不受干扰 |
| 回合运行中 cancel()、模型报错、断流、进程崩溃或未修正的 submit_result 失败 | Turn 事务自动回滚消息与 readFileState；活会话继续或重启恢复均停留在上一个完整成功回合检查点 | 检查点保留为上一完整轮次，不被半截或失败状态污染 |
| 正常完成后磁盘满或文件被锁导致 saveRecovery 写入失败 | 发出 diagnostic error 事件提示持久化失败，本轮 RunResult 仍正常完整交付 | 保留上一轮完整存档，临时文件自动清理 |

---

## 7. 实施切片与验收测试规划

待本设计核验确认后，切出新特性分支按以下 4 个增量切片实施：

1. **切片 S1：公开契约、错误码与双端协议**
   - 修改 `src/types.ts`、`src/errors.ts`、`src/index.ts`、`src/protocol/v1.ts`、`runtime/packages/loom-host-protocol/src/app-server/v1/index.ts`。
2. **切片 S2：Runtime 恢复链路、Turn 事务、配对校验与外置产物收口**
   - 修改 `runtime/icode/src/cli/threadRecovery.ts`、`directProviderRpc.ts`、`appServerDaemon.ts`、`appServerTurnRunner.ts`、`runtime/icode/src/utils/toolResultStorage.ts`、`userInputStorage.ts`。
3. **切片 S3：SDK `SessionOwner` 租约、跨平台无副作用路径守卫与会话清理 API**
   - 修改 `src/sessionOwner.ts`、`src/windowsLocalPath.ts`（如需抽复用路径辅助），实现 `hasPersistedSession` 与 `deletePersistedSession` 及进程树终止后的精确租约释放。
4. **切片 S4：回归测试、文档同步与三平台交付打包**
   - 补齐单元测试与真实 Runtime 集成测试，覆盖：
     - 跨进程重启多轮续聊（含第 1 轮调用工具并 `dispose()`、重启仅带 `sessionId` 追问前序上下文、空存档新建与 `resume_only` 恢复）；
     - 压缩后跨进程重启及新会话缩窄 `maxContextTokens` 后再次自动压缩；
     - 并行工具调用持久化校验与真实重启复放（验证跨多 `assistant`/`user` 消息的并行 `tool_use` 能正常写入与恢复）；
     - `cancel()` 中止、模型报错、断流或中断后，不覆写磁盘检查点且活会话后续成功轮次不携带脏数据；
     - `readFileState` 重启清零后再次 `Edit` 会要求先 `Read` 的安全回归；
     - 外置超长输入/输出在持久化下收口到 `<sessionId>.artifacts/` 且重启免审批重读，在 `disabled` 下退出清空且零 `projects/` 残留；
     - 错误与安全反证：`resume_only` 缺失报 `session_not_found`、损坏保留原文件报 `session_recovery_failed`、大写/非法 `sessionId` 报 `invalid_config`、符号链接检查点拦截、占期/未完全退出的竞态租约冲突报 `session_busy`、`deletePersistedSession` 全量清扫验证、路径含 `"401"`/`"timeout"` 仍准确映射为恢复错误码；
     - 更新 `tests/integration/directProviderBridge.test.ts` 与 `runtime/icode/src/cli/appServerDaemon.recovery.test.ts`。
   - 全部测试与 `npm run pack:delivery` 通过后，同步更新 `docs/integration.md`、专题文档 `docs/integration/` 与首版设计文档的对应章节。

> 说明：目标环境（客户实际 Linux x64 / Windows x64 Electron 安装包与真实 DeepSeek 生产端点）下的跨重启长会话实测，须在改造完成后于对应目标环境最终验收。
