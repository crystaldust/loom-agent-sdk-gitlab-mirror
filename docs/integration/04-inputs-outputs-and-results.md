# 04. 输入规范、结构化输出与成果交接

本章说明向 Agent 提交任务的输入规范、自然语言与结构化成果的双通道输出模型、`RunResult` 契约，以及 `submit_result` 的本机校验与失败锁定机制。

## 1. 任务输入规范

`send()` 和 `run()` 接收文本指令、可选的显式技能触发 `skill` 和文档文件引用 `documentFileIds`。

```ts
export interface SkillInvocationInput {
  name: string
  args?: string
}

export interface RunInput {
  text: string
  skill?: string | SkillInvocationInput
  documentFileIds?: readonly string[]
  documentFileExpirations?: Readonly<Record<string, number>>
  clearHistoricalDocuments?: boolean
}

export interface RunOptions {
  signal?: AbortSignal
}

// AgentSession['send']: (input: RunInput) => Promise<{ runId: string }>
// AgentSession['run']:  (input: RunInput, options?: RunOptions) => Promise<RunResult>
```

| 规则项 | 行为说明 |
|---|---|
| 文本非空校验 | input 必须为对象且 input.text 经 trim() 后长度 > 0，否则 reject AgentSdkError('invalid_config') |
| 显式技能触发（可选） | input.skill 支持技能名字符串或 { name, args? }（name 匹配 ^[a-z0-9][a-z0-9._-]{0,63}$，args 上限 16 KiB UTF-8）；须先配置 skillsDirs（否则 invalid_config），命中后当轮注入 SKILL.md 正文，历史仅留用户原文，目标缺失或异常以 skills_unavailable 失败 |
| 取消信号（仅 run 可选） | options.signal 须为合法 AbortSignal（否则 invalid_config）；预取消直接返回 status 为 cancelled 的空结果且不发事件；在途触发时按当前 runId 联动 session.cancel() 并在结束后自动解绑监听 |
| 多轮上下文 | 同一 AgentSession 内连续调用 send() 或 run() 时，Runtime 自动保留本会话内存消息历史，实现多轮连续对话与工具协作 |
| 文档文件引用（可选） | documentFileIds 接受 1 至 20 个不同的 Files API 文件 ID，由宿主提前上传到会话使用的模型服务。documentFileExpirations 可提供本轮文件 ID 对应的 Unix 毫秒到期时间。格式无效时返回 invalid_config |
| 清除历史附件引用（可选） | clearHistoricalDocuments 为 true 时将本会话先前的文件引用替换为文本占位，保留对话正文和本轮附件。变更随本轮成功完成而写入会话上下文 |
| 本机文件输入 | 需要 Agent 读取本地文件时，在 text 中给出 workspaceRoot 或已配置目录内的文件路径 |
| 跨进程历史恢复 | 默认 create_or_resume 自动将每轮对话与模型检查点写入 ~/.loom/projects/agent-sdk/；重开传入同一 sessionId（或使用 resume_only）即可接续模型上下文与历史正文，无需宿主拼接摘要；临时会话可传 disabled 关闭主存档 |

> 注意：
> - 请勿在 `send({ text })` / `run({ text })` 中拼接大段行业文档全文。领域文档应放入 `domainKnowledgeDir`，由 Runtime 在每次请求前按预算自动索引、预载入口并通过 `Read` / `Grep` / `Glob` 按需查阅。
> - 显式传入 `input.skill` 时允许触发 `disable-model-invocation: true` 的技能；本地技能的完整目录规范、`listSkills` 枚举与限额见 [08. 行业资料与本地技能 § 7](08-domain-knowledge.md#7-受控本地技能skillsdirs与-listskills-契约)。

### 1.1 PDF 和 Word 附件

连接支持 DeepSeek Files API 的 `deepseek-flash` 端点时，由宿主将 PDF、DOC 或 DOCX 上传到 Files API，并把返回的文件 ID 交给本轮请求。上传时用 `text_recognition` 提取正文，或用 `rich_layout_recognition` 同时解析正文和插图。Runtime 会将 ID 序列化为 Anthropic Messages 的文档块，携带 Files API 请求头。SDK 接收文件引用，上传和文件保留由宿主管理。参见 [DeepSeek 文件解析](https://api-docs.deepseek.com/guides/document_parsing/)。

```ts
await session.send({
  text: '核对两份文档中的验收条款。',
  documentFileIds: ['file-api-pdf_example', 'file-api-word_example'],
})
```

已有引用随模型上下文参与后续请求。Runtime 将已知过期、配置不匹配和超额的引用标注为文本，占用相应文本的上下文预算。每次请求至多发送 20 条最新的有效引用。续聊时，旧引用随相同的模型端点、名称和 API Key 继续使用。自动压缩后的生成请求继续携带当前及历史中符合这些条件的引用。Docker 宿主代理模式下，宿主上传文件，容器只接收文件 ID。

服务端主动删除等未知失效及解析后正文总量由模型服务校验。历史文件引用导致请求失败时，可在原会话使用 `clearHistoricalDocuments: true` 发送下一轮，也可以随该轮传入重新上传的文件 ID。本轮成功后，会话上下文中的旧文件引用以文本占位继续保存。DeepSeek 按上传时设置的保留期限管理云端文件。旧版 Runtime 或容器 Bridge 缺少附件能力时，附件操作在轮次接纳前返回 `protocol_mismatch`。

## 2. 成果输出双通道与 `RunResult` 契约

每条已接纳轮次结束时通过 `run.completed` 交付 `RunResult`，并写入 `session.getState().lastResult`。直接等待 `run()` 可取得同一结果。

```ts
export interface ArtifactFileRef {
  path: string
  name: string
  mimeType?: string
  containerPath?: string
}

export interface InvokedSkillRef {
  name: string
  skillDir: string
  skillFile: string
  trigger: 'model' | 'explicit'
}

export interface RunResult {
  runId: string
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
  text: string
  data?: unknown
  files: ArtifactFileRef[]
  referenceFiles: string[]
  invokedSkills: InvokedSkillRef[]
  usage?: SessionUsageSnapshot
  persistenceError?: {
    code: 'session_persistence_failed'
    message: string
  }
  error?: {
    code: AgentErrorCode
    message: string
  }
}
```

| 字段 | 类型 | 语义与生成规则 |
|---|---|---|
| runId | string | 对应 send() 返回或 run() 产生的唯一 Run 标识（UUID） |
| status | 联合字面量 | 本轮唯一终态：completed（正常完成）、failed（业务/模型/协议/提交校验失败）、cancelled（cancel 或 AbortSignal 成功中止）、interrupted（dispose 或 Runtime 崩溃中断） |
| text | string | 助手最终文本回复；优先取最后一条未被撤回的 message.completed 完整文本，若未完成则回退到剩余 message.delta 累积拼接文本（系统报错不再混入正文） |
| data | unknown | 可选的结构化业务 JSON；仅当本轮通过了 submit_result 校验且传入 data 时存在 |
| files | ArtifactFileRef[] | 本轮通过 submit_result 核验的产物，仅 completed 时保留。path 可由宿主打开，Docker 模式另提供容器侧 containerPath |
| referenceFiles | string[] | 本轮实际读取的 domainKnowledgeDir 内 Markdown 真实路径，按首次读取顺序去重。Docker 模式使用容器路径 |
| invokedSkills | InvokedSkillRef[] | 本轮实际激活的本地技能记录数组（含 name、skillDir、skillFile 与 trigger 为 model 或 explicit，按 (name, trigger) 首次调用顺序去重）；未配置或未调用时为空数组 [] |
| usage | SessionUsageSnapshot | 可选的本轮及会话累计用量与上下文水位快照（含 cache token、自动压缩阈值与预警等级） |
| persistenceError | 对象 | 可选的持久化写盘失败详情；若本轮推理已得出回复但日志写入或 fsync 失败，仍保留本轮状态并通过此字段同步提示会话已进入持久化只读锁定 |
| error | 对象 | 仅在非正常完成（如 failed、interrupted）且存在错误时提供，含 AgentErrorCode 与已脱敏的错误消息 |

### 消费铁律

1. **绝不从自然语言文本或 `tool.completed` 预览反解 JSON/路径**：`Write` / `Edit` 工具写过的文件不会自动列入 `RunResult.files`。只有明确通过 `submit_result` 提交并通过校验的文件才会出现在 `files` 中。
2. **仅在 `status === 'completed'` 时消费 `data` 与 `files`**：即使在半途曾有一次 `submit_result` 成功调用，如果后续工具循环失败、被取消或崩溃，SDK 仍可能保留先前的 `candidateData`，但会将 `files` 清空并把 `status` 标为非 `completed`。宿主业务层必须在判断 `result.status === 'completed'` 后再使用 `result.data` 和 `result.files`。
3. **宿主业务二次校验**：`status === 'completed'` 只证明 Runtime 已完成执行且 `data` 可序列化为 JSON、`files` 真实存在且未逃逸允许目录；`data` 是否符合对接方具体业务 Schema（如字段枚举、数值区间、业务逻辑图），仍由宿主应用层执行最终校验。

## 3. 结构化成果工具 `submit_result` 校验与自愈机制

对于纯文本问答或直接修改代码的任务，模型不需要调用 `submit_result`（此时 `data` 为 `undefined`，`files` 为 `[]`）。当产品需要确定性 JSON 或指定产物文件清单时，应在 `SessionOptions.instructions` 或用户提示词中明确引导模型调用 `submit_result` 并给出期望的 JSON 结构。

### 3.1 入参定义与 Runtime 校验流水线

模型调用 `submit_result` 时的工具入参结构：

```json
{
  "data": {
    "summary": "已生成巡检报告",
    "passed": true,
    "items": ["item-1", "item-2"]
  },
  "files": [
    {
      "path": "output/report.json",
      "name": "report.json",
      "mimeType": "application/json"
    }
  ]
}
```

Runtime 在工具执行时执行以下严格校验（`runId` 由宿主侧直接绑定，模型无法传入或伪造）：

1. **JSON 可序列化校验**：若提供 `data`，执行 `JSON.stringify(input.data)` 并确认结果不为 `undefined`（拦截循环引用、非法返回值等）。
2. **文件存在性、类型与本地路径校验**：对 `files` 中每一项的 `path`：
   - 若为相对路径，基于当前 `workspaceRoot` 解析为绝对路径；
   - 在 Windows 下执行本地路径校验（拒绝 UNC、设备命名空间、`...` 或尾部带点/空格、冒号流、DOS 保留名与 symlink/junction）；
   - 执行 `lstatSync` 与 `statSync`，确认目标存在且必须是**常规文件**（拒绝目录、设备文件或不存在的文件）。
3. **允许根目录双层防逃逸与受保护路径校验**：
   - 计算该路径的字面绝对路径和 `realpathSync` 真实路径；
   - 两者必须同时完全落在 `workspaceRoot`（字面 + realpath）之内，或者同时完全落在已配置的 `outputDir`（字面 + realpath）之内；
   - 同时检查字面与真实路径均不得落入受保护的 `~/.loom/agent-sdk` 或 `~/.loom/projects/agent-sdk`（即使 `workspaceRoot` 设为系统主目录也禁止提交 SDK 日志或状态文件）；
   - 任何指向允许目录之外的符号链接或 `..` 路径越界都会被直接拒绝。
4. **文件名归一化**：若省略 `name` 或为空白，默认取 `path.basename(absPath)`。

本机会话可设置 `SessionOptions.validateSubmittedResult`。通过基础校验后，Runtime 等待回调判定，再把工具结果返回给 Agent。回调接收 `runId`、`data`、`filesCount` 和 `signal`，返回 `{ ok: true }` 或 `{ ok: false, error }`。回调错误、超时或无效判定拒绝本次提交。Docker 会话不支持这一选项。

回调拒绝时，Agent 可在同一轮修正并重新提交，也可解释取舍并请用户选择。用户取消本次变更时，Agent 可直接结束回复。业务校验拒绝不会新增终态失败锁定，本轮也没有结构化成果可供宿主保存。基础 JSON 和文件校验仍遵循下文的失败锁定规则。

### 3.2 同轮自愈与失败锁定状态机

基础 JSON 和文件校验的结果决定本轮是否因未解决的提交错误而失败：

```mermaid
stateDiagram-v2
  [*] --> NoSubmission : 本轮未调用 submit_result
  NoSubmission --> Completed : 正常结束 → status='completed' (data=undefined, files=[])
  NoSubmission --> ValidCandidate : 调用 submit_result 校验通过 → 记录候选 data / files
  NoSubmission --> FailedLocked : 调用 submit_result 校验失败 → is_error=true 并标记未解决提交错误
  FailedLocked --> FailedLocked : 再次调用仍校验失败 → 更新未解决提交错误
  FailedLocked --> ValidCandidate : 同轮修正载荷 / 路径后再次调用通过 → 清除错误并记录候选成果
  ValidCandidate --> ValidCandidate : 再次成功调用 → 以最后一次通过结果覆盖候选 data / files
  ValidCandidate --> FailedLocked : 后续调用校验失败 → 标记未解决提交错误
  ValidCandidate --> Completed : 正常收敛 → status='completed'，交付最新候选 data / files
  FailedLocked --> ForcedFailed : 正常收敛时仍有未解决错误 → 强制 status='failed' (invalid_result_submission, files=[])
  Completed --> [*]
  ForcedFailed --> [*]
  note right of ForcedFailed
    若发生 cancel()、dispose() 或致命错误，
    对应终态优先级高于 invalid_result_submission
  end note
```

注意普通工具与 `submit_result` 在终态判定上的区别：

- **普通工具（如 `Bash`、`Read`、`Edit`）**：执行期间即便发生 `isError: true`，只要 Agent 随后自我修正并完成后续步骤，最终 `RunResult.status` 仍可以是 `'completed'`（原报错保留在 `tool.completed` 事件历史中）。
- **后一次成功提交覆盖前值**：若同一轮内先成功提交了 `{ data, files }`，随后模型再次调用空参 `submit_result({})`，工具校验同样通过且会将先前记录的 `candidateData` 清空为 `undefined`、`candidateFiles` 置为 `[]`（并清除先前的失败锁定标记）。
- **`submit_result` 失败锁定与终态优先级**：基础 JSON 或文件校验失败后，若本轮没有通过后续提交清除错误，正常收敛时将本轮置为 `status: 'failed'`（`error.code: 'invalid_result_submission'`，保留 `text` 以便排障）。用户 `cancel()`、宿主 `dispose()` 中断或真实致命错误（`runtime_crashed` / 模型错误）的终态优先级更高。

## 4. `referenceFiles` 与 `entryFiles` 的语义区分

| 字段 | 所在位置 | 含义 | 用途区分 |
|---|---|---|---|
| entryFiles | context.domain_knowledge.knowledge.entryFiles | 每轮请求前由 Runtime 自动预载的入口文档路径（如 README.md） | 反映「预加载了哪个导航文档」，即使用户只是闲聊也会出现 |
| referenceFiles | SessionState.activeRun.referenceFiles（实时累加）与 RunResult.referenceFiles（终态汇总） | 本轮任务期间 Agent 主动调用 Read 工具实际读取过的 domainKnowledgeDir 内 .md 文件真实绝对路径 | 作为「Agent 确实查阅并采纳了哪些领域规范」的事实依据，避免出现未查阅却声称依据充分的假阳性 |

> 注意：`Glob` 检索文件名或 `Grep` 搜索关键字不会写入 `referenceFiles`；只有通过 `Read` 实际打开 `domainKnowledgeDir` 内的 `.md` 文档才会记录进 `referenceFiles`。

## 5. 业务层消费与二次校验示例

```ts
import type { RunResult } from '@loom/agent-sdk'

interface InspectionReport {
  summary: string
  passed: boolean
  items: string[]
}

function isInspectionReport(value: unknown): value is InspectionReport {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  return (
    typeof obj.summary === 'string' &&
    typeof obj.passed === 'boolean' &&
    Array.isArray(obj.items) &&
    obj.items.every((item) => typeof item === 'string')
  )
}

export function consumeRunResult(result: RunResult): {
  ok: boolean
  report?: InspectionReport
  reason?: string
} {
  if (result.status !== 'completed') {
    return {
      ok: false,
      reason: result.error ? `[${result.error.code}] ${result.error.message}` : result.status,
    }
  }
  if (!isInspectionReport(result.data)) {
    return { ok: false, reason: 'submit_result.data does not match business InspectionReport schema' }
  }
  return { ok: true, report: result.data }
}
```

---

上一章：[03. 会话生命周期、状态机与进程回收](03-lifecycle-and-state-machine.md) | 下一章：[05. 事件流、消息格式与流式协议](05-events-and-message-formats.md)
