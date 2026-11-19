# 05. 事件流、消息格式与流式协议

本章说明 `SessionOptions.onEvent` 的投递契约、15 种事件、轮次时序，以及历史、快照和实时增量的衔接。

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

1. **先更新权威状态，再触发回调**：`SessionOwner` 先更新内存状态（确保回调内调用 `session.getState()` 即看到新值），再通过 `structuredClone(event)` 投递隔离拷贝。
2. **回调异常隔离**：`onEvent` 同步异常会被捕获并记录到 `console.error`，不会打断模型执行或重跑；若宿主发起异步写盘或 IPC 发送，需自行处理 Promise 异常避免阻塞。
3. **唯一终态**：每条已接纳的轮次触发一次 `run.completed`。`run()` 返回该事件对应的结果。
4. **消息 ID**：用户消息 ID 等于 `runId`，助手增量与最终全文共享 `messageId`，两者的标识均和持久化历史一致。
5. **实例内排序**：`sequence` 在每个 `sessionInstanceId` 内从 1 连续递增，`getState().sequence` 是该快照的事件衔接位置。

## 2. 15 种 `AgentEvent` 速查矩阵

| 分组 | 事件 type | 触发时机 | 前端核心动作 |
|---|---|---|---|
| 生命周期 | session.state | 就绪（下一 tick）、崩溃或 dispose 完成 | 更新 ready/unavailable/closed 状态；unavailable 需弹窗提示重建 |
| 生命周期 | run.state | 任务接纳（started）、挂起或进入取消 | 更新运行态，started 携带已接纳用户消息 |
| 生命周期 | run.completed | 每条 Run 唯一终态（成功/失败/取消/中断） | 清理运行态与活跃工具；仅 status 为 completed 时交付 data/files |
| 正文消息 | message.delta | 助手文本流式合并增量推送 | 按 messageId 追加或创建气泡；绝不能替代 message.completed |
| 正文消息 | message.completed | 单条助手文本块结束时的权威全文 | 按 messageId 覆盖最终正文（兜底合帧尾片，防止字尾缺失） |
| 工具执行 | tool.started | 单个工具入参解析完成准备执行 | 按 toolUseId 创建工具卡片并展示入参 |
| 工具执行 | tool.progress | 目前仅 Bash 工具标准输出增量推送 | 按 toolUseId 追加控制台输出 |
| 工具执行 | tool.completed | 单个工具执行结束 | 按 toolUseId 标为成功/失败并展示 <= 1000 字符纯文本预览 |
| 人机交互 | interaction.requested | 需要提问（question）或审批（approval） | 以 interactionId 登记并展示交互卡片 |
| 人机交互 | interaction.resolved | 交互已回填、被取消、过期或超时撤销 | 按 interactionId 立即关闭卡片；无剩余挂起项时恢复运行态 |
| 上下文与诊断 | context.domain_knowledge | 每次 send()/run() 模型请求前目录预扫完毕 | 展示资料加载状态或异常告警 |
| 上下文与诊断 | context.skills | 配置 skillsDirs 时每次 send()/run() 模型请求前目录重扫完毕 | 展示可用技能清单、告警或目录异常 |
| 上下文与诊断 | context.compaction | 自动上下文压缩开始或结束 | compacting 为 true 时显示「正在压缩上下文…」提示 |
| 上下文与诊断 | usage.updated | 每轮模型响应 message_stop 及 Run 结束前 | 更新输入输出累计 token 与本地上下文占用进度条 |
| 上下文与诊断 | diagnostic | API 重试（如 429）、root 无沙盒权限降级或异常诊断通知 | 记录脱敏诊断日志，按需弱提示重试或权限降级告警 |

## 3. 典型 Run 完整事件时序

以下展示一个包含「资料加载 -> 快工具 `Read` -> 需审批 `Bash` -> `submit_result` -> 流式输出」的典型时序：

1. `run.state` (`status: 'started'`)
2. `context.domain_knowledge` (`status: 'loaded'`)；若会话配置了 `skillsDirs`，紧随其后并在首次模型请求前发出 `context.skills` (`status: 'loaded' | 'empty' | 'error'`)
3. `tool.started` (`toolName: 'Read'`, `toolUseId: 'tu_1'`)
4. `tool.completed` (`toolUseId: 'tu_1'`, `isError: false`) —— 快工具可能早于该轮 `usage.updated` 结束
5. `usage.updated` —— 首轮模型调用在 `message_stop` 时推送累计服务端用量
6. `tool.started` (`toolName: 'Bash'`, `toolUseId: 'tu_2'`)
7. `run.state` (`status: 'waiting_approval'`) -> `interaction.requested` (`kind: 'approval'`)
8. 宿主调用 `session.respond({ interactionId, kind: 'approval', decision: 'allow' })` -> `interaction.resolved` (`resolution: 'responded'`)
9. `tool.progress` (`toolUseId: 'tu_2'`) 多次 -> `tool.completed` (`toolUseId: 'tu_2'`)
10. `tool.started('submit_result')` -> `usage.updated`（第二轮模型调用在 `message_stop` 时推送，可能穿插在同步/并行工具之间） -> `tool.completed('submit_result')`
11. `message.delta` 多次 -> `message.completed` -> `usage.updated`（第三轮模型调用 `message_stop`）
12. `usage.updated`（临近 Run 结束前再次刷新最新 `estimatedContextTokens` 水位）
13. `run.completed` (`result.status: 'completed'`)

> 取消时的事件顺序提醒：若用户在 `waiting_approval` / `waiting_input` 阶段调用 `session.cancel()`，SDK 会先同步撤销挂起交互并发出 `interaction.resolved(reason='run_cancelled')`，然后在下一微任务发出 `run.state(status='cancelling')`，最后发出 `run.completed`。

## 4. 快照与实时事件衔接

主进程的展示缓存记录已接纳的用户消息和已完成的助手文本。主进程响应刷新或会话切换时，在同一个同步步骤采集展示缓存和 `session.getState()`，通过 IPC 一并返回。

1. 渲染层先监听并缓冲 IPC 事件，再请求刷新或切换会话。
2. 按 `messageId` 合并历史、`activeRun.userMessage` 和 `activeRun.assistantMessages`。按 `toolUseId` 恢复运行中的工具，按 `interactionId` 恢复全部 `pendingInteractions`。
3. 以 IPC 响应的 `sessionInstanceId` 绑定当前视图。只应用该实例中 `sequence` 大于快照序号的已缓冲事件，成功处理后按同一规则接续实时事件。
4. 用 `run.state` 在 `started` 时携带的 `userMessage` 展示已接纳的用户消息。助手增量按 ID 追加，`message.completed.text` 覆盖全文。完成后按 `run.completed` 更新状态和成果。

同一个 `sessionId` 可在续聊、重建或不同账户下使用，实例标识用于隔离各次打开的事件。序号用于快照衔接，历史游标仍由历史接口提供。Electron 示例的实际接线见 [10. Electron IPC 接线与目标环境验收](10-electron-ipc-and-deployment.md)。

窗口在会话创建期间重载时，首次请求可能得到空快照。收到尚未绑定实例的 `session.state(ready)` 后可重新请求主进程快照，以返回的实例标识绑定界面。

## 5. 全量 `AgentEvent` 类型与 JSON 载荷参考

### 5.1 会话与运行态事件

#### `session.state`
```ts
type SessionStateEvent = EventBase & {
  type: 'session.state'
  state: 'ready' | 'closed' | 'unavailable'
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
异常崩溃示例：
```json
{
  "type": "session.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 2,
  "timestamp": 1795000045210,
  "state": "unavailable",
  "error": {
    "code": "runtime_crashed",
    "message": "Runtime process exited unexpectedly (code=137, signal=null)"
  }
}
```

#### `run.state`
```ts
type RunStateEvent = EventBase & {
  type: 'run.state'
  runId: string
  status: 'started' | 'waiting_input' | 'waiting_approval' | 'cancelling'
  userMessage?: { messageId: string; text: string } // Only carried by started
}
```
```json
{
  "type": "run.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 3,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001000,
  "status": "started",
  "userMessage": {
    "messageId": "d3b07384-d113-4ec6-aaab-112233445566",
    "text": "说明当前工作区目录结构。"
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
  "sequence": 4,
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
    "invokedSkills": []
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
  "sequence": 7,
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
  "sequence": 8,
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
}
```
```json
{
  "type": "tool.completed",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 9,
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
  "sequence": 10,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000005900,
  "interactionId": "req-bash-1",
  "resolution": "responded",
  "reason": "User approved command in UI"
}
```
常见 `reason` 取值：审批响应（`kind: 'approval'` 且 `resolution: 'responded'`）中宿主提交的自定义 `reason`（`question` 类型响应无 `reason` 字段）；撤销/失效场景下的 `run_cancelled`、`session_disposed`、`runtime_crashed`、`run_ended`、`timeout`（权限等待超时配置生效时）及 `aborted`。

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
  "sequence": 11,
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
  "sequence": 12,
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

#### `context.compaction`
```ts
type CompactionEvent = EventBase & {
  type: 'context.compaction'
  runId: string
  compacting: boolean
}
```
```json
{
  "type": "context.compaction",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 13,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000007200,
  "compacting": true
}
```

#### `usage.updated`
```ts
type UsageUpdatedEvent = EventBase & {
  type: 'usage.updated'
  runId: string
  inputTokens: number
  outputTokens: number
  estimatedContextTokens: number
  maxContextTokens: number
}
```
```json
{
  "type": "usage.updated",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 14,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000007900,
  "inputTokens": 4280,
  "outputTokens": 312,
  "estimatedContextTokens": 4592,
  "maxContextTokens": 64000
}
```
> 双轨语义：`inputTokens` / `outputTokens` 是本轮各次模型请求累计服务端 token；`estimatedContextTokens` / `maxContextTokens` 是本地上下文占用估算与窗口上限，用于绘制进度条而非计费账单。

#### `diagnostic`
```ts
type DiagnosticEvent = EventBase & {
  type: 'diagnostic'
  level: 'info' | 'warn' | 'error'
  code?: AgentErrorCode
  message: string
}
```
```json
{
  "type": "diagnostic",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "sessionInstanceId": "6be657e7-4fac-4c18-aaab-998877665544",
  "sequence": 15,
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000008400,
  "level": "warn",
  "code": "model_rate_limited",
  "message": "Model request retrying (attempt=1, status=429)"
}
```

---

上一章：[04. 输入规范、结构化输出与成果交接](04-inputs-outputs-and-results.md) | 下一章：[06. 内置工具参考与权限安全模型](06-tools-and-permissions.md)
