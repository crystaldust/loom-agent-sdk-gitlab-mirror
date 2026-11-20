# Loom Agent SDK 会话全生命周期可观测性与状态机完善设计

- 日期：2026-11-20
- 状态：已实现（采纳推荐方案 D1–D4，Phase 1 + Phase 2 + 纯 SDK 标准化已完成并过本机全量门禁；目标 Linux x64 / Windows Electron / 真实 DeepSeek 生产端点待实机验收）
- 基线版本：`@loom/agent-sdk` v0.3.1（`main` `7cc1dff`）
- 目标版本：`@loom/agent-sdk` v0.4.0（通过私有协议能力位 `sdk-observability-v1` 增量演进）

---

## 1. 背景与设计目标

当前 `@loom/agent-sdk` 已具备精简、单会话独占、fail-closed 的核心执行闭环，对外通过 `onEvent`（15 种 `AgentEvent`）、`session.getState()`（`SessionState` 快照）及方法返回值/异常（`RunResult`、`ResponseReceipt`、`AgentSdkError`）暴露状态。

从生产级 Agent SDK 的完整性、专业性与工程标准审视，现有状态感知面在会话全生命周期中仍存在结构性盲区与语义失真：

1. **压缩黑盒**：上下文自动压缩只暴露单一布尔值 `compacting: boolean`，外部无法感知压缩成功、失败、连续失败熔断、压缩前后 token 变化，压缩刚结束时上下文水位也不立即回落。
2. **错误失真与正文污染**：上下文超限（`Prompt is too long`）会先以普通助手文本 `message.completed` 发出并落盘历史，随后因 `mapRuntimeErrorCode` 未匹配而被兜底误报为 `runtime_crashed`；持久化写失败引发的会话只读锁定（`persistenceLocked`）未进入 `SessionState` 与 `RunResult`。
3. **运行期静默与流式不一致**：模型流式生成大体积工具入参、输出超限自动续写、重试退避及流式重发撤回（`tombstone`）在 SDK 外不可见，前端易误判卡死或残留废弃半截文本。
4. **快照失忆与诊断丢失**：`SessionState` 缺失 `usage`、导致 `unavailable` 的 `error` 与 `persistence.locked`；Runtime 崩溃的 `stderrTail` 被忽略；`PersistedTurn` 丢弃了日志中已落盘的 `errorCode` / `errorMessage`。
5. **接口标准化不足**：仅有构造期单一 `onEvent` 回调，缺少多监听器订阅/退订、标准 `AbortSignal` 集成与错误可重试性辅助判定。

### 核心设计原则

1. **无静默跃迁（No Silent Transitions）**：任何影响宿主 UI 呈现、用户交互、上下文容量、计费统计或会话可继续性的内部状态变化，都必须有强类型事件承载；`diagnostic` 仅用于辅助诊断日志，不再单独承载必须响应的状态跃迁。
2. **事件流与快照同构（Event-Snapshot Duality）**：渲染层重载或新订阅方接入时，仅凭 `session.getState()` 加后续 `sequence` 增量事件，即可无损还原会话生命周期、故障原因、持久化锁定、最新用量、压缩态、重试态与全部挂起交互。
3. **错误正交且可操作（Actionable & Disjoint Taxonomy）**：错误码与恢复动作一一对应；系统错误绝不混入正常助手消息正文 `message.completed`；可恢复业务/模型限制绝不兜底成进程崩溃 `runtime_crashed`。
4. **单源契约与向前兼容**：所有内部协议扩展以 `src/protocol/v1.ts` 为单一事实源（SSOT），通过 `initialize` 能力位门控；公开 API 增量演进，最大限度保持对 `0.3.x` 宿主的向后兼容。
5. **安全与精简红线不变**：保持 `apiKey` 内存注入与全通道脱敏（含 `stderrTail` 与诊断详情），不向公开 API 泄露内部 Runtime 原始事件、ACP/LBS 概念或非白名单环境变量。

### 非目标

- 不引入远程遥测上报、云端监控服务或 OpenTelemetry 外部导出器。
- 不改变单会话独占进程模型、工具白名单安全边界及 `~/.loom` 受保护目录约束。
- 不在当前阶段破坏持久化日志格式（仍维持 `loom-agent-sdk-journal` v1 兼容）。
- 手动压缩 `session.compact()`（`thread/compact` RPC）按决策 D3 留作 Phase 3 增量。

---

## 2. 现状缺口全景审计

| 阶段 | 现状缺口 | 源码位置 | 影响 | 优先级 |
|---|---|---|---|---|
| 错误与正文边界 | Prompt is too long 被当成普通助手回复发出并落盘，最终被误报为 runtime_crashed | runtime/icode/src/query.ts, src/errors.ts | 宿主误判进程崩溃并污染聊天记录 | P0 |
| 压缩生命周期 | 压缩失败被静默吞掉且连续 3 次熔断无感知，compact_boundary 被丢弃，压缩后水位不立即刷新 | runtime/icode/src/services/compact/autoCompact.ts, appServerNormalizer.ts, QueryEngine.ts | 无法区分压缩成功、失败或熔断，进度条滞后 | P0 |
| 持久化与快照 | 磁盘写失败置位 persistenceLocked 后仅发 diagnostic，RunResult 仍为 completed 且 getState 无体现 | src/sessionOwner.ts | 宿主漏听 diagnostic 时误以为会话可继续，下轮才报错 | P0 |
| 状态机不变量 | 并发存在不同类型 pendingInteractions 时，解决部分后 activeRun.status 未重算；ready 事件与首轮 send 存在序竞态 | src/sessionOwner.ts | 快照状态与实际挂起卡片类型不一致，偶发 sequence 倒挂 | P0 |
| 流式完整性 | 流式重试撤回孤儿消息 tombstone 未透传到 SDK 外 | runtime/icode/src/query.ts, QueryEngine.ts | 前端气泡残留已被内核废弃的半截流式文本 | P1 |
| 运行期子阶段 | 等待模型、流式生成大工具入参、max_output_tokens 自动续写、重试均折叠为 running | appServerNormalizer.ts, query.ts, src/sessionOwner.ts | 写大文件或退避重试期间长时间零事件，UI 疑似假死 | P1 |
| 诊断与快照完备 | SessionState 缺 usage 与 unavailable error；崩溃丢弃 stderrTail；PersistedTurn 丢弃 errorCode/errorMessage | src/sessionOwner.ts, src/sessionStore.ts | 窗口重载丢用量与故障根因，历史失败无详情，排障困难 | P1 |
| 用量精度与预警 | api_usage 丢弃 cache token；token_usage 丢弃动态压缩阈值 threshold 与 approaching/critical 预警 | src/sessionOwner.ts | 命中缓存时输入用量偏低，无法预判何时触发自动压缩 | P1 |
| 销毁过渡态 | dispose 入口同步置 lifecycle 为 closed，但进程树回收最长耗时 9.5s 到 12s，失败后状态矛盾 | src/sessionOwner.ts | 回收中与回收失败时无法区分是否真正关闭 | P1 |
| 实时上下文事件 | skill_invoked 与 domain_knowledge_read 仅在终态或部分快照可见，无实时事件 | src/sessionOwner.ts | 显式触发技能或读取行业文档时 UI 无法即时反馈 | P2 |
| 开发者体验与控制 | 缺少多订阅 subscribe、AbortSignal 集成与错误分类辅助函数 | src/types.ts, src/index.ts | 宿主需自行封装事件分发、取消联动与错误分流表 | P2 |

---

## 3. 架构方案选型

| 候选方案 | 实现方式 | 边界与维护成本 | 结论 |
|---|---|---|---|
| 方案 A：直接透传 Runtime 原始事件 | 将 error_notice、subactivity、token_usage 原始结构直接暴露为公开 AgentEvent | 泄露历史 IDE 与内核内部耦合（ADE、ACP、webview 约定），公开契约不稳定，违反精简边界 | 不采用 |
| 方案 B：仅在 SDK 层（src/）修补 | 不修改 Runtime 与协议，仅扩展 SessionState 与错误正则匹配 | 无法解决压缩失败吞错、compact_boundary 丢弃、tombstone 撤回、报错混入助手正文等内核根因 | 不采用 |
| 方案 C：双端协同类型化可观测扩展 | 通过 sdk-observability-v1 能力位在 Runtime 补齐结构化事件源，在 SDK 收敛为正交公开契约 | 根治全部 P0/P1 盲区，保持公开类型洁净与向后兼容，单源校验清晰可控 | 采用 |

---

## 4. 完整生命周期与状态机设计

### 4.1 整体事件与状态归属架构

```mermaid
flowchart TB
  subgraph Runtime["独占 Runtime 子进程 (loom-runtime)"]
    Query["query.ts / QueryEngine.ts (流式、工具、压缩、错误、撤回)"]
    Norm["AppServerNormalizer + DirectProvider 适配器"]
    Journal["SessionJournalWriter (持锁事务落盘)"]
    Query --> Norm
    Norm -->|"结构化 v1 ServerEvent (能力位 sdk-observability-v1)"| Wire["NDJSON JSON-RPC v1 通道"]
    Journal -->|"turn_accepted / turn_finished(persistenceFailed)"| Wire
  end

  subgraph SDK["@loom/agent-sdk (SessionOwner)"]
    Client["AppServerClient (帧校验 / stderrTail 脱敏 / 退出汇聚)"]
    SM["权威状态机 (Lifecycle / ActiveRun / Persistence / Usage / Compaction)"]
    Bus["事件分发器 (onEvent + subscribe，先更新状态再同步克隆投递)"]
    Wire <--> Client
    Client --> SM
    SM --> Bus
  end

  subgraph Host["宿主主进程 (Electron Main / Node.js)"]
    IPC["主进程 IPC / 渲染层同步快照 + 增量事件"]
    Log["审计与诊断日志"]
    SM -.->|"getState() 无损同步快照"| IPC
    Bus --> IPC
    Bus --> Log
  end
```

### 4.2 会话级生命周期状态机（已确认 D1：正式新增 `closing`）

```mermaid
stateDiagram-v2
  [*] --> ready : createAgentSession / resumeAgentSession 成功 (sequence=1 session.state ready)
  ready --> unavailable : Runtime 意外退出 / 传输中断 / 协议校验失败 → session.state(unavailable, error)
  ready --> closing : dispose() 入口 → session.state(closing)
  unavailable --> closing : dispose() 入口 → session.state(closing)
  closing --> closing : 进程树回收失败 (保留 closing + error，可重试 dispose)
  closing --> closed : 进程树与租约回收确认 → session.state(closed)
  closed --> [*]
```

关键不变式：

1. **首帧保序不变式**：`createAgentSession()` resolve 后仍安排 `setTimeout(..., 0)` 发射 `session.state('ready')`，但在 `ready` 尚未发出前若发生 `send()`、`run()`、`cancel()` 或 `dispose()`，SDK 先同步刷出 `session.state('ready')`（及权限降级诊断）并取消定时器，保证 `session.state('ready')` 恒为 `sequence === 1`。
2. **`closing` 过渡态**：`dispose()` 入口同步置 `lifecycle = 'closing'` 并发出 `session.state('closing')`（同步拦截新 `send()`/`run()` 抛 `session_closed`）；确认进程树与租约回收完成后置为 `'closed'` 并发出 `session.state('closed')`；若回收失败，保留 `lifecycle = 'closing'` 并记录 `SessionState.error`，允许再次调用 `dispose()` 重试。
3. **持久化只读锁定与 `lifecycle` 正交**：写日志/fsync 失败不杀死健康的 Runtime，而是在 `SessionState.persistence` 暴露 `locked: true` 与 `error`，发出 `session.persistence` 事件，并在当轮 `RunResult.persistenceError` 报告。

### 4.3 轮次级状态机与细粒度阶段（已确认 D2：恢复运行补发 `run.state('running')`）

```mermaid
stateDiagram-v2
  [*] --> admitting : 持久化模式 send() 占位
  admitting --> running : 收到 turn_accepted → run.state(started)
  [*] --> running : 非持久化模式 send() → run.state(started)

  running --> waiting_input : 收到 AskUserQuestion → run.state(waiting_input)
  running --> waiting_approval : 收到审批请求 → run.state(waiting_approval)
  waiting_input --> waiting_approval : 并发审批到达或提问解决后余审批 → run.state(waiting_approval)
  waiting_approval --> waiting_input : 并发提问到达或审批解决后余提问 → run.state(waiting_input)
  waiting_input --> running : 全部挂起交互清空 → interaction.resolved + run.state(running)
  waiting_approval --> running : 全部挂起交互清空 → interaction.resolved + run.state(running)

  admitting --> cancelling : 准入前 cancel()
  running --> cancelling : cancel() → run.state(cancelling)
  waiting_input --> cancelling : cancel() → interaction.resolved + run.state(cancelling)
  waiting_approval --> cancelling : cancel() → interaction.resolved + run.state(cancelling)

  running --> completed : 正常收敛 → run.completed(completed)
  running --> failed : 模型/资料/技能/提交/协议错 → run.completed(failed)
  cancelling --> cancelled : 取消收敛 → run.completed(cancelled)
  running --> interrupted : dispose / Runtime 崩溃 → run.completed(interrupted)
```

`activeRun.status` 与 `activeRun.phase` 分工：

| 维度 | 取值集合 | 语义与消费方用途 |
|---|---|---|
| activeRun.status | admitting, running, waiting_input, waiting_approval, cancelling | 粗粒度控制流状态：决定按钮禁用、交互弹窗展示与取消提示 |
| activeRun.phase | admitting, preparing_context, waiting_model, streaming_text, preparing_tool, executing_tools, compacting, retrying_model, recovering_output, waiting_interaction, committing | 细粒度进度状态：驱动状态栏文案、防卡死感知、大工具入参构造进度与重试倒计时 |

---

## 5. 上下文压缩全生命周期闭环设计

```mermaid
sequenceDiagram
  participant Q as query.ts / autoCompact
  participant C as compact.ts
  participant D as appServerDaemon / Normalizer
  participant S as SessionOwner
  participant H as 宿主 (onEvent / getState)

  alt 命中连续 3 次失败熔断
    Q->>D: compaction_status(phase=skipped, reason=circuit_breaker_open, circuitBroken=true)
    D->>S: 转发 compaction_status
    S->>H: context.compaction(compacting=false, phase=skipped, circuitBroken=true)
  else 触发自动压缩
    C->>D: compaction_status(phase=started, trigger=auto, preTokens)
    D->>S: 转发 compaction_status
    S->>H: context.compaction(compacting=true, phase=started, trigger=auto, preTokens)
    alt 压缩成功
      C->>Q: 返回 CompactionResult (含 boundaryMarker, truePostCompactTokenCount, compactionUsage, ptlTruncatedAttempts)
      Q->>D: compact_boundary (转为 compaction_status phase=completed) + 立即补发 token_usage(phase=post_compact)
      D->>S: 转发 compaction_status + token_usage
      S->>H: context.compaction(compacting=false, phase=completed, preTokens, postTokens, usage)
      S->>H: usage.updated(estimatedContextTokens=postTokens, phase=post_compact)
    else 压缩失败或被取消
      C->>Q: 抛出错误 (PTL 耗尽 / API 错误 / 无摘要 / AbortError)
      Q->>D: compaction_status(phase=failed, errorCode, errorMessage, consecutiveFailures, circuitBroken)
      D->>S: 转发 compaction_status
      S->>H: context.compaction(compacting=false, phase=failed, error, consecutiveFailures, circuitBroken)
    end
  end
```

关键实现要点：

1. `context.compaction` 保持 `compacting: boolean` 兼容字段，扩展 `phase`（`started` / `completed` / `failed` / `skipped`）、`trigger`（`auto` / `manual`）、`preTokens`、`postTokens`、`ptlTruncatedAttempts`、`usage`、`reason`、`error`、`consecutiveFailures`、`circuitBroken`。
2. `SessionState.lastCompaction` 保留最近一次压缩终态摘要（`CompactionSummary`）。
3. `QueryEngine` 在处理 `compact_boundary` 剪裁 `mutableMessages` 后立即补发 `token_usage(phase='post_compact')`，确保进度条立刻回落。
4. direct-provider 模式下屏蔽 `setSDKStatus` 重复 `session_status` 发射，由 `compaction_status` 作为单一事实源；`SessionOwner` 仍保留 `session_status` 处理以兼容旧版或 mock Runtime。

---

## 6. 错误体系、正文隔离与流式完整性设计（已确认 D4）

### 6.1 扩充 `AgentErrorCode`（22 个）

| 新增错误码 | 触发来源 | 会话状态影响 | 宿主推荐动作 |
|---|---|---|---|
| context_length_exceeded | 本地 blocking_limit 拦截或远端 API prompt is too long / HTTP 413 | 保持 ready | 提示上下文已满，引导新建会话（绝不误判为崩溃） |
| content_filtered | 模型或网关内容安全拦截（stop_reason 为 refusal 或 content_filter） | 保持 ready | 提示修改输入内容，不自动重试相同请求 |
| max_output_tokens_exceeded | 模型输出触及 maxOutputTokens 且自动续写恢复耗尽 | 保持 ready | 提示拆分任务或调大 maxOutputTokens |
| stream_repetition_detected | 流式重复死循环守卫触发且重试预算耗尽 | 保持 ready | 提示输出异常循环，可重试或调整提示词 |

### 6.2 报错与正文彻底隔离

- direct-provider 模式下，`QueryEngine` 向外发出 `message.isApiErrorMessage === true` 的合成助手消息时，附带 `is_api_error_message: true`、`api_error` 与 `error_details`。
- `appServerNormalizer` 识别后不再产出 `assistant_text`（因此既不发 `message.completed` 也不写入持久化历史），而是直接产出结构化 `error(fatal: true, code, message)`，最终收敛到 `RunResult.error`。

### 6.3 流式撤回、结构化重试与崩溃诊断

- **流式撤回 `message.discarded`**：`query.ts` 触发 `tombstone` 时，`QueryEngine` 透传 `message_discarded`，`appServerNormalizer` 将 `upstream_message_id` 映射为已外发的 `publicMessageId[]`，`SessionOwner` 清理 `accumulatedTextByMessage` 并推送 `message.discarded({ runId, messageIds, reason })`。
- **结构化重试 `model.retry`**：将 `api_retry` 升级为 `model.retry` 事件（携带 `attempt`、`maxRetries`、`retryDelayMs`、`errorStatus`、`errorCode`、`errorCategory`、`message`），写入 `activeRun.retry`，同时保留 `diagnostic(warn)` 兼容消费。
- **崩溃诊断与持久化锁死**：`handleRuntimeExit` 保留并脱敏 `stderrTail`（上限 4 KiB）经 `diagnostic(error, 'runtime_crashed', ..., details)` 输出，同时将错误写入 `SessionState.error`；持久化写失败同步写入 `SessionState.persistence.{locked, error}`、`session.persistence` 与 `RunResult.persistenceError`。

---

## 7. 用量、实时上下文、历史与标准化 API

1. **用量与预警快照**：`usage.updated` 保持原有 4 个字段兼容，扩展 `cacheReadInputTokens`、`cacheCreationInputTokens`、`autoCompactThresholdTokens`、`contextWarning`、`phase`、`sessionTotals`；同步写入 `SessionState.usage`、`activeRun.usage` 与 `RunResult.usage`。
2. **实时上下文状态**：新增 `context.skill_invoked` 事件；`activeRun.referenceFiles` 实时同步 `domain_knowledge_read`。
3. **历史失败原因透出**：`PersistedTurn` 增加可选 `error?: { code: AgentErrorCode; message: string }`，从既有 journal `turn.finished` 无迁移成本读出并脱敏。
4. **SDK 工程标准化**：
   - `AgentSession.subscribe(listener)` 多监听器注册与退订（隔离回调异常，克隆隔离）。
   - `AgentSession.run(input, { signal })` 支持标准 `AbortSignal` 联动 `cancel()`。
   - 导出 `isRetryableErrorCode(code)` 与 `AgentSdkError.retryable`。
   - `DiagnosticEvent` 增加脱敏有界 `details?: Record<string, unknown>`。

---

## 8. 私有协议扩展（`sdk-observability-v1`）

- `src/protocol/v1.ts` 新增 `SDK_SERVER_CAPABILITY_OBSERVABILITY = 'sdk-observability-v1'`；Runtime `initialize` 声明该能力。
- 新增内部 `ServerEvent`（同步纳入 `appServerEventValidation.ts` 强制校验）：

| 内部事件 type | 方向与触发点 | 关键字段 | 映射为公开输出 |
|---|---|---|---|
| compaction_status | Runtime autoCompact / compact / QueryEngine | phase, trigger, preTokens?, postTokens?, ptlTruncatedAttempts?, usage?, reason?, errorCode?, errorMessage?, consecutiveFailures?, circuitBroken? | context.compaction + SessionState.lastCompaction + activeRun.compacting/phase |
| message_discarded | Runtime QueryEngine / Normalizer (tombstone) | messageIds, reason | message.discarded + 清理 activeRun.accumulatedTextByMessage |
| tool_input_started | Runtime Normalizer (content_block_start tool_use) | toolUseId, toolName | activeRun.phase = preparing_tool + run.phase |
| tool_input_progress | Runtime Normalizer (input_json_delta 节流) | toolUseId, toolName, inputBytes | run.phase 进度更新 |
| run_recovery | Runtime QueryEngine (max_output_tokens 续写) | kind, attempt, maxAttempts | activeRun.phase = recovering_output + run.phase |
| token_usage（扩展） | Runtime autoCompact / QueryEngine / turnRunner | phase 新增 post_compact，沿用 current/threshold/warning | usage.updated + SessionState.usage |
| error（增强） | Runtime Normalizer (拦截 isApiErrorMessage) | code, message, fatal | 取代假 assistant_text，收敛为精确 RunResult.error |

---

## 9. 已确认决策记录

| 决策编号 | 议题 | 最终方案 |
|---|---|---|
| D1 | dispose 过程态表达 | SessionState.lifecycle 正式新增 closing，并发送 session.state(closing) |
| D2 | 交互恢复后是否补发 run.state | 全部挂起交互清空后补发 run.state(status=running)，并修复并发交互状态重算 |
| D3 | 手动压缩 session.compact() 排期 | 留作 Phase 3 独立增量，本轮完成 Phase 1/2 全观测闭环与纯 SDK 侧标准化增强 |
| D4 | 报错与正文解耦 | isApiErrorMessage 不再发 message.completed，也不落盘历史，统一走 RunResult.error |

---

## 10. 验收标准

1. `npm run typecheck` 通过；公开 `.d.ts` 不泄露内部字段。
2. `npm run test:unit` 覆盖全部 22 个错误码（重点验证 `Prompt is too long` → `context_length_exceeded`）、`ready` 首帧保序、并发多交互状态重算、`closing` 过程态与失败重试、`persistenceLocked` 三点同步、`subscribe()`、`AbortSignal`、`PersistedTurn.error` 与 `stderrTail` 脱敏。
3. 执行 `npm run build:runtime:host` 后运行 `npm run test:integration`，覆盖：自动压缩成功与立即刷水位、压缩连续 3 次失败与熔断跳过、Prompt is too long 与 refusal 与 max_output_tokens 恢复、流式重试撤回 `message.discarded`、大工具入参 `preparing_tool`、崩溃 `stderrTail` 脱敏、`context.skill_invoked` 与历史失败详情。
4. 按版本规范同步接入文档与 Electron 示例，执行 `npm run pack:delivery -- --bump minor`（升至 `0.4.0`）并通过全量 `npm test`（含交付门禁与品牌洁净门禁）。真实 DeepSeek 端点与 Linux x64 / Electron 目标环境实机验收单独记录。
