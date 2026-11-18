# 05. 事件流、消息格式与流式协议

本章定义 `SessionOptions.onEvent` 的事件投递契约、14 种 `AgentEvent` 速查矩阵、典型 Run 时序、含历史消息水合的完整前端归并参考，以及全量事件 Schema 与 JSON 示例参考。

## 1. 事件投递契约与基础结构

所有事件共享基础字段 `EventBase`：

```ts
export interface EventBase {
  sessionId: string
  runId?: string
  timestamp: number // Unix 毫秒时间戳 (Date.now())
}
```

事件投递满足以下 4 条不变式：

1. **先更新权威状态，再触发回调**：`SessionOwner` 先更新内存状态（确保回调内调用 `session.getState()` 即看到新值），再通过 `structuredClone(event)` 投递隔离拷贝。
2. **回调异常隔离**：`onEvent` 同步异常会被捕获并记录到 `console.error`，不会打断模型执行或重跑；若宿主发起异步写盘或 IPC 发送，需自行处理 Promise 异常避免阻塞。
3. **唯一终态保证**：每条被 `send()` 接纳的 Run 有且仅有一次 `run.completed`。
4. **消息 ID 稳定对齐**：流式文本 `message.delta` 与最终全文 `message.completed` 共享同一个 `messageId`，该 ID 与持久化读出的 `PersistedMessage.messageId` 完全一致。

## 2. 14 种 `AgentEvent` 速查矩阵

| 分组 | 事件 type | 触发时机 | 前端核心动作 |
|---|---|---|---|
| 生命周期 | session.state | 就绪（下一 tick）、崩溃或 dispose 完成 | 更新 ready/unavailable/closed 状态；unavailable 需弹窗提示重建 |
| 生命周期 | run.state | 任务接纳（started）、挂起或进入取消 | 更新运行态指示；其中 started 映射为 running |
| 生命周期 | run.completed | 每条 Run 唯一终态（成功/失败/取消/中断） | 清理运行态与活跃工具；仅 status 为 completed 时交付 data/files |
| 正文消息 | message.delta | 助手文本流式合并增量推送 | 按 messageId 追加或创建气泡；绝不能替代 message.completed |
| 正文消息 | message.completed | 单条助手文本块结束时的权威全文 | 按 messageId 覆盖最终正文（兜底合帧尾片，防止字尾缺失） |
| 工具执行 | tool.started | 单个工具入参解析完成准备执行 | 按 toolUseId 创建工具卡片并展示入参 |
| 工具执行 | tool.progress | 目前仅 Bash 工具标准输出增量推送 | 按 toolUseId 追加控制台输出 |
| 工具执行 | tool.completed | 单个工具执行结束 | 按 toolUseId 标为成功/失败并展示 <= 1000 字符纯文本预览 |
| 人机交互 | interaction.requested | 需要提问（question）或审批（approval） | 以 interactionId 登记并展示交互卡片 |
| 人机交互 | interaction.resolved | 交互已回填、被取消、过期或超时撤销 | 按 interactionId 立即关闭卡片；无剩余挂起项时恢复运行态 |
| 上下文与诊断 | context.domain_knowledge | 每次 send() 模型请求前目录预扫完毕 | 展示资料加载状态或异常告警 |
| 上下文与诊断 | context.compaction | 自动上下文压缩开始或结束 | compacting 为 true 时显示「正在压缩上下文…」提示 |
| 上下文与诊断 | usage.updated | 每轮模型响应 message_stop 及 Run 结束前 | 更新输入输出累计 token 与本地上下文占用进度条 |
| 上下文与诊断 | diagnostic | API 重试（如 429）、root 无沙盒权限降级或异常诊断通知 | 记录脱敏诊断日志，按需弱提示重试或权限降级告警 |

## 3. 典型 Run 完整事件时序

以下展示一个包含「资料加载 -> 快工具 `Read` -> 需审批 `Bash` -> `submit_result` -> 流式输出」的典型时序：

1. `run.state` (`status: 'started'`)
2. `context.domain_knowledge` (`status: 'loaded'`)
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

## 4. 前端与主进程状态归并器参考（含历史水合）

以下实现补齐了用户消息与持久化 `runId` 的绑定、非完成轮次展示、`toolUseId` 工具卡片与 `usage` 消费，且与 `SessionState.activeRun.status`（`'running'`）保持严格一致：

```ts
import type {
  AgentEvent,
  DomainKnowledgeStatus,
  PendingInteraction,
  PersistedTurn,
  RunResult,
} from '@loom/agent-sdk'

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
  diagnostics: Array<{ level: 'info' | 'warn' | 'error'; code?: string; message: string }>
  lastResult?: RunResult
}

/** 从 getSessionMessages() 加载历史轮次（可按 messageId 去重避免重复渲染） */
export function hydratePersistedTurns(store: UiSessionStore, turns: PersistedTurn[]): void {
  const seen = new Set(store.messages.map((m) => m.id))
  for (const turn of turns) {
    for (const msg of turn.messages) {
      if (seen.has(msg.messageId)) continue
      seen.add(msg.messageId)
      store.messages.push({
        id: msg.messageId,
        role: msg.role,
        text: msg.text,
        runId: turn.runId,
      })
    }
    if (turn.status !== 'completed') {
      const sysId = `status-${turn.runId}`
      if (!seen.has(sysId)) {
        seen.add(sysId)
        store.messages.push({
          id: sysId,
          role: 'system',
          text: `历史轮次状态: ${turn.status}`,
          runId: turn.runId,
        })
      }
    }
  }
}

/** 宿主发送消息前先插入占位，待 send() 返回 runId 后写回真实 id 以匹配持久化 messageId */
export function registerSentUserMessage(store: UiSessionStore, tempId: string, text: string): UiChatMessage {
  const item: UiChatMessage = { id: tempId, role: 'user', text }
  store.messages.push(item)
  return item
}

export function bindSentUserRunId(item: UiChatMessage, runId: string): void {
  item.id = runId
  item.runId = runId
}

export function applyAgentEvent(store: UiSessionStore, ev: AgentEvent): void {
  switch (ev.type) {
    case 'session.state':
      store.lifecycle = ev.state
      if (ev.state !== 'ready') {
        store.runStatus = null
        store.compacting = false
      }
      break

    case 'run.state':
      store.runStatus = ev.status === 'started' ? 'running' : ev.status
      break

    case 'message.delta': {
      const existing = store.messages.find((m) => m.id === ev.messageId)
      if (existing) existing.text += ev.delta
      else store.messages.push({ id: ev.messageId, role: 'assistant', text: ev.delta, runId: ev.runId })
      break
    }

    case 'message.completed': {
      const existing = store.messages.find((m) => m.id === ev.messageId)
      if (existing) existing.text = ev.text
      else store.messages.push({ id: ev.messageId, role: 'assistant', text: ev.text, runId: ev.runId })
      break
    }

    case 'tool.started':
      store.toolsByUseId[ev.toolUseId] = {
        toolUseId: ev.toolUseId,
        toolName: ev.toolName,
        input: ev.input,
        progressText: '',
        status: 'running',
      }
      break

    case 'tool.progress': {
      const card = store.toolsByUseId[ev.toolUseId]
      if (card) card.progressText += ev.outputDelta
      break
    }

    case 'tool.completed': {
      const card = store.toolsByUseId[ev.toolUseId]
      if (card) {
        card.status = ev.isError ? 'error' : 'completed'
        card.outputPreview = ev.outputPreview
      }
      break
    }

    case 'interaction.requested':
      store.pendingInteractions[ev.interaction.interactionId] = ev.interaction
      break

    case 'interaction.resolved':
      delete store.pendingInteractions[ev.interactionId]
      if (
        store.runStatus &&
        store.runStatus !== 'cancelling' &&
        Object.keys(store.pendingInteractions).length === 0
      ) {
        store.runStatus = 'running'
      }
      break

    case 'context.domain_knowledge':
      store.domainKnowledge = ev.knowledge
      break

    case 'context.compaction':
      store.compacting = ev.compacting
      break

    case 'usage.updated':
      store.usage = {
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        estimatedContextTokens: ev.estimatedContextTokens,
        maxContextTokens: ev.maxContextTokens,
      }
      break

    case 'diagnostic':
      store.diagnostics.push({ level: ev.level, code: ev.code, message: ev.message })
      break

    case 'run.completed':
      store.runStatus = null
      store.compacting = false
      store.lastResult = ev.result
      break
  }
}
```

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
  "timestamp": 1795000000120,
  "state": "ready"
}
```
异常崩溃示例：
```json
{
  "type": "session.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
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
}
```
```json
{
  "type": "run.state",
  "sessionId": "8f2a9c4b-1234-4a5b-9c0d-112233445566",
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000001000,
  "status": "started"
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
    ]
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
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000004100,
  "toolUseId": "toolu_01XYZ",
  "toolName": "Read",
  "input": { "file_path": "/workspace/package.json" }
}
```

#### `tool.progress`
当前版本仅 `Bash` 工具在执行命令期间触发 `tool.progress`（标准输出与合并后的 stderr 增量推送）；其余 7 个内置工具不产生进度推送。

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
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000005900,
  "interactionId": "req-bash-1",
  "resolution": "responded",
  "reason": "User approved command in UI"
}
```
常见 `reason` 取值：用户提交的自定义 `reason`（`responded`）、`run_cancelled`、`session_disposed`、`runtime_crashed`、`run_ended`、`timeout`（权限等待超时配置生效时）及 `aborted`。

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
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "timestamp": 1795000008400,
  "level": "warn",
  "code": "model_rate_limited",
  "message": "Model request retrying (attempt=1, status=429)"
}
```

---

上一章：[04. 输入规范、结构化输出与成果交接](04-inputs-outputs-and-results.md) | 下一章：[06. 内置工具参考与权限安全模型](06-tools-and-permissions.md)
