# 07. 人机交互：提问与审批回填

当 Agent 需要用户提供额外信息（`AskUserQuestion`）或执行受控敏感操作（`Bash`、工作区外文件访问、受保护路径写入）时，Run 会进入挂起等待状态并通过事件流向宿主投递交互卡片。本章完整说明交互数据结构、答案归一化规则、`respond()` 回执状态机及防竞态编码规范。

## 1. 公开类型定义

```ts
export interface QuestionOption {
  label: string
  description?: string
}

export interface QuestionItem {
  id: string
  header?: string
  question: string
  options?: QuestionOption[]
  multiSelect?: boolean
}

export type PendingInteraction =
  | {
      interactionId: string
      runId: string
      kind: 'question'
      questions: QuestionItem[]
    }
  | {
      interactionId: string
      runId: string
      kind: 'approval'
      toolName: string
      toolUseId: string
      input: Record<string, unknown>
      /** 协议保留字段：当前真实 Runtime 下发的审批请求中恒为 undefined，UI 风险提示请按 toolName 与 input 生成 */
      reason?: string
    }

export type InteractionResponse =
  | {
      interactionId: string
      kind: 'question'
      answers: Record<string, string | string[]>
    }
  | {
      interactionId: string
      kind: 'approval'
      decision: 'allow' | 'deny'
      reason?: string
    }

export interface ResponseReceipt {
  interactionId: string
  status: 'applied' | 'duplicate' | 'expired' | 'not_found'
}
```

## 2. 提问类交互（`kind: 'question'`）

触发交互时，宿主在 `interaction.requested` 中收到的 `interaction` 快照示例：

```json
{
  "interactionId": "q_req_1",
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "kind": "question",
  "questions": [
    {
      "id": "Output",
      "header": "Output",
      "question": "希望输出什么格式？",
      "multiSelect": false,
      "options": [
        { "label": "JSON", "description": "结构化机器可读输出" },
        { "label": "Markdown", "description": "人工审阅报告" }
      ]
    }
  ]
}
```

### 2.1 问题 `id` 的生成与唯一性保障

SDK 在接收到内核 `AskUserQuestion` 请求后，会自动通过以下确定性逻辑为每个问题生成在当前交互内唯一的 `id`：

1. 若原始项已有非空 `id`，以其作为基础 ID；否则若有非空 `header`，使用 `header`；否则回退为 `q_${idx}`（如 `q_0`、`q_1`）。
2. 若同一张交互卡片中出现重复基础 ID（例如两个问题使用了相同的 `header`），SDK 自动按顺序追加 `_${suffix}`（如 `Target_1`）保证所有 `questions[i].id` 严格互不相同。

### 2.2 答案提交格式与归一化

宿主 UI 只需以 `QuestionItem.id` 为键填写 `answers`（查找顺序为先全集匹配 `item.id`，未命中再兼容匹配 `item.question`，推荐始终使用 `id`）：

- **单选 / 自由文本输入**：值为 `string`（例如 `{ [q.id]: 'JSON' }` 或用户输入自定义内容 `'自定义输出'`）。若某题的 `options` 为空或宿主界面提供「其他 / 自定义输入」文本框，直接把用户输入的文本作为 `string` 提交即可。
- **多选问题（`multiSelect: true`）**：值为 `string[]`（例如 `{ [q.id]: ['JSON', 'Markdown'] }`）；SDK 内部将其自动拼接为 `', '` 分隔字符串（`'JSON, Markdown'`）并映射为内核所需的 `question.question -> string` 结构。
- **一次提问多道题**：当 `interaction.questions` 包含 2 至 4 个问题时，宿主应在界面收集全部问题的答案后，合并在同一次 `answers` 对象中一次性提交给 `session.respond()`。
- **校验边界（需要宿主表单把关）**：
  - SDK 会拒绝**非对象或数组**、**属于未知问题的键**、**同一问题同时用 `id` 和 `question` 重复作答**以及**值既非 `string` 也非 `string[]`**（抛出 `invalid_config`，卡片仍保持挂起可供重提）。
  - 但 SDK **不会**拦截空对象 `{}`、漏答部分问题或单选误传 `string[]`（仍会按 `, ` 拼接后发出），因此完整性与单选/多选限制应由宿主 UI 表单自行校验。

```ts
import type { AgentSession, PendingInteraction, ResponseReceipt } from '@loom/agent-sdk'

export async function submitQuestionAnswers(
  session: AgentSession,
  interaction: Extract<PendingInteraction, { kind: 'question' }>,
  answersByQuestionId: Record<string, string | string[]>,
): Promise<ResponseReceipt> {
  // 多题示例：{ [q0.id]: ['JSON', 'Markdown'], [q1.id]: '自定义补充说明' }
  return session.respond({
    interactionId: interaction.interactionId,
    kind: 'question',
    answers: answersByQuestionId,
  })
}
```

> 拒绝回答的场景：对于 `AskUserQuestion`，公开 `InteractionResponse` 的 `kind: 'question'` 不提供 `deny` 决策分支；若用户不愿回答并希望终止当前任务，应引导用户点击「停止 / 取消任务」，由宿主调用 `session.cancel()`（这会自动撤销当前问题并尝试收敛 Run）。

## 3. 审批类交互（`kind: 'approval'`）

当模型调用 `Bash`、试图读写允许目录以外的路径或修改受保护目录/文件时，SDK 发出 `run.state` (`waiting_approval`) 和 `interaction.requested` (`kind: 'approval'`)。典型事件体示例：

```json
{
  "interactionId": "req-bash-1",
  "runId": "d3b07384-d113-4ec6-aaab-112233445566",
  "kind": "approval",
  "toolName": "Bash",
  "toolUseId": "toolu_01Bash",
  "input": { "command": "ls -la /etc", "description": "List /etc directory" }
}
```

- **单次授权原则**：只接受 `'allow'`（允许本次执行）或 `'deny'`（拒绝本次执行）。SDK 不支持「本会话始终允许」、「永久规则保存」或「在审批中改写工具入参」。若创建会话时配置了 `permissionMode: 'bypassPermissions'`，常规文件读写与 `Bash` 命令不再触发审批，但 `.git/` 等 `safetyCheck` 敏感路径以及提问类交互 `AskUserQuestion`（`kind: 'question'`）仍会挂起并等待宿主回填。
- **`reason` 字段说明**：请求侧 `interaction.reason` 当前恒为 `undefined`（风险与原因文案需 UI 结合 `toolName` 和 `input` 自行构造）；响应侧用户传入的 `reason` 仅作日志备注并原样透传给 `interaction.resolved.reason`，不会篡改工具参数。
- **拒绝后的行为**：决策为 `'deny'` 时，该次工具调用立即返回权限拒绝错误给模型（`tool.completed` 标记 `isError: true`），模型通常会在同一 Run 中向用户说明受限原因或尝试无需越权的替代方案，并不会自动导致整个 Run 崩溃。

```ts
import type { AgentSession, PendingInteraction, ResponseReceipt } from '@loom/agent-sdk'

export async function submitToolApproval(
  session: AgentSession,
  interaction: Extract<PendingInteraction, { kind: 'approval' }>,
  decision: 'allow' | 'deny',
  reason?: string,
): Promise<ResponseReceipt> {
  return session.respond({
    interactionId: interaction.interactionId,
    kind: 'approval',
    decision,
    ...(reason ? { reason } : {}),
  })
}
```

## 4. `session.respond()` 回执状态机与错误处理

调用 `session.respond(input)` 会等待 Runtime 通过 `permission/respond` RPC 确认已接收回填结果，然后返回 `ResponseReceipt`：

```mermaid
stateDiagram-v2
  [*] --> Pending : interaction.requested 发出
  Pending --> InFlight : 首次 respond() 通过校验
  Pending --> Cancelled : 取消 / 结束 / 关闭 / 崩溃
  InFlight --> InFlight : 并发调用复用在途结果
  InFlight --> Applied : ok=true → 返回 applied
  InFlight --> Pending : 拒绝或异常 → reject 并保留卡片
  InFlight --> Cancelled : 往返期间失效 → 返回 expired
  Applied --> Applied : 重复调用 → 返回 duplicate
  Cancelled --> Cancelled : 重复调用 → 返回 expired
  note right of Pending
    未知 interactionId 直接返回 not_found；
    参数非法直接 reject invalid_config
  end note
```

| 回执 status | 触发条件 | 宿主 UI 推荐处理 |
|---|---|---|
| applied | 本次回填已被 Runtime 正式接收并解除挂起；SDK 已发出 interaction.resolved | 移除或置灰交互卡片为「已提交」，等待后续运行事件（注意 applied 不等于 Run 已完成） |
| duplicate | 同一 interactionId 此前已成功回填（含并发双击时第二个 Promise 复用同一在途结果） | 忽略重复点击并确保移除残留卡片 |
| expired | 该交互已因任务取消（cancel）、回合结束（run_ended）、会话关闭（dispose）、崩溃或 Runtime 主动撤销而失效 | 立即关闭/移除卡片，向用户提示操作已过期 |
| not_found | 当前会话中无此 interactionId 的挂起/历史记录 | 调用 session.getState() 重新对齐状态并清理无效卡片 |

### 异常场景（Promise Reject）与正确恢复策略

以下情况 `session.respond()` **不会**返回 `ResponseReceipt`，而是直接 **reject** 并抛出 `AgentSdkError`：

1. **`invalid_config`**：`interactionId` 为空、`kind` 与当前挂起交互不匹配、审批 `decision` 非 `'allow' | 'deny'`、或提问答案键非法/重复。
2. **`protocol_mismatch`**：Runtime 对 `permission/respond` 返回 `ok: false`（拒绝回填）。此时 SDK **保留**挂起交互且不移除卡片，宿主应向用户提示报错并核对状态后允许重试。
3. **`runtime_crashed` / `model_timeout`**：底层管道意外断开或控制面 `permission/respond` RPC 超过 10 秒超时（控制面超时复用了 `model_timeout` 错误码，并非模型 HTTP 超时）。UI 应显示明确错误并调用 `session.getState()` 刷新状态，**切勿无条件删除尚未确认的卡片**，也**切勿在并发连击时直接吞掉错误**。

> 注意：对正在关闭（`dispose()`）或已关闭的会话调用 `respond()` 时，SDK 会先撤销挂起交互再回收通道，因此常规场景会 **resolve 为 `{ status: 'expired' | 'duplicate' | 'not_found' }`**，不会抛出 `session_closed`（仅在极窄的异常关闭竞态下才可能透出传输层 `session_closed`）。

## 5. 交互幂等、并发队列规则与 UI 防呆建议

- 在渲染层点击提交按钮后，立即将该卡片按钮设为禁用加载态，直到 `respond()` resolve 或 reject。
- 当渲染层监听到 `interaction.resolved` 时，务必按 `event.interactionId` 从视图中移除对应卡片，防止用户在后台取消或任务结束后点击历史残留卡片。
- **并发交互 FIFO 状态与事件顺序**：当单轮同时存在多条挂起交互（如先提问 `q1` 再审批 `p2`）时，`activeRun.pendingInteractions` 按到达顺序（FIFO）排列，`pendingInteraction` 指向队首 `pendingInteractions[0]`，`activeRun.status` 严格由队首类型决定：

| 触发动作 | 事件发出顺序 | activeRun.status 与 phase 变化 |
|---|---|---|
| 首个交互到达（如提问 q1） | run.state(waiting_input) → run.phase(waiting_interaction) → interaction.requested(q1) | status 变为 waiting_input，phase 变为 waiting_interaction |
| 队列非空时新交互到达（如审批 p2） | 仅发 interaction.requested(p2)（不重复发 run.state） | 队首仍为 q1，status 保持 waiting_input 不翻转 |
| 队首交互被解决且剩余队首类型改变（如先答 q1 余 p2） | interaction.resolved(q1) → run.state(waiting_approval) | status 切换为新队首 p2 对应的 waiting_approval，phase 保持 waiting_interaction |
| 队尾交互先被解决（如先答 p2 余 q1） | 仅发 interaction.resolved(p2) | 队首仍为 q1，status 保持 waiting_input，不发 run.state(running) |
| 最后一条交互被解决或撤销（队列清空且未进入 cancelling） | interaction.resolved → run.state(running) → run.phase(恢复为 compacting / executing_tools / waiting_model) | status 回到 running，phase 切回对应执行阶段 |

- **快照恢复**：窗口重载后从 `session.getState().activeRun?.pendingInteractions` 恢复全部挂起交互，再按 `sequence` 增量应用 `interaction.requested` 与 `interaction.resolved`。

---

上一章：[06. 内置工具参考与权限安全模型](06-tools-and-permissions.md) | 下一章：[08. 本机行业资料目录集成](08-domain-knowledge.md)
