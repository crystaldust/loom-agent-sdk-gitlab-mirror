# 08. 本机行业资料目录（`domainKnowledgeDir`）集成

`domainKnowledgeDir` 为 Agent 提供一个本机只读的行业 Markdown 知识库，使模型在规划、编码、分析与核验阶段能基于权威业务事实作答，而无需由宿主预先把整库文档硬塞进提示词。

## 1. 定位与设计边界

- **只读领域事实参考**：`domainKnowledgeDir` 可位于 `workspaceRoot` 之外。配置它**不会**改变会话的当前工作目录（`cwd`），也**不会**将该目录变成可执行的 Skill 或插件目录。
- **零额外索引基础设施**：不依赖向量数据库、文件监听器（File Watcher）或远端知识服务；每次任务启动前由 Runtime 原地扫描生成有界目录导航并预载入口文档，更新资料后无需重启会话，下一条 `send()` 即自动生效。
- **严格只读且防越界**：`Read` / `Glob` / `Grep` 自动放行目录内文档查阅，任何向该目录的 `Edit` / `Write` 均直接拒绝；所有符号链接逃逸均被拦截。若误将 `domainKnowledgeDir` 配为 `~/.loom` 或系统主目录等涵盖 SDK 内部目录的上级路径，前置扫描器与工具权限校验均会过滤并强制拒绝进入受保护的 `~/.loom/projects/agent-sdk` 与 `~/.loom/agent-sdk`（含默认及所有 `users/<accountKey>/` 子树、或指向其内的符号链接），既不预载入口内容，也不允许工具检索或读取。

## 2. 目录组织最佳实践

Runtime 不强制固定的子目录命名，但为获得最佳检索效果与稳定入口预载，建议按以下规范组织行业资料库：

```text
/opt/robotics/domain-docs/
├── README.md                  # 推荐：顶层导航文档，说明目录结构、核心术语与阅读顺序
├── protocols/
│   ├── frame-format.md
│   └── error-codes.md
├── devices/
│   └── controller-v2.md
└── acceptance-criteria.md
```

推荐实践：

1. **提供精炼的顶层 `README.md`**：Runtime 优先选取顶层 `README.md`（大小写不敏感匹配 `readme.md`）作为自动预载入口；若不存在，则按相对路径字典序选取第一份 `.md` 文件。保持 `README.md` 控制在 `8 KiB` 以内，充当清晰索引目录。
2. **仅使用 `.md` 文件承载有效规范**：扫描器仅索引扩展名为 `.md`（大小写不敏感）的常规文件，且自动忽略所有以 `.` 开头的隐藏文件或目录（如 `.git/`、`.DS_Store`）。
3. **用明确的小节标题组织内容**：便于模型通过 `Grep` 关键词精确定位章节后，再使用 `Read`（带 `offset`/`limit`）按需分页读取正文。

## 3. 扫描规则、确定性预算与截断机制

每当宿主调用 `session.send()` 启动一条新 Run 时，Runtime 在发起首次模型请求之前同步执行本地扫描，并受以下确定性硬上限约束：

| 约束维度 | 硬上限 / 规则 | 超限行为 |
|---|---|---|
| 索引文件类型 | 仅 .md 文件（忽略 . 开头隐藏项） | 非 .md 文件与隐藏目录不进入索引 |
| 目录遍历最大深度 | 最大 8 层（深度 > 8 的子目录停止下潜） | 标记 truncated = true |
| 最大扫描条目数 | 最多遍历 2000 个文件系统条目（包含过滤前的隐藏项与非 .md 文件） | 停止继续扫描并标记 truncated = true |
| 目录树摘要大小上限 | 16 KiB（16384 字节，按 UTF-8 边界安全截断） | 截断摘要末尾、标记 truncated = true 并提示模型用 Glob/Grep 发现其余文件 |
| 入口文档预载大小上限 | 8 KiB（8192 字节，按 UTF-8 边界安全截断） | 截断正文并提示模型用 Read 读取剩余章节；标记 truncated = true |
| 符号链接或不可读子目录 | POSIX 跳过外部符号链接；Windows 跳过符号链接；不可读子目录跳过不崩溃 | 防止越界泄漏；不可读子目录触发时同步标记 truncated = true |

> 安全加载实现细节：Runtime 打开入口文档时使用 `O_RDONLY | O_NOFOLLOW` 并校验 `realpathSync` 仍在缓存的 `realDomainKnowledgeDir` 之内，防止检查与读取之间出现符号链接替换（TOCTOU）。

## 4. 任务生命周期内的行为与状态流转

```mermaid
flowchart TD
  Create["createAgentSession() / resumeAgentSession() 传入 domainKnowledgeDir"] --> NonEmpty{"非空合法字符串?"}
  NonEmpty -->|"否 (空串 / 空白)"| InvalidCfg["抛出 invalid_config"]
  NonEmpty -->|"是"| ValidateCreate{"存在、为目录、可读且无 Windows 非法路径/链接?"}
  ValidateCreate -->|"否"| RejectCreate["抛出 domain_knowledge_unavailable"]
  ValidateCreate -->|"是"| CacheReal["SDK 与 Runtime 双层校验并缓存 realpath(domainKnowledgeDir)"]
  CacheReal --> Send["每次 session.send() / run() 首次请求模型前"]
  Send --> Rescan["原地重扫目录、校验 realpath 未漂移及入口 .md 可读防越界"]
  Rescan --> ScanRes{"扫描结果 status"}
  ScanRes -->|"error (目录/入口 .md 失效或越界)"| EmitErr["发出 context.domain_knowledge(error)，不请求模型并以 domain_knowledge_unavailable 失败结束本轮"]
  ScanRes -->|"empty (0 个 .md 文件)"| EmitEmpty["发出 context.domain_knowledge(empty)，注入空目录防编造提示并开启模型循环"]
  ScanRes -->|"loaded"| EmitLoaded["发出 context.domain_knowledge(loaded)，注入目录摘要与入口文档 (8KiB/16KiB 预算) 并开启模型循环"]
  EmitLoaded --> ReadTrack["模型调用 Read 实际读取目录内 .md 时记录至 RunResult.referenceFiles"]
```

### 4.1 关键事件与类型

```ts
export interface DomainKnowledgeStatus {
  directory: string
  status: 'loaded' | 'empty' | 'error'
  entryFiles: string[]
  totalMarkdownFiles: number
  truncated: boolean
  errorMessage?: string
}
```

- **`status: 'loaded'`**：至少索引到一个 `.md` 文件，`entryFiles` 包含自动预载的入口文件绝对路径。
- **`status: 'empty'`**：目录存在且可读，但未发现任何 `.md` 文件。这**不会**导致 Run 失败，Runtime 会向模型注入空目录提示，约束模型不得凭空捏造领域规范。
- **`status: 'error'`**：如果会话启动后、运行期间该目录被删除、权限变为不可读、`realpath` 发生变更，**或者被选中的入口 `.md` 文档不可读、变为符号链接、逃逸/落入受保护 `~/.loom/` 目录**，Runtime 会在请求模型前直接中止本轮，**绝不静默降级为无资料模式继续**，最终交付 `RunResult.status === 'failed'`（`error.code === 'domain_knowledge_unavailable'`）。（深层子目录不可读则仅跳过该子目录并标 `truncated = true`，不会使整轮失败。）

### 4.2 预载入口（`entryFiles`）与实际依据（`referenceFiles`）的区别

接入方在界面展示或审计追踪时，务必区分以下两个字段，避免把「自动扫描了目录」当成「Agent 真的读了某份规范」：

| 字段 | 来源 | 含义 |
|---|---|---|
| context.domain_knowledge.knowledge.entryFiles | 每次 Run 开始前的目录预载器 | 本轮自动注入到提示词导航块的入口文件路径（例如 README.md） |
| RunResult.referenceFiles | FileReadTool 读取监听器 | 本轮任务执行过程中，Agent 确实调用 Read 工具读取过的 domainKnowledgeDir 内 .md 文件真实绝对路径（按首次读取去重） |

> 示例：如果用户只是发送「你好」，Agent 未调用 `Read` 查阅任何规范文档，则 `context.domain_knowledge.entryFiles` 仍会有 `['.../README.md']`，但 `RunResult.referenceFiles` 为空数组 `[]`。这样业务界面就能准确区分「仅预载导航」与「实际采纳并阅读了行业规范」。

## 5. 防提示词注入与上下文压缩保留

- **上下文边界隔离**：扫描出的目录树与入口文档内容会放在专用的 `<domain_knowledge_reference>...</domain_knowledge_reference>` 参考块中；系统指令明确规定领域 Markdown 仅作参考事实，**绝对不能覆写 SDK 安全边界、只读权限守卫或用户的显式要求**。
- **冲突处理原则**：当用户需求、现场代码与行业资料之间存在冲突，或者多份行业文档相互矛盾时，系统指令要求 Agent 显式指出差异，并在关键事实无法自行消歧时通过 `AskUserQuestion` 向用户发起提问澄清。
- **上下文压缩（Compact）保留**：长会话触发自动压缩后，行业资料查阅策略仍保留在系统追加提示词中，且后续每次新的 `send()` 都会重新生成最新目录索引，模型可在压缩后按需重读关键文档章节。

## 6. 观测行业资料加载与引用依据示例

```ts
import type { AgentEvent } from '@loom/agent-sdk'

export function handleDomainKnowledgeEvent(event: AgentEvent): void {
  if (event.type === 'context.domain_knowledge') {
    const { status, directory, entryFiles, totalMarkdownFiles, truncated, errorMessage } = event.knowledge
    console.log('[DomainKnowledge]', { status, directory, entryFiles, totalMarkdownFiles, truncated, errorMessage })
  }
  if (event.type === 'run.completed' && event.result.referenceFiles.length > 0) {
    console.log('[DomainKnowledge Referenced By Read]', event.result.referenceFiles)
  }
}
```

> 与本地技能（`skillsDirs`）的分工：`domainKnowledgeDir` 承载单目录（递归最多 8 层）的领域事实、术语与业务规范，每轮自动预载入口摘要，实读计入 `RunResult.referenceFiles`；可复用分步工作流、检查清单与操作规程建议放入 `skillsDirs`（1–16 个显式只读目录，按 `<dir>/<skill-name>/SKILL.md` 扁平发现，每轮仅注入 <= 8 KiB 索引，按需加载 <= 32 KiB 正文并可通过 `listSkills({ skillsDirs })` 免 Runtime 枚举，实调计入 `RunResult.invokedSkills`）。二者完全正交且同为严格只读。本地技能完整契约见 [02. 初始化与配置 § 2](02-initialization-and-configuration.md#2-sessionoptions-配置参考)、[04. 输入与结果](04-inputs-outputs-and-results.md)、[05. 事件流 § 5.5](05-events-and-message-formats.md#55-上下文用量与诊断事件) 与 [06. 工具与权限 § 4.9](06-tools-and-permissions.md#49-skill--受控本地技能按需加载配置-skillsdirs-时启用)。

---

上一章：[07. 人机交互：提问与审批回填](07-interactions-and-human-in-the-loop.md) | 下一章：[09. 错误码参考、诊断与排错指南](09-errors-and-troubleshooting.md)
