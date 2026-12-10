# 05. 事件流、消息格式与流式协议

本章说明 `SessionOptions.onEvent` 与 `session.subscribe()` 的投递契约、轮次时序，以及历史、快照和实时增量的衔接。

## 1. 事件投递契约与基础结构

所有事件共享基础字段 `EventBase`：

```ts
export interface EventBase {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  runId?: string
  timestamp: number // Unix 毫秒时间戳 (Date.now())
}
```

事件按以下规则投递。

1. **先更新权威状态，再触发回调**：SDK 先更新内部权威状态（确保回调内调用 `session.getState()` 即看到新值），再按 FIFO 队列向构造期 `onEvent` 及所有通过 `session.subscribe()` 注册的监听器分别投递独立的 `structuredClone(event)` 隔离拷贝。
2. **回调异常隔离**：任意监听器的同步异常都会被捕获并记录到 `console.error`，不会打断模型执行或其他订阅者；但 SDK 不会 `await` 异步回调返回值——未捕获的异步 Promise 异常会触发宿主进程 `unhandledRejection`（Node >= 20 默认终止进程），且应避免在回调内执行耗时同步 I/O 阻塞事件循环。
3. **唯一终态**：每条已接纳的轮次触发一次 `run.completed`。`run()` 返回该事件对应的结果。
4. **消息 ID**：用户消息 ID 等于 `runId`，助手增量与最终全文共享 `messageId`，两者的标识均和持久化历史一致；被流式重试或内容拒绝撤回的消息通过 `message.discarded` 按同一 `messageId` 通知清理。
5. **实例内排序与首帧保序**：`sequence` 在每个 `sessionInstanceId` 内从 1 连续递增。正常启动路径下 `session.state(ready)` 必先于业务事件以 `sequence === 1` 投递（若在首帧刷出前 Runtime 已意外退出或协议失配，会跳过 `ready` 直接进入 `unavailable`）；`getState().sequence` 是该快照的事件衔接位置。

## 2. AgentEvent 速查矩阵

| 分组 | 事件 type | 触发时机 | 前端核心动作 |
|---|---|---|---|
| 生命周期 | session.state | 正常启动就绪（sequence 1）、进入 closing、崩溃/失配（unavailable）或 dispose 完成（closed） | 更新 ready/closing/unavailable/closed 状态；unavailable 结合 error 提示重建 |
| 生命周期 | session.persistence | 持久化日志写入或 fsync 失败触发会话只读锁定时 | 标记当前会话持久化只读锁定，提示排查磁盘后关闭再恢复 |
| 生命周期 | run.state | 任务接纳（started）、挂起（waiting_input / waiting_approval）、交互清空恢复（running）或进入取消（cancelling） | 更新运行控制流状态，started 携带已接纳用户消息 |
| 生命周期 | run.phase | 运行期细粒度阶段变化（含 preparing_tool 字节进度、retrying_model、recovering_output、compacting 等） | 驱动状态栏文案、防卡死感知与工具构造进度展示 |
| 生命周期 | run.completed | 每条 Run 唯一终态（成功/失败/取消/中断） | 清理运行态与活跃工具；仅 status 为 completed 时交付 data/files，同步检查 persistenceError |
| 正文消息 | message.delta | 助手文本流式合并增量推送 | 按 messageId 追加或创建气泡；绝不能替代 message.completed |
| 正文消息 | message.completed | 单条助手文本块结束时的权威全文（不含系统 API 报错正文） | 按 messageId 覆盖最终正文（兜底合帧尾片，防止字尾缺失） |
| 正文消息 | message.discarded | 流式重试或内容拒绝触发内核撤回孤儿文本块时 | 按 messageIds 移除已渲染的废弃气泡，避免残留半截文本 |
| 模型思考 | thinking.delta | 开启 model.thinking 后，端点返回可显示的思考增量 | 按 blockId 追加 delta |
| 模型思考 | thinking.completed | 单个思考块关闭 | 按 blockId 用 text 覆盖全文 |
| 模型思考 | thinking.discarded | 内核撤回响应或半截思考块随请求终止 | 按 blockIds 移除对应思考块 |
| 工具执行 | tool.started | 单个工具入参解析完成准备执行 | 按 toolUseId 创建工具卡片并展示入参 |
| 工具执行 | tool.progress | 目前仅 Bash 工具标准输出增量推送 | 按 toolUseId 追加控制台输出 |
| 工具执行 | tool.completed | 单个工具执行结束 | 按 toolUseId 标为成功或失败，展示预览并在 execution 存在时读取命令退出信息 |
| 人机交互 | interaction.requested | 需要提问（question）或审批（approval） | 以 interactionId 登记并展示交互卡片 |
| 人机交互 | interaction.resolved | 交互已回填、被取消或随轮次/会话终止撤销 | 按 interactionId 立即关闭卡片；若轮次仍在运行（未进入 cancelling）且所有挂起项已清空，紧随其后会收到 run.state(running) |
| 上下文与诊断 | context.domain_knowledge | 每次 send()/run() 模型请求前目录预扫完毕 | 展示资料加载状态或异常告警 |
| 上下文与诊断 | context.skills | 配置 skillsDirs 时每次 send()/run() 模型请求前目录重扫完毕 | 展示可用技能清单、告警或目录异常 |
| 上下文与诊断 | context.skill_invoked | 显式触发或模型调用 Skill 工具激活本地技能时实时发出 | 即时展示当前已激活的技能标识与触发来源 |
| 上下文与诊断 | context.compaction | 自动压缩开始、成功、失败或命中连续失败熔断/取消跳过时 | 按 phase 展示压缩进度、压缩前后 token 变化、失败告警或熔断提示 |
| 上下文与诊断 | model.retry | 模型请求命中可重试异常（如 429 或断流）并准备退避重试时 | 展示第 N/M 次重试与退避倒计时 |
| 上下文与诊断 | usage.updated | 每次模型调用前（pre_call）、响应结束（message_stop）、压缩后（post_compact）及轮次结束（turn_end） | 更新本轮与会话累计 token（含 cache token）、动态压缩阈值与上下文预警进度条 |
| 上下文与诊断 | diagnostic | API 重试兼容告警、权限降级、崩溃 stderrTail（脱敏有界 details）或内部异常诊断 | 记录脱敏诊断日志供排障与审计 |

## 3. 典型 Run 完整事件时序

以下展示一个包含「资料加载 → 第 1 轮调用 `Read` → 第 2 轮调用需审批 `Bash` → 第 3 轮 `submit_result` → 第 4 轮流式回复」的典型时序（已标出 `0.4.0` 的 `run.phase` 与 `usage.updated.phase`）：

1. `run.state` (`status: 'started'`) → `run.phase` (`phase: 'waiting_model'`)
2. `run.phase` (`phase: 'preparing_context'`) → `context.domain_knowledge` (`status: 'loaded'`)；若配置了 `skillsDirs`，紧随发出 `context.skills`
3. `usage.updated` (`phase: 'pre_call'`) —— 第 1 轮模型请求前推送上下文水位
4. `run.phase` (`phase: 'preparing_tool'`)（构造大体积入参时触发）→ `run.phase` (`phase: 'executing_tools'`) → `tool.started` (`toolName: 'Read'`, `toolUseId: 'tu_1'`)
5. `tool.completed` (`toolUseId: 'tu_1'`, `isError: false`) → `run.phase` (`phase: 'waiting_model'`)；同轮 `usage.updated` (`phase: 'message_stop'`) 推送第 1 轮模型累计用量（快工具可能早于 `message_stop` 结束）
6. 第 2 轮模型请求：`usage.updated` (`phase: 'pre_call'`) → `run.phase` (`phase: 'executing_tools'`) → `tool.started` (`toolName: 'Bash'`, `toolUseId: 'tu_2'`)
7. `run.state` (`status: 'waiting_approval'`) → `run.phase` (`phase: 'waiting_interaction'`) → `interaction.requested` (`kind: 'approval'`)
8. 宿主调用 `session.respond({ interactionId, kind: 'approval', decision: 'allow' })` → `interaction.resolved` (`resolution: 'responded'`) → `run.state` (`status: 'running'`) → `run.phase` (`phase: 'executing_tools'`)
9. `tool.progress` (`toolUseId: 'tu_2'`) 多次 → `tool.completed` (`toolUseId: 'tu_2'`) → `run.phase` (`phase: 'waiting_model'`)；第 2 轮 `usage.updated` (`phase: 'message_stop'`) 在该轮流结束时推送
10. 第 3 轮模型请求：`usage.updated` (`phase: 'pre_call'`) → `tool.started('submit_result')` → `tool.completed('submit_result')` → `usage.updated` (`phase: 'message_stop'`)
11. 第 4 轮模型请求：`usage.updated` (`phase: 'pre_call'`) → `run.phase` (`phase: 'streaming_text'`) → `message.delta` 多次 → `message.completed` → `usage.updated` (`phase: 'message_stop'`)
12. `usage.updated` (`phase: 'turn_end'`) → `run.phase` (`phase: 'committing'`)
13. `run.completed` (`result.status: 'completed'`)

> 取消时的事件顺序提醒：若用户在 `waiting_approval` / `waiting_input` 阶段调用 `session.cancel()`，SDK 会先同步撤销挂起交互并发出 `interaction.resolved(reason='run_cancelled')`，然后在下一微任务发出 `run.state(status='cancelling')`，最后发出 `run.completed`。

## 4. 快照与实时事件衔接

主进程的展示缓存记录已接纳的用户消息和已完成的助手文本。主进程响应刷新或会话切换时，在同一个同步步骤采集展示缓存和 `session.getState()`，通过 IPC 一并返回。

1. 渲染层先监听并缓冲 IPC 事件，再请求刷新或切换会话。
2. 按 `messageId` 合并历史、`activeRun.userMessage` 和 `activeRun.assistantMessages`。按 `toolUseId` 恢复运行中的工具，按 `interactionId` 恢复全部 `pendingInteractions`。
   开启思考时，使用 `activeRun.thinkingBlocks` 按 `blockId` 恢复本轮的 `text` 与 `completed` 状态，再按快照的 `sequence` 接入后续增量。宿主和 Docker 模式在开启后从空数组开始，关闭时省略该字段。
3. 以 IPC 响应的 `sessionInstanceId` 绑定当前视图。只应用该实例中 `sequence` 大于快照序号的已缓冲事件，成功处理后按同一规则接续实时事件。
4. 用 `run.state` 在 `started` 时携带的 `userMessage` 展示已接纳的用户消息；助手增量按 ID 追加，`message.completed.text` 覆盖全文；收到 `message.discarded` 时按 `event.messageIds` 从视图与主进程展示缓存中移除废弃气泡；完成后按 `run.completed` 更新状态和成果。

同一个 `sessionId` 可在续聊、重建或不同账户下使用，实例标识用于隔离各次打开的事件。序号用于快照衔接，历史游标仍由历史接口提供。Electron 示例的实际接线见 [10. Electron IPC 接线与目标环境验收](10-electron-ipc-and-deployment.md)。

窗口在会话创建期间重载时，首次请求可能得到空快照。收到尚未绑定实例的 `session.state(ready)` 后可重新请求主进程快照，以返回的实例标识绑定界面。

## 5. 全量 `AgentEvent` 类型与 JSON 载荷参考

### 5.1 会话与运行态事件

#### `session.state`
```ts
type SessionStateEvent = EventBase & {
  type: 'session.state'
  state: 'ready' | 'closing' | 'closed' | 'unavailable'
  error?: { code: AgentErrorCode; message: string }
}
```
```json
{
  "type": "session.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 1,
  "timestamp": 1795000000120,
  "state": "ready"
}
```
异常崩溃示例（独立会话实例）：
```json
{
  "type": "session.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "9c3d11a0-2f81-4b10-9e77-001122334455",
  "sequence": 2,
  "timestamp": 1795000045210,
  "state": "unavailable",
  "error": {
    "code": "runtime_crashed",
    "message": "Runtime process exited unexpectedly (code=137, signal=null)"
  }
}
```

#### `session.persistence`
```ts
type SessionPersistenceEvent = EventBase & {
  type: 'session.persistence'
  locked: boolean
  error?: { code: 'session_persistence_failed'; message: string }
}
```
```json
{
  "type": "session.persistence",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 19,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000012300,
  "locked": true,
  "error": {
    "code": "session_persistence_failed",
    "message": "ENOSPC: no space left on device"
  }
}
```

#### `run.state`
```ts
type RunStateEvent = EventBase & {
  type: 'run.state'
  runId: string
  status: 'started' | 'running' | 'waiting_input' | 'waiting_approval' | 'cancelling'
  userMessage?: { messageId: string; text: string } // Only carried by started
}
```
```json
{
  "type": "run.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 2,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001000,
  "status": "started",
  "userMessage": {
    "messageId": "d3b07384-d113-4ec6-aaab-112233445566",
    "text": "说明当前工作区目录结构。"
  }
}
```

#### `run.phase`
```ts
type RunPhaseEvent = EventBase & {
  type: 'run.phase'
  runId: string
  phase: RunPhase
  detail?: RunPhaseDetail
}
```
```json
{
  "type": "run.phase",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 3,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001800,
  "phase": "preparing_tool",
  "detail": {
    "toolUseId": "toolu_01WRITE",
    "toolName": "Write",
    "inputBytes": 8192
  }
}
```

#### `run.completed`
```ts
type RunCompletedEvent = EventBase & {
  type: 'run.completed'
  runId: string
  result: RunResult
}
```
```json
{
  "type": "run.completed",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 20,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000012450,
  "result": {
    "runId": "d3b07384-d113-4ec6-aaab-112233445566",
    "status": "completed",
    "text": "已完成目录分析并生成交付清单。",
    "data": { "fileCount": 12 },
    "files": [
      {
        "path": "/workspace/output/summary.json",
        "name": "summary.json",
        "mimeType": "application/json"
      }
    ],
    "referenceFiles": [
      "/opt/domain-docs/protocol.md"
    ],
    "invokedSkills": [],
    "usage": {
      "run": {
        "inputTokens": 4280,
        "outputTokens": 312,
        "cacheReadInputTokens": 1200,
        "cacheCreationInputTokens": 200
      },
      "session": {
        "inputTokens": 12800,
        "outputTokens": 980,
        "cacheReadInputTokens": 3600,
        "cacheCreationInputTokens": 200
      },
      "estimatedContextTokens": 4592,
      "maxContextTokens": 64000,
      "autoCompactThresholdTokens": 42808,
      "contextWarning": "none",
      "updatedAt": 1795000012400
    }
  }
}
```

### 5.2 助手文本消息事件

#### `message.delta`
Runtime 内置流式合帧器（首帧立即下发以降低首字延迟，后续按至少 16 字符或 `totalLen / 64` 阈值自适应合并发送增量）。**注意：当 `content_block_stop` 到达时，末尾不足阈值的新增尾片不会再单独发一次 `message.delta`，而是直接随完整的 `message.completed.text` 一次性送达。**

```ts
type MessageDeltaEvent = EventBase & {
  type: 'message.delta'
  runId: string
  messageId: string
  delta: string
}
```
```json
{
  "type": "message.delta",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 5,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000002310,
  "messageId": "d3b07384-d113-4ec6-aaab-112233445566:a:1",
  "delta": "当前工作区包含以下模块："
}
```

#### `message.completed`
```ts
type MessageCompletedEvent = EventBase & {
  type: 'message.completed'
  runId: string
  messageId: string
  text: string
}
```
```json
{
  "type": "message.completed",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 6,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000003890,
  "messageId": "d3b07384-d113-4ec6-aaab-112233445566:a:1",
  "text": "当前工作区包含以下模块：src/、tests/ 与 docs/。"
}
```

#### `message.discarded`
当流式输出触发自动重发或内容安全拒绝撤回孤儿文本块时发出。宿主应按 `messageIds` 删除已渲染的废弃气泡，避免界面与最终 `RunResult.text` 或历史记录不一致。

```ts
type MessageDiscardedEvent = EventBase & {
  type: 'message.discarded'
  runId: string
  messageIds: string[]
  reason: 'stream_retry' | 'content_refusal'
}
```
```json
{
  "type": "message.discarded",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 7,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000003950,
  "messageIds": ["d3b07384-d113-4ec6-aaab-112233445566:a:1"],
  "reason": "stream_retry"
}
```

#### 思考流

思考事件与正文共用会话实例、序列号及轮次标识。Runtime 给每个思考块分配独立的 `blockId`，宿主用它关联增量、完成、撤回和快照。同一轮跨多次模型请求时可以包含多个思考块，Electron Demo 按 `runId` 合并展示。已完成的块仍可能因同轮重试或空回复自愈被撤回。未完成的块在终态前撤回，包括 Docker Bridge 意外断开后 SDK 合成终态的情况。

思考文本独立于 `RunResult.text` 与 `getSessionMessages()` 的历史正文。公开事件和快照中的思考文本经过凭证脱敏。代理在保留事件序号时可能发送空 `delta`，界面可跳过该片段。Electron Demo 在打开的会话内保留展示副本，窗口重载后可恢复。持久化会话的 Runtime 检查点为模型续聊保存原始思考块和签名。

```ts
type ThinkingDeltaEvent = EventBase & {
  type: 'thinking.delta'
  runId: string
  blockId: string
  delta: string
}
type ThinkingCompletedEvent = EventBase & {
  type: 'thinking.completed'
  runId: string
  blockId: string
  text: string
}
type ThinkingDiscardedEvent = EventBase & {
  type: 'thinking.discarded'
  runId: string
  blockIds: string[]
}
```

```json
[
  {"type":"thinking.delta","sessionId":"example","sessionInstanceId":"instance-1","runId":"run-1","sequence":7,"timestamp":1795000004000,"blockId":"block-1","delta":"先读取文件"},
  {"type":"thinking.completed","sessionId":"example","sessionInstanceId":"instance-1","runId":"run-1","sequence":8,"timestamp":1795000004030,"blockId":"block-1","text":"先读取文件，再核对内容。"},
  {"type":"thinking.discarded","sessionId":"example","sessionInstanceId":"instance-1","runId":"run-1","sequence":9,"timestamp":1795000004060,"blockIds":["block-1"]}
]
```

### 5.3 工具执行事件

#### `tool.started`
```ts
type ToolStartedEvent = EventBase & {
  type: 'tool.started'
  runId: string
  toolUseId: string
  toolName: string
  input: Record<string, unknown>
}
```
```json
{
  "type": "tool.started",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 8,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000004100,
  "toolUseId": "toolu_01XYZ",
  "toolName": "Read",
  "input": { "file_path": "/workspace/package.json" }
}
```

#### `tool.progress`
当前版本仅 `Bash` 工具在执行命令期间触发 `tool.progress`（标准输出与合并后的 stderr 增量推送）；其余内置工具（含 `Skill`）不产生进度推送。

```ts
type ToolProgressEvent = EventBase & {
  type: 'tool.progress'
  runId: string
  toolUseId: string
  toolName: string
  outputDelta: string
}
```
```json
{
  "type": "tool.progress",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 9,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000006200,
  "toolUseId": "toolu_02BASH",
  "toolName": "Bash",
  "outputDelta": "npm test passed (12 files)\n"
}
```

#### `tool.completed`
SDK 将 `outputPreview` 截断为最多 **1,000 个字符**（`result.slice(0, 1000)`）纯文本，仅用于预览展示，不得用于反解工具结构化结果。

```ts
type ToolCompletedEvent = EventBase & {
  type: 'tool.completed'
  runId: string
  toolUseId: string
  toolName: string
  isError: boolean
  outputPreview: string
  execution?: ToolExecutionOutcome
}
```

```ts
type ToolExecutionOutcome = {
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  cancelled?: boolean
}
```

Bash 有执行记录时可提供 `execution`，宿主模式与 Docker 模式使用同一结构。审批拒绝、启动前失败及其他工具可以省略该字段。单次工具的 `exitCode` 与整个轮次的 `run.completed.result.status` 各自表达命令和任务结果。

```json
{
  "type": "tool.completed",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 10,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000004220,
  "toolUseId": "toolu_01XYZ",
  "toolName": "Read",
  "isError": false,
  "outputPreview": "{\n  \"name\": \"sample-app\",\n  \"version\": \"1.0.0\"\n}"
}
```

### 5.4 人机交互事件

#### `interaction.requested`
```ts
type InteractionRequestedEvent = EventBase & {
  type: 'interaction.requested'
  runId: string
  interaction: PendingInteraction
}
```
提问与审批具体结构示例见 [07. 人机交互：提问与审批回填](07-interactions-and-human-in-the-loop.md)。

#### `interaction.resolved`
```ts
type InteractionResolvedEvent = EventBase & {
  type: 'interaction.resolved'
  runId: string
  interactionId: string
  resolution: 'responded' | 'cancelled'
  reason?: string
}
```
```json
{
  "type": "interaction.resolved",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 11,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000005900,
  "interactionId": "req-bash-1",
  "resolution": "responded",
  "reason": "User approved command in UI"
}
```
常见 `reason` 取值：审批响应（`kind: 'approval'` 且 `resolution: 'responded'`）中宿主提交的自定义 `reason`（`question` 类型响应无 `reason` 字段）；撤销/失效场景下的 `run_cancelled`、`session_disposed`、`runtime_crashed`、`run_ended` 及 `aborted`（SDK 模式下权限等待默认不自动超时，由宿主通过 `cancel()` / `dispose()` 或自行计时控制）。

### 5.5 上下文、用量与诊断事件

#### `context.domain_knowledge`
```ts
type DomainKnowledgeEvent = EventBase & {
  type: 'context.domain_knowledge'
  runId: string
  knowledge: DomainKnowledgeStatus
}
```
```json
{
  "type": "context.domain_knowledge",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 12,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001050,
  "knowledge": {
    "directory": "/opt/robotics/domain-docs",
    "status": "loaded",
    "entryFiles": ["/opt/robotics/domain-docs/README.md"],
    "totalMarkdownFiles": 14,
    "truncated": false
  }
}
```

#### `context.skills`
```ts
type SkillsContextEvent = EventBase & {
  type: 'context.skills'
  runId: string
  skills: SkillsStatus
}
```
```json
{
  "type": "context.skills",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 13,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001080,
  "skills": {
    "directories": ["/opt/app/skills"],
    "status": "loaded",
    "skills": [
      {
        "name": "code-review",
        "description": "Structured code review checklist",
        "sourceDir": "/opt/app/skills",
        "skillDir": "/opt/app/skills/code-review",
        "skillFile": "/opt/app/skills/code-review/SKILL.md",
        "userInvocable": true,
        "disableModelInvocation": false
      }
    ],
    "totalSkills": 1,
    "truncated": false,
    "warnings": []
  }
}
```

#### `context.skill_invoked`
```ts
type SkillInvokedEvent = EventBase & {
  type: 'context.skill_invoked'
  runId: string
  skill: InvokedSkillRef
}
```
```json
{
  "type": "context.skill_invoked",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 14,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001200,
  "skill": {
    "name": "code-review",
    "skillDir": "/opt/app/skills/code-review",
    "skillFile": "/opt/app/skills/code-review/SKILL.md",
    "trigger": "explicit"
  }
}
```

#### `context.compaction`
```ts
type CompactionEvent = EventBase & {
  type: 'context.compaction'
  runId: string
  compacting: boolean
  phase: 'started' | 'completed' | 'failed' | 'skipped'
  trigger: 'auto' | 'manual'
  preTokens?: number
  postTokens?: number
  ptlTruncatedAttempts?: number
  usage?: CompactionUsage
  reason?: 'circuit_breaker_open' | 'not_enough_messages' | 'cancelled'
  error?: { code: AgentErrorCode; message: string }
  consecutiveFailures?: number
  circuitBroken?: boolean
}
```
```json
{
  "type": "context.compaction",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 15,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000007200,
  "compacting": false,
  "phase": "completed",
  "trigger": "auto",
  "preTokens": 46200,
  "postTokens": 11400,
  "usage": {
    "inputTokens": 1100,
    "outputTokens": 180,
    "cacheReadInputTokens": 320
  }
}
```
> 自动压缩成功后，Runtime 会紧随其后立即推送一条 `phase: 'post_compact'` 的 `usage.updated`，便于进度条瞬间回落；若自动压缩连续失败达到熔断上限（3 次），`failed` 事件会标记 `circuitBroken: true`，后续跳过时发出 `phase: 'skipped'` 与 `reason: 'circuit_breaker_open'`；压缩中途被取消时发出 `phase: 'skipped'` 与 `reason: 'cancelled'`（不附带 `error`）。非 `started` 终态摘要同步保存在 `SessionState.lastCompaction`。
> 如果压缩后的首次生成超窗，Runtime 移除历史附件并重试时会补发 `post_compact` 来修正用量，并同步更新 `SessionState.lastCompaction.postTokens`。

#### `model.retry`
```ts
type ModelRetryEvent = EventBase & {
  type: 'model.retry'
  runId: string
  attempt: number
  maxRetries?: number
  retryDelayMs?: number
  errorStatus?: number | null
  errorCode?: AgentErrorCode
  errorCategory?: string
  message: string
}
```
```json
{
  "type": "model.retry",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 16,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000007500,
  "attempt": 1,
  "maxRetries": 2,
  "retryDelayMs": 1000,
  "errorStatus": 429,
  "errorCode": "model_rate_limited",
  "errorCategory": "rate_limit",
  "message": "Model request retrying (attempt=1, status=429)"
}
```

#### `usage.updated`
```ts
type UsageUpdatedEvent = EventBase & {
  type: 'usage.updated'
  runId: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  estimatedContextTokens: number
  maxContextTokens: number
  autoCompactThresholdTokens?: number
  contextWarning: 'none' | 'approaching' | 'critical'
  phase?: 'pre_call' | 'message_stop' | 'post_compact' | 'turn_end'
  sessionTotals: TokenUsageCounters
}
```
```json
{
  "type": "usage.updated",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 17,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000007900,
  "inputTokens": 4280,
  "outputTokens": 312,
  "cacheReadInputTokens": 1200,
  "cacheCreationInputTokens": 200,
  "estimatedContextTokens": 4592,
  "maxContextTokens": 64000,
  "autoCompactThresholdTokens": 42808,
  "contextWarning": "none",
  "phase": "message_stop",
  "sessionTotals": {
    "inputTokens": 12800,
    "outputTokens": 980,
    "cacheReadInputTokens": 3600,
    "cacheCreationInputTokens": 200
  }
}
```
> 双轨与结构提示：`inputTokens` / `outputTokens` / `cacheReadInputTokens` / `cacheCreationInputTokens` 是本轮各次模型请求累计服务端 token，`sessionTotals` 为当前会话实例（`sessionInstanceId`）内存累计（重启或 `resumeAgentSession` 后从 0 重新累计）；`estimatedContextTokens` / `maxContextTokens` / `autoCompactThresholdTokens` 与 `contextWarning` 用于绘制上下文水位进度条与自动压缩预警而非计费账单。最新快照同步保存为嵌套对象 `SessionUsageSnapshot`（`SessionState.usage`、`activeRun.usage`、`RunResult.usage`，详见 [03 § 1](03-lifecycle-and-state-machine.md#1-公开接口与状态快照定义)）。

#### `diagnostic`
```ts
type DiagnosticEvent = EventBase & {
  type: 'diagnostic'
  level: 'info' | 'warn' | 'error'
  code?: AgentErrorCode
  message: string
  details?: Record<string, unknown>
}
```
```json
{
  "type": "diagnostic",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 18,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000008400,
  "level": "warn",
  "code": "model_rate_limited",
  "message": "Model request retrying (attempt=1, status=429)",
  "details": {
    "attempt": 1,
    "errorStatus": 429
  }
}
```
> Runtime 意外崩溃且子进程产生非空 `stderr` 时，SDK 会在发出 `session.state(unavailable)` 前附加一条 `code: 'runtime_crashed'` 的 `diagnostic(error)`，并在 `details` 中携带已脱敏、末尾截断至 4096 字符的 `stderrTail`、`exitCode` 与 `signal`。

---

上一章：[04. 输入规范、结构化输出与成果交接](04-inputs-outputs-and-results.md) | 下一章：[06. 内置工具参考与权限安全模型](06-tools-and-permissions.md)
