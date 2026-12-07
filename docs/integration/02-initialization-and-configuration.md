# 02. 初始化、配置项与环境隔离

本章说明 `createAgentSession(options)` 的启动时序、`SessionOptions` 与 `ModelConfig` 全字段契约、Anthropic Messages / DeepSeek 请求净化策略，以及子进程环境变量隔离机制。

> 会话历史查询（`listSessions` / `getSessionMessages` / `hasPersistedSession` / `deletePersistedSession`）、游标分页与 `userId` 多账户隔离详见独立专题 [11. 会话历史、恢复与多账户隔离](11-session-history-and-isolation.md)。

## 1. 初始化 API 与启动时序

```ts
export declare function createAgentSession(options: SessionOptions): Promise<AgentSession>
```

`createAgentSession` 在宿主模式下按以下步骤启动。Docker 模式的目标核验和 Bridge 启动见 [12 Docker 工作区接入](12-docker-workspaces.md)。

```mermaid
sequenceDiagram
  autonumber
  participant Host as 宿主主进程
  participant SDK as @loom/agent-sdk
  participant FS as 本机文件系统
  participant RT as loom-runtime 子进程

  Host->>SDK: createAgentSession(options)
  SDK->>FS: 校验 onEvent、ModelConfig、账户/会话/持久化配置与 workspaceRoot / domainKnowledgeDir / skillsDirs / outputDir
  SDK->>FS: 定位并校验包内 loom-runtime 可执行权限 (同级 rg 在 Grep / Glob 执行期检查)
  SDK->>FS: 校验 ~/.loom 目录链、持久化打开计划、进程内租约并准备 outputDir
  SDK->>SDK: 构造隔离环境变量 (剥离敏感键且不含 apiKey)
  SDK->>RT: spawn 独占子进程 (POSIX detached + stdio[0..3] / Windows stdio[0..2])
  SDK->>RT: RPC initialize (protocolVersion='v1', capabilities=['thread-api'], timeout=30s)
  RT-->>SDK: 返回 protocolVersion='v1' 及 capabilities ('thread-api', 'session-journal-v1', 'sdk-skills-v1', 'sdk-observability-v1', 'sdk-thinking-v1')
  SDK->>RT: RPC thread/start (内存管道传入 apiKey、dirs、skillsDirs、持久化、permissionMode 与 8 基础工具与按会话启用的可选工具白名单, timeout=10s)
  RT-->>SDK: 返回匹配 threadId、logId、生效 permissionMode 与恢复摘要 (restored / restoredMessageCount)
  SDK-->>Host: resolve(AgentSession) (lifecycle='ready')
  Note over SDK,Host: 下一事件循环 tick (setTimeout 0) 投递 session.state('ready')；若发生权限降级紧随发出 diagnostic(warn)
  Note over SDK,RT: 任一步骤失败均回收已启动 Runtime、确认进程退出后再释放租约并 reject AgentSdkError
```

关键启动契约：

- **消除启动竞态**：`session.state`（`state: 'ready'`）在 `createAgentSession` resolve 之后的下一 tick（`setTimeout(..., 0)`）投递，确保在 `const session = await createAgentSession(...)` 后 `onEvent` 访问 `session` 不会读到 `undefined`。
- **启动失败**：SDK 尝试回收已启动的 Runtime 并返回 `AgentSdkError`，只在确认回收后释放租约。续聊首页读取失败采用同一清理路径。
- **配置不可变**：模型、工作区、输出目录、行业资料目录、技能目录（`skillsDirs`）、网页工具（`webTools`）、`userId`、`permissionMode` 与 `instructions` 在会话创建时固定，运行期间不能热更新；需要变更时应先 `await session.dispose()` 再重建。

`resumeAgentSession(options)` 在同一启动路径上增加持锁读取历史首页，适合历史侧栏的继续对话操作。单会话宿主可通过 `createSessionManager()` 创建、换会话和回收。见 [生命周期 § 3.6](03-lifecycle-and-state-machine.md#36-单会话托管器)。

## 2. SessionOptions 配置参考

```ts
export type SessionPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'
export type SessionPermissionMode = 'default' | 'bypassPermissions'
export type DomainKnowledgeMode = 'hybrid' | 'strict'

export interface SessionPersistenceState {
  mode: SessionPersistenceMode
  restored: boolean
  restoredMessageCount: number
  locked: boolean
  error?: { code: 'session_persistence_failed'; message: string }
}

export interface SessionOptions {
  workspaceRoot: string
  outputDir?: string
  model: ModelConfig
  instructions?: string
  domainKnowledgeDir?: string
  domainKnowledgeMode?: DomainKnowledgeMode
  skillsDirs?: string[]
  webTools?: WebToolsOptions
  sessionId?: string
  userId?: string
  persistence?: SessionPersistenceMode
  permissionMode?: SessionPermissionMode
  executionTarget?: ExecutionTarget
  runtimeTimeouts?: SessionRuntimeTimeouts
  signal?: AbortSignal
  onStartupProgress?: (progress: SessionStartupProgress) => void
  onEvent: (event: AgentEvent) => void
}
```

| 字段 | 类型 | 必填 | 校验规则与行为说明 |
|---|---|---|---|
| workspaceRoot | string | 是 | 宿主模式使用已存在的可读目录，Windows 下限制 UNC、设备路径及符号链接或联接点。Docker 模式使用容器内绝对路径，须在已核验的读写绑定挂载内 |
| model | ModelConfig | 是 | 严格对象校验（拒绝未知多余字段），详见第 3 节 |
| onEvent | 函数 | 是 | 同步事件回调；SDK 先更新内部状态再投递；内部同步异常被隔离不会中断 Agent，但异步回调异常需宿主自行捕获 |
| executionTarget | ExecutionTarget | 否 | 省略或 kind 为 host 时在宿主启动。kind 为 docker 时使用指定容器，路径和挂载见第 12 章 |
| runtimeTimeouts | SessionRuntimeTimeouts | 否 | initializeMs 默认 30000，threadStartMs 默认 10000，resumeMs 默认 30000。打开既有存档使用 resumeMs。可从 60000 至 90000 毫秒试测慢机握手 |
| signal | AbortSignal | 否 | 在新建或恢复期间取消启动并回收已启动的 Runtime。会话就绪后使用 run 的 signal 或会话取消接口 |
| onStartupProgress | 函数 | 否 | 启动阶段回调，含 phase、status 和 elapsedMs。阶段超过 5000 毫秒时发送 slow |
| sessionId | string | 否 | 须匹配 1 至 64 位小写字母、数字、下划线或连字符，且不能为 con/prn/aux/nul/com1-9/lpt1-9 等保留名（全平台拦截）；create_or_resume 与 disabled 省略时自动生成 UUID；resume_only 时必填 |
| userId | string | 否 | 可选账户隔离标识；须为合法非空非纯空白 Unicode（拒绝孤立代理项、控制/零宽字符、超过 1024 字节），按精确 UTF-8 字节计算 SHA-256 隔离会话存档/锁/产物，同时共享 runtime 目录；详见专题 11 |
| persistence | SessionPersistenceMode | 否 | 可选 create_or_resume（默认）、resume_only 或 disabled |
| permissionMode | SessionPermissionMode | 否 | 可选 default（默认，常规目录外读写与 Bash 逐次审批）或 bypassPermissions（常规文件读写与 Bash 免审）。范围外的敏感路径审批、路径与 SDK 状态保护及 POSIX root 降级见第 06 章 |
| outputDir | string | 否 | 非空路径；不存在时自动递归创建；全平台禁止目录自身为符号链接；纳入文件工具自动放行目录与 submit_result 允许根目录 |
| domainKnowledgeDir | string | 否 | 须为现有可读目录。空字符串、纯空白或非字符串报 invalid_config，目录不可用时报 domain_knowledge_unavailable。文件工具在合法目录内读写免审批 |
| domainKnowledgeMode | DomainKnowledgeMode | 否 | 可选 hybrid（默认，知识库未命中时声明缺失后再用通用知识补充）或 strict（领域问题未命中时明确说明缺失并拒绝凭通用知识推测）；未配置 domainKnowledgeDir 时传入抛出 invalid_config，详见第 08 章 |
| skillsDirs | string[] | 否 | 1 至 16 个显式技能目录，按声明顺序优先并按 realpath 去重。格式错报 invalid_config，目录异常或指向受保护 ~/.loom 时报 skills_unavailable。文件工具在合法目录内读写免审批，技能调用见第 08 章 |
| webTools | WebToolsOptions | 否 | 由宿主提供的网页搜索和抓取回调，未配置时关闭。接口见 [06 宿主网页搜索与抓取](06-tools-and-permissions.md#宿主网页搜索与抓取) |
| instructions | string | 否 | 传入时须为 string；追加注入业务角色与输出规范提示词；不携带默认品牌词，也不提升工具权限 |

### 2.1 持久化模式与恢复摘要

宿主模式从操作系统当前账户主目录解析存储路径，忽略外部 `LOOM_CONFIG_DIR`。Docker 模式使用容器的状态目录及工作区绑定，见 [12 历史、续聊与删除](12-docker-workspaces.md#4-历史续聊与删除)。

| 模式 | 存档不存在时行为 | 存档已存在时行为 | 典型使用场景 |
|---|---|---|---|
| create_or_resume（默认） | 校验 ~/.loom 并建档写入历史列表 | 校验日志头并恢复最新已提交检查点，restored 为 true | 常规新建对话或按固定 sessionId 无感续跑 |
| resume_only | 不启动 Runtime，直接抛出 session_not_found | 同上 | 用户在历史列表显式点击「继续对话」时严格续跑 |
| disabled | 仅校验 ~/.loom/agent-sdk/runtime 与 tmp（或对应账户 tmp）并使用临时产物目录（dispose 时清理） | 不读取也不写入既有历史存档 | 无痕临时会话、冒烟验证或只测试单次任务 |

> 注意事项：
> 1. **无需先查再建**：使用 `create_or_resume` 时可直接传入 `sessionId` 打开或续跑，不要先调 `hasPersistedSession()` 再分支，以免引入多余 TOCTOU 竞争；仅在禁止新建新档时才用 `resume_only`。
> 2. **`restoredMessageCount` 语义**：表示恢复到模型底层原生上下文数组（`Message[]`）的条目数（包含工具调用、工具返回与压缩摘要），**不一定等于** `getSessionMessages()` 返回的展示消息条数。只要打开的是既有日志，`restored` 即为 `true`（若尚无已完成轮次则 `restoredMessageCount === 0`）。
> 3. **`disabled` 的异常残片提示**：虽然 `disabled` 不写主存档，仍会校验 `~/.loom/agent-sdk/{runtime,tmp}`（及对应 `users/<accountKey>/tmp`）目录链路，异常时抛 `invalid_config`；若宿主被系统 `SIGKILL` 强杀，临时目录 `tmp/` 下可能遗留残片。
> 4. 完整历史列表分页（`listSessions`）、消息翻页（`getSessionMessages`）、`deletePersistedSession` 与 `userId` 账户隔离细节见 [11. 会话历史、恢复与多账户隔离](11-session-history-and-isolation.md)。

## 3. ModelConfig 与模型请求净化

```ts
export interface ModelConfig {
  protocol: 'anthropic-messages'
  baseUrl: string
  model: string
  apiKey: string
  maxContextTokens: number
  maxOutputTokens: number
  thinking?: boolean
  requestTimeoutMs?: number
  timeouts?: ModelTimeouts
}
```

### 3.1 字段详解（严格对象校验，拒绝未知多余字段）

| 字段 | 类型 | 必填 | 校验规则与默认值 |
|---|---|---|---|
| protocol | 字面量字符串 | 是 | 固定为 anthropic-messages；不接受其他值 |
| baseUrl | string | 是 | 仅允许 http 或 https 根地址（如 https://api.deepseek.com/anthropic）；自动裁剪首尾空格与末尾斜杠；禁止包含凭证、query、fragment(#) 或末尾 /v1/messages |
| model | string | 是 | 裁剪后非空字符串；主对话、上下文压缩及所有内部辅助模型槽位统一锁定为该值 |
| apiKey | string | 是 | 裁剪后非空字符串；仅通过 stdin 管道注入 Runtime 内存，出站请求同时设置 x-api-key 与 Authorization: Bearer |
| maxContextTokens | number | 是 | 正整数（int > 0）；显式覆写上下文窗口预算与压缩阈值基准 |
| maxOutputTokens | number | 是 | 正整数（int > 0）；SDK 仅校验正整数，配置时应小于 maxContextTokens 且不超过网关单次输出上限（DeepSeek 常见上限为 8192） |
| thinking | boolean | 否 | 默认 false。为支持 DeepSeek Anthropic 思考协议的端点开启主对话思考，并通过 thinking 事件返回模型提供的文本 |
| requestTimeoutMs | number | 否 | 通用客户端超时及流式响应头、流空闲的兼容覆盖值。省略时通用客户端默认 600000 毫秒，流式响应头和流空闲默认各 330000 毫秒 |
| timeouts | ModelTimeouts | 否 | 分别设置响应头、首个有效内容、流空闲与自动重试预算 |

所有超时值为 1 到 2147483647 的整数毫秒。显式 `timeouts` 字段优先于同阶段兼容值。每次模型逻辑调用按以下阶段计时。

| 字段 | 范围 |
|---|---|
| responseHeadersMs | 每次 HTTP 发送后等待响应头 |
| firstContentMs | 从该逻辑调用首次发送到首个有效内容，涵盖此前的重试。有效内容包括非空文本、工具生成，以及启用思考时起始帧或增量帧中的非空思考文本 |
| streamIdleMs | SSE 流内等待有效内容的间隔，纯元事件不会刷新显式配置的窗口 |
| retryBudgetMs | 逻辑调用的自动重试预算，覆盖重试退避和发起重试后的首内容等待。Retry-After 超出剩余预算时结束重试 |

一轮 Run 可以包含多次模型调用、工具和人工交互。宿主可按业务使用 `run(input, { signal })` 发起整轮取消，或通过 `cancel()` 和 `dispose()` 处理超时。

### 3.2 直连请求行为保证

为了安全适配 DeepSeek 等 Anthropic Messages 兼容网关，SDK 对出站模型请求强制执行以下策略（宿主无需额外传参）：

- **思考模式**。默认关闭。DeepSeek 官方 Anthropic 根地址 `https://api.deepseek.com/anthropic` 默认发送 `thinking: { type: 'disabled' }`，其他兼容端点默认省略该字段。显式设为 `model.thinking: true` 后，主对话请求发送 `thinking: { type: 'enabled' }` 并省略 `temperature`。宿主应选用接受该参数、且支持带签名思考块与工具结果回传的端点。开启后，起始帧或增量帧中的非空思考文本计入首内容和流空闲计时。思考文本事件及窗口恢复见 [05 事件流](05-events-and-message-formats.md)。

开启思考的会话在创建或续聊握手时要求 Runtime 提供 `sdk-thinking-v1` 能力。缺少该能力时返回 `protocol_mismatch`。关闭时 SDK 省略回传给 Runtime 的思考配置字段，支持同一私有协议版本内的旧 Runtime。
- **精简请求字段**：请求体省略顶层 `session_id`、额外扩展 body 与实验性 beta header。工具定义仅发送标准 `name`、`description`、`input_schema`，防止网关因 `Extra inputs are not permitted` 报错。
- **单模型锁定**：主回复、摘要压缩与内部分类全部使用同一 `model.model`，不会回退外部硬编码别名。
- **校验流式结束帧与空响应自愈**：已打开的内容块全部关闭后，`message_stop` 立即结束流。提前断开或结束时仍有未关闭的块会报 `stream_interrupted`，流空闲超时报 `model_timeout`。内容已开始交付时保留已收到的输出，结束本轮请求。若模型在非纯结构化 `submit_result` 收尾时返回不含任何可见正文的 `end_turn`（0 内容块、纯空白文本或仅思考块），Runtime 自动清理空块并触发 1 次 `recovering_output` 续轮恢复；仍为空时按 fail-closed 报 `stream_interrupted`，绝不静默成功。SDK 始终使用流式请求。
- **固定请求错误直接返回**：HTTP 401 返回 `model_auth_error`，HTTP 413 返回 `context_length_exceeded`。两种响应均只请求一次。
- **禁用隐式项目记忆**：不读取工作区 `CLAUDE.md`、个人记忆与自动遥测；所有业务规则必须显式通过 `instructions`、`domainKnowledgeDir` 或 `skillsDirs` 传入。

## 4. 子进程环境隔离与目录规划

### 4.1 环境变量中和与内部变量注入（供安全审计参考）

SDK 启动 `loom-runtime` 前会基于当前进程环境构造净化的子进程环境（**不会改动宿主自己的 `process.env`**）：

1. **凭证与危险键剔除**：删除所有值包含当前 `model.apiKey` 的变量；剔除前缀为 `ANTHROPIC_`、`CLAUDE_`、`LOOM_`、`ICODE_`、`DEEPSEEK_`、`OPENAI_` 的全部变量（Windows 下大小写不敏感，Linux/macOS 下精确匹配大写前缀）；并剔除 `CLAUDECODE`、`DEBUG`、`DEBUG_SDK`、`API_TIMEOUT_MS`、`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`/`NO_PROXY`（含小写）、`NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`/`CURL_CA_BUNDLE`、`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_SESSION_TOKEN`/`AWS_BEARER_TOKEN_BEDROCK`、`GOOGLE_APPLICATION_CREDENTIALS`、`MAX_THINKING_TOKENS`。
2. **受控开关注入**：注入隔离后的 `LOOM_CONFIG_DIR`（固定指向共享 `~/.loom/agent-sdk/runtime`）、`LOOM_AGENT_SDK_HOME`、可选定长 64 字符小写十六进制哈希 `LOOM_AGENT_SDK_ACCOUNT_KEY`（不写入原始 `userId` 明文）、`LOOM_LOG_CAPTURE_PAYLOAD=off`（关闭网络报文采集）、`LOOM_DIRECT_PROVIDER=1`（同时短路共享 `runtime/logs/sessions/` 会话落盘）、`LOOM_APP_SERVER=1`、`LOOM_DISABLE_THINKING=1`、`MAX_THINKING_TOKENS=0`、`LOOM_DISABLE_AUTO_MEMORY=1`、`LOOM_DISABLE_CONTEXT_MDS=1`、`LOOM_DISABLE_NONSTREAMING_FALLBACK=1`、`LOOM_DISABLE_BACKGROUND_TASKS=1`、`LOOM_API_BASE_URL`、`LOOM_API_MODEL`、`LOOM_MAX_CONTEXT_TOKENS`、`LOOM_MAX_OUTPUT_TOKENS`。
3. **`SystemRoot` 保留（Windows）**：Windows 下强制终止子进程树依赖 `process.env.SystemRoot` 定位系统 `taskkill.exe`，宿主不得刻意清空该系统环境变量。

> 代理与私有根证书提醒：因为代理（`HTTPS_PROXY` / `HTTP_PROXY`）与自定义 TLS CA 变量（`NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`）均会被剥离，若企业内网依赖私有代理或自签证书访问模型网关，必须在目标部署机上通过系统证书库或本地反向代理验证连通性，不能依赖宿主 Shell 环境变量继承。

### 4.2 宿主目录规划建议

| 目录用途 | 推荐路径（Electron 示例） | 权责边界说明 |
|---|---|---|
| workspaceRoot | 用户打开的项目文件夹或产品专属工作区 | 业务读写范围；即便设为用户主目录，工具也无法访问 ~/.loom 下的 SDK 会话目录 |
| outputDir | 产品专属交付物目录（如 workspaceRoot/output） | 需要隔离代码与生成文件时显式配置 |
| 宿主设置与密钥 | path.join(app.getPath('userData'), 'settings.json') | 宿主自行加密或 0600 保存 API Key，与 ~/.loom/agent-sdk 互不重叠 |
| domainKnowledgeDir | 客户端分发或业务维护的行业 Markdown 目录 | 可独立于工作区或放在物理资源目录。Electron 打包使用 extraResources，建议顶层放置 README.md |
| skillsDirs | 客户端分发或业务维护的本地技能目录数组 | 按 {dir}/{skill-name}/SKILL.md 组织并使用真实物理目录。Electron 打包使用 extraResources。SDK 受保护目录不可作为技能目录 |

---

上一章：[01. 架构、平台与交付打包](01-overview-and-architecture.md) | 下一章：[03. 会话生命周期、状态机与进程回收](03-lifecycle-and-state-machine.md)（历史查询与账户隔离见 [11](11-session-history-and-isolation.md)）
