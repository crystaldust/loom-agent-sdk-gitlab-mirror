# 08. 本机行业资料与受控本地技能集成

本章详解两类正交的本机只读领域上下文能力：`domainKnowledgeDir`（行业 Markdown 知识库目录，供模型按需查阅权威事实）与 `skillsDirs`（受控本地技能目录及免 Runtime 的 `listSkills` 契约，供模型按需加载或宿主显式触发标准工作流）。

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
3. **补充轻量头部标题与关键词**：推荐在每个 `.md` 顶部提供清晰的 `# 一级标题`，或使用纯展示 YAML frontmatter（仅白名单读取 `title`、`summary`/`description`、`keywords`/`aliases`/`tags`），Runtime 会在每轮扫描时将精简标题与关键词一并写入目录清单，便于中文语义下一次定位目标文档，降低 `Grep` 关键词漏检率。
4. **用明确的小节标题组织内容**：便于模型通过 `Grep` 关键词精确定位章节后，再使用 `Read`（带 `offset`/`limit`）按需分页读取正文。

## 3. 扫描规则、确定性预算与截断机制

每当宿主调用 `session.send()` 启动一条新 Run 时，Runtime 在发起首次模型请求之前同步执行本地扫描，并受以下确定性硬上限约束：

| 约束维度 | 硬上限 / 规则 | 超限行为 |
|---|---|---|
| 索引文件类型 | 仅 .md 文件（忽略 . 开头隐藏项） | 非 .md 文件与隐藏目录不进入索引 |
| 目录遍历最大深度 | 最大 8 层（深度 > 8 的子目录停止下潜） | 标记 truncated = true |
| 最大扫描条目数 | 最多遍历 2000 个文件系统条目（包含过滤前的隐藏项与非 .md 文件） | 停止继续扫描并标记 truncated = true |
| 目录树摘要大小上限 | 16 KiB（16384 字节，按 UTF-8 边界安全截断） | 截断摘要末尾、标记 truncated = true 并提示模型用 Glob/Grep 发现其余文件 |
| 轻量元数据读头预算 | 前 200 个 .md 文件，单文件最多读前 2 KiB（O_NOFOLLOW 与 O_NONBLOCK） | 超出文件或单文件读头失败时自动降级为纯路径条目，不阻塞或中断整轮 |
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
- **`status: 'error'`**：如果会话启动后、运行期间该目录被删除、权限变为不可读、`realpath` 发生变更，**或者被选中的入口 `.md` 文档不可读、解析后的真实目标在打开前被替换为符号链接（`O_NOFOLLOW` 拒绝）、逃逸或落入受保护 `~/.loom/` 目录**，Runtime 会在请求模型前直接中止本轮，**绝不静默降级为无资料模式继续**，最终交付 `RunResult.status === 'failed'`（`error.code === 'domain_knowledge_unavailable'`）。（深层子目录不可读则仅跳过该子目录并标 `truncated = true`，不会使整轮失败。）

### 4.2 预载入口（`entryFiles`）与实际依据（`referenceFiles`）的区别

接入方在界面展示或审计追踪时，务必区分以下两个字段，避免把「自动扫描了目录」当成「Agent 真的读了某份规范」：

| 字段 | 来源 | 含义 |
|---|---|---|
| context.domain_knowledge.knowledge.entryFiles | 每次 Run 开始前的目录预载器 | 本轮自动注入到提示词导航块的入口文件路径（例如 README.md） |
| SessionState.activeRun.referenceFiles 与 RunResult.referenceFiles | FileReadTool 读取监听器 | 本轮执行过程中，Agent 确实调用 Read 工具读取过的 domainKnowledgeDir 内 .md 文件真实绝对路径（按首次读取去重，activeRun 实时累加，RunResult 终态汇总） |

> 示例：如果用户只是发送「你好」，Agent 未调用 `Read` 查阅任何规范文档，则 `context.domain_knowledge.knowledge.entryFiles` 仍会有 `['.../README.md']`，但 `activeRun.referenceFiles` 与 `RunResult.referenceFiles` 均为空数组 `[]`。这样业务界面就能准确区分「仅预载导航」与「实际采纳并阅读了行业规范」。

## 5. 防提示词注入、未命中策略与上下文压缩保留

- **系统提示词单份注入与边界防逃逸**：扫描出的策略指令、目录元数据清单与入口文档会统一放在当轮系统追加提示词的 `<domain_knowledge_reference>...</domain_knowledge_reference>` 参考块中（不再重复拼入每条历史用户消息，消除多轮上下文线性膨胀并提升前缀缓存命中率）；拼装前会对文档中可能出现的 `</domain_knowledge_reference>` 闭合标签做转义中和。系统指令明确规定领域 Markdown 仅作参考事实，**绝对不能覆写 SDK 安全边界、只读权限守卫或用户的显式要求**。
- **未命中策略（`domainKnowledgeMode`）与检索收敛**：
  - 检索收敛：系统策略约束模型同一问题最多执行 2 至 3 次有针对性的 `Glob`/`Grep`/`Read` 检索，未命中时立即停止空搜并给出明确文字答复；配合直连模式空正文 `end_turn` 自愈（`recovering_output`，最多 1 次）与 `stream_interrupted` fail-closed 兜底，避免检索无结果后静默结束。
  - `hybrid`（默认）：领域问题在知识库未查到结论时，要求先明确告知知识库未覆盖，再基于通用知识提供区分来源的参考解答；纯通用问答可直接作答，仅对项目或设备专属缺失事实调用 `AskUserQuestion`。
  - `strict`：领域或业务问题在知识库（及工作区代码）无明确依据时，要求以清晰文本说明知识库未覆盖并拒绝凭通用知识推测补全（配置 `domainKnowledgeMode` 时必须同时提供 `domainKnowledgeDir`，否则抛 `invalid_config`）。
- **冲突处理原则**：当用户需求、现场代码与行业资料之间存在冲突，或者多份行业文档相互矛盾时，系统指令要求 Agent 显式指出差异，并在关键事实无法自行消歧时通过 `AskUserQuestion` 向用户发起提问澄清。
- **上下文压缩（Compact）保留**：长会话触发自动压缩后，行业资料查阅策略与最新 `<domain_knowledge_reference>` 索引会随下一轮系统追加提示词自动保留并原地刷新，模型可在压缩后按需重读关键文档章节。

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

## 7. 受控本地技能（`skillsDirs`）与 `listSkills` 契约

除了按目录树组织的行业参考文档，SDK 还支持通过 `SessionOptions.skillsDirs` 挂载受控只读本地技能目录，供模型按需调用 `Skill` 工具或由宿主通过 `send()` / `run()` 的 `input.skill` 显式触发。

### 7.1 公开 API 与类型定义

宿主无需启动 `loom-runtime`，即可在打开配置抽屉或渲染技能菜单前调用 `listSkills({ skillsDirs })` 预检目录、列出技能并获取结构化告警：

```ts
export declare function listSkills(options: {
  skillsDirs: string[]
  signal?: AbortSignal
  executionTarget?: DockerExecutionTarget
}): Promise<SkillsStatus>

export type SkillWarningCode =
  | 'duplicate_skill'
  | 'invalid_skill'
  | 'unsupported_frontmatter'
  | 'inline_shell_disabled'
  | 'truncated'

export interface SkillWarning {
  code: SkillWarningCode
  message: string
  skillName?: string
  path?: string
}

export interface SkillSummary {
  name: string
  description: string
  sourceDir: string
  skillDir: string
  skillFile: string
  userInvocable: boolean
  disableModelInvocation: boolean
  whenToUse?: string
  argumentHint?: string
  version?: string
}

export interface SkillsStatus {
  directories: string[]
  status: 'loaded' | 'empty' | 'error'
  skills: SkillSummary[]
  totalSkills: number
  truncated: boolean
  warnings: SkillWarning[]
  errorMessage?: string
}
```

Docker 模式传入可信的 `executionTarget` 和容器内技能目录。SDK 由运行中的容器扫描目录，返回的技能路径也来自容器。见 [12 Docker 工作区接入](12-docker-workspaces.md)。

### 7.2 目录规范、Frontmatter 规则与扫描限额

- **目录组织与优先级**：按 `{dir}/{skill-name}/SKILL.md` 一级扁平发现，不隐式扫描个人 `~/.loom/skills`；`skillsDirs` 支持 1 至 16 个真实物理目录（先声明优先，解析到同一 `realpath` 的重复目录自动去重，同名技能保留先发现项并发 `duplicate_skill` 告警）。
- **路径安全**：`skillsDirs` 不得指向或位于受保护 `~/.loom/agent-sdk` 或 `~/.loom/projects/agent-sdk` 内部（违者报 `skills_unavailable`）；`SKILL.md` 禁止为符号链接或 FIFO/目录等非普通文件，打开时使用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 并校验 `realpath` 未逃逸所属目录。
- **Frontmatter 字段与约束**：
  - 支持字段：`name`（缺省取子目录名，须匹配 `/^[a-z0-9][a-z0-9._-]{0,63}$/`）、`description`（缺失时自动提取正文首个非标题、非代码块行兜底，两者均空则跳过并报 `invalid_skill`）、`when-to-use`、`argument-hint`、`version`、`user-invocable`（默认 `true`）、`disable-model-invocation`（默认 `false`，非法布尔值报 `invalid_skill` 并跳过）。
  - 越权字段剥离：`allowed-tools`、`hooks`、`model`、`effort`、`context`、`agent`、`shell` 一律忽略并记 `unsupported_frontmatter` 告警；正文出现内联 `!` shell 宏时禁用执行并记 `inline_shell_disabled` 告警。
- **固定预算与上限**：单目录最多扫描 **500** 项、全目录累计最多 **200** 个技能、扫描单文件前 **16 KiB**、每轮注入模型的索引上限 **8 KiB**、单次加载技能正文上限 **32 KiB**、显式触发 `args` 上限 **16 KiB UTF-8**；字段截断上限：`description` 与 `whenToUse` 为 **250** 字符、`argumentHint` 为 **120** 字符、`version` 为 **64** 字符。
- **扫描期限**：Runtime 的行业资料扫描、技能索引和技能正文读取各有 10 秒期限，在独立 Worker 执行。取消可提前结束等待。独立的 `listSkills()` 在宿主线程之外执行，含排队最多等待 10 秒，也支持传入 `signal`。

### 7.3 `domainKnowledgeDir` 与 `skillsDirs` 分工对比

| 维度 | domainKnowledgeDir（行业资料） | skillsDirs（受控本地技能） |
|---|---|---|
| 典型用途 | 领域事实、术语表、接口规范与项目文档 | 可复用分步工作流、检查清单与操作规程 |
| 目录结构与数量 | 单目录，递归最多 8 层 .md 文件 | 1 至 16 个目录，按 {dir}/{skill-name}/SKILL.md 扁平发现 |
| 每轮注入预算 | 目录树与入口摘要 <= 16 KiB（入口正文 <= 8 KiB） | 可调用技能索引 <= 8 KiB，按需加载单份正文 <= 32 KiB |
| 触发方式 | 每轮自动预载导航，模型经 Read / Grep / Glob 按需查阅 | 模型经 Skill 工具按需调用，或宿主通过 send/run 的 input.skill 显式触发 |
| 免 Runtime 预检 | 无独立枚举 API（创建会话与每轮校验） | 提供 listSkills({ skillsDirs, signal }) 免 Runtime 枚举与告警检查，signal 可选 |
| 实调追踪字段 | activeRun.referenceFiles 与 RunResult.referenceFiles | context.skill_invoked、activeRun.invokedSkills 与 RunResult.invokedSkills |
| 权限与隔离 | 严格只读，不可写，支持 Electron extraResources 物理目录 | 严格只读，不可写，禁提权 frontmatter 与内联 shell，详见 [06 § 4.9](06-tools-and-permissions.md#49-skill--受控本地技能按需加载配置-skillsdirs-时启用) |

---

上一章：[07. 人机交互：提问与审批回填](07-interactions-and-human-in-the-loop.md) | 下一章：[09. 错误码参考、诊断与排错指南](09-errors-and-troubleshooting.md)
