# Agent SDK 独立项目设计：Linux Electron 精简首版

日期：2026-11-17。状态：设计基线已实施并完成开发机可控服务联调；客户 Linux、electron-builder 实包与真实 DeepSeek 部署尚未验收。当前实现与复核证据见 README 及 docs/reviews/2026-11-17-delivery-review.md。

对接方已确认使用 Electron / Node.js，Agent 与客户端运行在同一台 Linux 电脑、访问同一套本机文件系统。文中 LAC 指代 loom-agent-client 仓库；所有来源路径均相对于 LAC，仅用于说明模块提取基线与改造点，不构成运行期依赖。

开发兼容补充（2026-11-18）。对接方开发机使用 Windows，交付包增加 Windows x64 和 Apple 芯片 macOS 的 Runtime 与 ripgrep。三个平台共享原有 SDK 和私有协议，按宿主自动定位。Windows 使用 stdin EOF 收尾及超时任务树终止，不改变下文 Linux 的 fd 3 和进程组验收。平台要求和实测范围见 [对接文档](../integration.md#2-交付文件与环境)。

会话恢复增量（2026-11-18）。在保持默认免历史持久化（`persistence: 'disabled'`）兼容前提下，新增按 `sessionId` 持久化与恢复模型推理上下文的 `create_or_resume` / `resume_only` 模式、无状态检查/清理辅助函数及对应错误码；架构细节见 [会话持久化与按 sessionId 跨进程恢复设计](2026-11-18-session-recovery-design.md)。

思考展示增量（2026-11-30）。下文关闭 thinking 的规则仍适用于默认配置。宿主可通过 `model.thinking` 为支持 DeepSeek Anthropic 思考协议的端点开启主对话思考，经 SDK 事件流与活跃轮次快照接入展示。工具续轮保留原生思考块和签名。对接契约见 [模型配置](../integration/02-initialization-and-configuration.md#3-modelconfig-与模型请求净化)及[事件流](../integration/05-events-and-message-formats.md)。

## 1. 目标与交付边界

本文记录首版设计。目录授权已更新，当前文件工具行为见[工具权限矩阵](../integration/06-tools-and-permissions.md#2-默认权限决策矩阵)。

从 LAC 提取必要的本地 Agent 执行能力，形成一个在 Electron 主进程运行的 Node.js / TypeScript SDK 包，配套一个 Linux 原生 Agent Runtime 可执行文件与静态检索工具。对接方保留既有输入框、消息界面和业务页面；SDK 接收用户文本、直连配置的模型服务、执行受控工具，并将运行状态、交互请求、结构化结果和本机文件引用交还宿主。

首版模型访问固定采用 Anthropic Messages 兼容协议（HTTP / SSE），目标为对接方部署或指定的 DeepSeek 兼容服务。不使用 ACP（Agent Client Protocol）模型隧道，不实现 OpenAI Chat Completions / Responses 方言（dialect）转换。

| 责任方 | 负责内容 |
|---|---|
| SDK 项目 | 本地会话生命周期、行业资料配置与任务级查阅、模型与工具循环、事件流、提问与审批回填、取消与进程回收、结构化结果及本机文件校验 |
| 接入产品 | 用户界面、主进程到渲染层的 IPC、聊天历史持久化、业务身份与授权、产物预览与保存 |
| 业务适配层 | 角色指令、本地行业 Markdown 资料库、业务 JSON 格式约定及应用侧业务校验 |

首版不建设独立服务端、远程执行、跨机器文件传输或多租户调度。目标电脑的 Linux 发行版、CPU 架构与指令集、glibc、ELF 执行安全策略及 Electron / Node.js 版本在目标环境验收时核对。开发机兼容与 Linux 产品验收分别取证。

## 2. 独立项目与运行架构

### 2.1 首版选择

采用“薄 SDK + 本地独占 Agent Runtime”架构。SDK 运行在 Electron 主进程；每个打开的会话按需启动一个独占的 app-server 子进程和一个会话线程（thread），不建设多会话共享进程池、全局队列或常驻预热守护进程。

```mermaid
flowchart TB
  UI["对接方 Electron 渲染层"] <-->|"宿主既有 IPC"| Main["Electron 主进程 (宿主 IPC + Agent SDK)"]
  Main <-->|"本地 NDJSON JSON-RPC (stdin/stdout + POSIX fd 3 / Windows stdin EOF)"| Runtime["独占 Agent Runtime (app-server)"]
  Runtime <-->|"Anthropic Messages HTTP / SSE"| Model["配置的 DeepSeek 兼容端点"]
  Runtime <-->|"受控工具调用与结果返回"| Tools["内置 8 工具 (Read / Glob / Grep / Edit / Write / Bash / AskUserQuestion / submit_result)"]
  Runtime <-->|"只读扫描与 Read 查阅"| Knowledge["本机只读行业 Markdown 目录"]
  Main -->|"唯一终态事件 / 返回值"| Result["RunResult (文本 / 业务 JSON / 本机文件路径 / referenceFiles)"]
```

选型依据与候选对比：

| 候选方案 | 边界与维护成本 | 结论 |
|---|---|---|
| 薄 SDK + 独占 app-server 子进程 | 保留类型化控制协议与内核完整模型工具循环，崩溃与取消隔离在单会话进程内，无需处理 Bun 与 Electron Node 同进程兼容冲突 | 首版采用 |
| Electron 主进程同进程直接导入内核 | 内核依赖 Bun 编译特性、全局状态及大量模块级初始化，强行跑在 Electron 主进程会阻塞事件循环并放大崩溃半径 | 不采用 |
| 保留共享进程池与 DaemonSession 恢复链 | 多线程共享进程需维护池键计算、跨线程状态隔离与崩溃重灌，单机轻量接入无共享收益却引入假终态与强杀副作用 | 不采用 |

app-server 是主进程与本地子进程之间的 NDJSON JSON-RPC 控制协议，不是远端 ACP 隧道。SDK 复用 `AppServerClient` 的传输与握手能力，但在会话层编写面向单进程独占模型的精简 `SessionOwner`，替代耦合了共享池恢复与界面补帧逻辑的 `DaemonSession`。

direct-provider 的私有入口仅接纳 SDK 使用的七个方法（含按用户隔离的 `session/delete`），先按 src/protocol/v1.ts 共用 schema 校验，再交给既有执行器；保留一个活动 thread，按配置固定会话级 `permissionMode`（`'default'` 或 `'bypassPermissions'`，默认 `'default'`，不支持运行期热切或永久规则编辑）、可选按 sessionId 持久化、以及八工具集合。旧 CLI 控制方法及未开放字段在执行前拒绝，非法传输帧关闭通道。接入方不直接消费这套私有控制协议，公开接入契约见 docs/integration.md。

### 2.2 新项目的模块归属

```text
src/                 # 单一 SDK 包源码：公开入口、SessionOwner、进程回收、协议 schema 与事件映射
runtime/             # 提取的 Runtime 内核源码闭包及目标 Linux 构建脚本
examples/electron/   # 最小 Electron 主进程 + 渲染层 IPC 联调示例
tests/               # 协议契约、生命周期、可控 HTTP/SSE 与本机集成测试
```

项目保持单一 npm 包发布，同时导出 CommonJS 与 ESM 入口及完整 `.d.ts` 类型声明，兼容不同打包配置的 Electron 主进程。协议 schema 作为内部单一事实源（SSOT）维护，不拆分独立的协议包、存储包或产物包。

SDK 与 Runtime 随包固定并校验控制协议版本。`runtimePath` 可省略：SDK 从自身包目录定位 bin/<platform>-<arch>/loom-runtime，并映射 `app.asar.unpacked`；开发仓可回退到 dist/runtime/<platform>-<arch>/。使用 `extraResources` 等自定义布局时显式传入路径。主进程二次打包须将 @loom/agent-sdk 设为 external，Electron 归档须配置二进制 asarUnpack。`rg`（ripgrep）默认与 Runtime 同目录，也可由 `ripgrepPath` 指定；缺失时明确失败。SDK 不联网下载二进制、不搜索个人配置，也不向用户配置目录动态释放可执行文件。客户 noexec、ELF 验签及 glibc 策略仍须实机验证。

Linux x86_64 构建采用 `bun-linux-x64-baseline` 目标以避免 AVX2 要求；国产或旧款 CPU 的实际兼容性仍须实机验收。目标交付还须核对不高于客户系统的 glibc 构建/运行基线，当前交叉编译尚不能证明固定容器或客户 glibc 条件已满足。

Electron 主进程创建并持有 `AgentSession`；渲染层仅通过宿主自有 IPC 发送用户文本、回填交互和订阅事件，不直接接触 Runtime 进程，也不持有 API 凭证。宿主正常退出（如 `before-quit`）时等待 `dispose()` 收敛；宿主异常崩溃（含收到 `SIGKILL`）时，依靠 `stdio[3]`（fd 3）宿主存活管道触发 EOF，使 Runtime 立即执行子进程清理并退出。

源码提取按实际编译依赖闭包进行并记录固定的上游提交哈希。`appServerDaemon` 与 `appServerTurnRunner` 的静态编译闭包涵盖 `resources/icode/src` 约 94% 的内部模块（因工具层静态引用 UI 渲染定义与核心公共库）：首版允许在 `runtime/` 保留编译必需的内部源码文件，不为删尽未启用代码开展大规模内核拆解，但严禁迁入 VSCode 扩展、Webview 前端、Runner 服务、LoomX 桌面端及多语言协议生成器（Kotlin / C#），且必须在启动入口与工具池处将未开放的产品能力硬性关闭（fail-closed）。

## 3. DeepSeek 兼容范围与请求净化

2026-11-17 核对的官方协议依据：

- [DeepSeek Anthropic API 兼容说明](https://api-docs.deepseek.com/guides/anthropic_api/)
- [DeepSeek Claude Code 接入说明](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/)

DeepSeek 官方及兼容网关提供 Anthropic Messages 接口（官方根地址示例为 `https://api.deepseek.com/anthropic`），支持流式输出与客户端工具调用。首版复用内核 `@anthropic-ai/sdk` 客户端，固定采用 API Key 鉴权、显式配置的模型名与**非 thinking 模式**。`baseUrl` 定义为不含 `/v1/messages` 的 API 根地址（若末尾误带 `/` 自动归一化去除；若误传完整 `/v1/messages` 则在配置校验阶段直接报错），保证请求路径只拼接一次 `/v1/messages`。

针对 LAC 内核默认请求行为与 DeepSeek 端点的差异，Runtime 必须完成以下协议净化与校验改造：

1. **强制关闭 thinking 模式**：内核关闭 thinking 与 interleaved thinking。精确使用 DeepSeek 官方 Anthropic 根地址时，生成请求发送 `thinking: { type: 'disabled' }` 以关闭服务端默认的思考模式。其他兼容端点省略 `thinking`，保持原有请求契约。
2. **剥离非标准请求体扩展与不兼容 Beta 头**：移除内核 `claude.ts` 为 Loom 后端归因注入的顶层非标准字段 `session_id` 及 `CLAUDE_CODE_EXTRA_BODY`；关闭实验性 `anthropic-beta` 请求头与服务端工具类型声明，普通客户端工具仅发送标准 `name`、`description` 和 `input_schema`。`cache_control` 与 `metadata` 在 T02 针对目标部署实测，若目标网关拒绝扩展字段则通过内部开关统一剥离。
3. **统一模型槽位与显式窗口预算**：主对话、自动/手动上下文压缩（compact）及任何内部辅助逻辑一律使用 `ModelConfig.model`，不回退 `claude-sonnet` / `claude-haiku` 等硬编码名称。显式应用 `maxContextTokens` 与 `maxOutputTokens`（覆盖内核未知模型默认的 200,000 上下文与 32,000 输出上限，防止超过 DeepSeek 常见的 8,192 默认最大输出限制引发 HTTP 400）。`requestTimeoutMs` 同时约束单次 HTTP 请求总超时与 SSE 流空闲看门狗（watchdog）阈值。
4. **严格以 `message_stop` 判定流式响应完整结束**：修复内核 `claude.ts` 流消费循环未校验 `message_stop` 的缺口。SSE 必须收到 `message_stop` 帧才算完整响应；若已生成部分文本或工具块但连接在 `message_stop` 前提前关闭（EOF），一律按不完整响应抛出流中断错误，且禁止在已产出部分流事件后静默回退非流式（`stream: false`）重复请求。
5. **多工具配对与用量归一化**：单次响应包含多个 `tool_use` 块时，全部执行并组装匹配的 `tool_result` 后再发起下一轮请求。token 用量按 `message_start` 初始化、`message_delta` 覆写更新、仅在 `message_stop` 归档一次的规则计算，避免初始帧与结束帧重复累加。

若对接方通过私有化引擎（如 vLLM / SGLang）或内部网关部署 DeepSeek，必须以目标实际地址和模型标识完成实测验收，不以公有云官方端点表现替代目标环境结论。

## 4. LAC 模块复用与改造清单

源码提取基线固定为 LAC `main` 分支稳定提交 `dc5c452e9`（不使用未合入主线的特性分支提交）。按下表提取并改造必需模块：

| 来源模块 | 新项目中的处理 | 必需改造点 |
|---|---|---|
| resources/icode 核心对话、压缩与工具模块 | 迁入 runtime/ 构建闭包，以 bun-linux-x64-baseline（或目标架构）单文件编译 | 关闭内置插件/技能注册、全局 MCP 加载、项目级 .loom 扫描、自动记忆与会话 JSONL 持久化 |
| resources/icode/src/services/api/client.ts、claude.ts | 复用 Anthropic HTTP / SSE 请求与重试管线 | 剥离顶层非标 session_id 与 ACP 隧道包装；强制关闭 thinking 与非流式隐式回退；补齐 message_stop 必达校验 |
| packages/icode-sdk/src/appServerClient.ts | 迁入 src/，保留子进程启动、fd 3 存活管道与 JSON-RPC 通信 | 移除 REQUIRED_LLM_TUNNEL_ENV、proxyUrl、AuthBinding 等 Loom 平台锁死项；改为接收 direct-provider 配置 |
| 新建 src/sessionOwner.ts（替代 daemonSession.ts） | 参考 daemonSession 的事件与权限流转，重写单会话独占持有者 | 移除共享池依赖、假 success 终态补帧与 cancel 自动强杀进程逻辑；实现 single-flight dispose 与精确终态机 |
| resources/icode/src/cli/appServerNormalizer.ts、packages/loom-host-protocol/src/app-server/v1 | 提取首版所需的 RPC（initialize、thread/start、turn/send、turn/interrupt、permission/respond、thread/stop）及事件 schema | 扩展 thread/start 的 provider、domainKnowledgeDir、outputDir、tools 配置字段及 submit_result 结构化成果事件 |
| packages/icode-sdk/src/processTree.ts、errors.ts | 保留 Linux 进程组探活、分阶段终止及基础错误类 | 移除未在 app-server 链路使用的 watchdog.ts 与 Windows 专属进程模块；对齐宿主与内核退出清理时间预算 |
| packages/loom-binary-env/src/buildIcodeEnv.ts | 提取宿主环境变量中和清单（清理个人 OAuth、云厂商与代理残留） | 移除 ~/.loom 硬编码路径、LBS Bearer 头与假 API Key 注入；支持将 configDir 与模型预算映射给 Runtime |
| resources/icode/src/cli/appServerTurnRunner.ts | 复用每轮上下文组装与工具权限回调管线 | 新增每轮首次模型请求前的行业目录扫描、入口预载、只读 realpath 权限守卫与 submit_result 汇总校验 |
| resources/icode/src/utils/ripgrep.ts 及目标 Linux rg 二进制 | 将匹配的 Linux rg 随制品置于 app.asar 外同级目录 | 优先解析显式 ripgrepPath 或 Runtime 物理同级目录的 rg，取消运行期向 configDir 提取内嵌二进制 |

明确不迁入的模块：Runner 的任务日志与跨进程锁、LoomX 的会话注册表与附件/产物存储、VSCode / JetBrains / Visual Studio 宿主协议翻译器、ACP 模型隧道（`services/llmTunnel` 运行链路）、LBS 共享登录态守卫（`authStore`）、Git 工作树与差异审查服务（`sessionChanges`）。

## 5. 运行配置与生命周期

### 5.1 独立的 direct-provider 配置

SDK 与 Runtime 只实现面向本项目的 direct-provider 配置模式，不要求 Loom 账号登录、ADE 或 LBS 服务，也不保留双模式切换开关。原 LAC 仓库不做任何代码修改。

```ts
export interface ModelConfig {
  protocol: "anthropic-messages";
  baseUrl: string;
  model: string;
  apiKey: string;
  maxContextTokens: number;
  maxOutputTokens: number;
  requestTimeoutMs?: number;
}

export interface SessionOptions {
  runtimePath?: string;
  ripgrepPath?: string;
  workspaceRoot: string;
  outputDir?: string;
  configDir: string;
  model: ModelConfig;
  instructions?: string;
  domainKnowledgeDir?: string;
  permissionMode?: 'default' | 'bypassPermissions';
  onEvent: (event: AgentEvent) => void;
}
```

配置与安全隔离契约：

- **凭证内存传递与脱敏**：`ModelConfig`（含 `apiKey`）由 Electron 主进程在 `thread/start` 阶段通过本地 `stdin` JSON-RPC 管道注入 Runtime 内存，不写入子进程启动环境变量（避免同机同用户其他进程经 `/proc/<pid>/environ` 读取，也确保 Runtime 派生前台 `Bash` 子进程时不会泄漏凭证）。API Key 严禁出现在工具 schema、普通事件或未脱敏的错误消息中。
- **纯净子进程环境**：SDK 启动子进程时显式构造隔离环境，将运行期配置目录指向 `options.configDir`，并置空宿主环境可能残留的 `ANTHROPIC_*`、`CLAUDE_*`、`LOOM_*`、`ICODE_*`、个人 OAuth 及云厂商路由变量。严禁修改 Electron 主进程自身的 `process.env`。
- **会话级配置不可变**：模型、工作区、输出目录与行业资料目录在会话创建时校验并固定，首版不支持会话中途热切换。`instructions` 作为宿主业务角色提示词注入，不携带任何 Loom 产品身份提示词。
- **回调异常隔离**：`onEvent` 由主进程接收并经宿主 IPC 转发渲染层。SDK 使用 `try / catch` 隔离宿主回调抛出的同步异常并记录 `diagnostic` 日志，绝不因界面投递报错中断 Agent 执行或改变内部状态；宿主随时可通过 `getState()` 获取权威状态。

### 5.2 独占运行时 owner、工具白名单与默认权限

`SessionOwner` 独占持有一个 `AppServerClient` 子进程与一个 `threadId`，统一管理启动握手、回合执行、交互挂起与撤销、异常退出收敛及进程树清理。同一会话同一时刻只允许一个在途 Run，运行期间（含等待用户回答或审批期间）再次调用 `send()` 直接拒绝并返回错误码 `session_busy`。宿主可按需创建多个独立会话，SDK 不设全局并发池。

首版工具面采用严格白名单，仅启用以下 **8 个内置工具**：

- 文件与检索：`Read`、`Glob`、`Grep`、`Edit`、`Write`
- 前台命令：`Bash`
- 交互与成果交接：`AskUserQuestion`、`submit_result`

关闭后台化、多 Agent 与隐式旁路任务：

- 子进程启动前固定设置 `LOOM_DISABLE_BACKGROUND_TASKS=1`、`LOOM_DISABLE_AUTO_MEMORY=1`、`LOOM_DISABLE_CONTEXT_MDS=1`，使 `Bash` 工具 schema 移除 `run_in_background` 参数并禁用超时自动转后台与消息转向后台化。
- 从工具池彻底剔除 `Agent`（子代理）、`TaskOutput`、`TaskStop`、`SendMessage`、`TodoWrite`、`Skill`、`WebFetch`、`WebSearch`、`NotebookEdit` 及计划模式切换工具；启动期不调用内置扩展注册、不扫描项目 `.loom` / `.claude` 目录、不连接任何 MCP 服务。
- 关闭 `Bash` 权限预检中的隐式旁路模型（`queryHaiku`）分类调用，避免每次执行命令产生额外的模型往返延迟。

工具权限矩阵（2026-11-18 增量开放创建期 `SessionOptions.permissionMode?: 'default' | 'bypassPermissions'`，默认 `'default'`；仍不对外暴露运行期热切换 RPC 或永久规则编辑 API）：

| 操作目标与工具 | 权限行为（default / bypassPermissions） | 安全边界校验 |
|---|---|---|
| workspaceRoot（及已配置 outputDir）内的 Read / Glob / Grep / Edit / Write | 自动放行（.git 等 safetyCheck 敏感路径均需审批） | 字面路径与 realpath 均须位于允许根目录内，防符号链接越界 |
| domainKnowledgeDir 内的 Read / Glob / Grep | 自动只读放行 | 字面路径与 realpath 均须位于 realpath(domainKnowledgeDir) 内；命中目录外符号链接直接拒绝 |
| domainKnowledgeDir 内的 Edit / Write | 直接拒绝（deny，两种模式均不可绕过） | 行业资料目录固定只读，不并入工作目录集合 |
| 允许目录之外的文件读写 | default 触发一次性审批（waiting_approval）；bypassPermissions 自动放行 | 经宿主界面由用户单次允许或拒绝；~/.loom 内部存储与 Windows 非法路径始终硬拒绝 |
| 任意前台 Bash 命令 | default 每次触发一次性审批；bypassPermissions 免审直接执行（Windows 仍禁用） | 遵守前台超时、取消中断与进程树回收，POSIX root 无 IS_SANDBOX=1 时自动降级 default |

进程树回收保障（解决前台命令脱组残留问题）：

- 精简 Runtime 的 `gracefulShutdown` 链路：移除无关的会话结束钩子与遥测上报等待，确保 `runCleanupFunctions()` 第一顺位立即终止在途前台命令进程组；宿主 `dispose()` 的优雅等待窗口（默认 5,000ms）不低于内核子进程清理上限，避免宿主提前 `SIGKILL` Runtime 导致二次脱组的命令子进程失联。
- Linux 下每条 `Bash` 命令保留独立进程组，用于取消和超时。命令开始执行前，同一进程会话中的守卫核对 Runtime 的 PID 和启动时间。Runtime 存活时负责收养并回收这条命令所属的孤儿进程。Runtime 崩溃或被 `SIGKILL` 时，守卫终止该进程会话，包括命令主体已退出或 Bash 作业控制另建进程组的子进程。此时 PID 1 负责回收退出进程。在容器中可使用 Docker `--init` 为 Runtime 异常退出后的进程提供回收者。宿主死亡仍由 `stdio[3]` 感知，正常关闭仍等待既有清理流程。

### 5.3 本地行业资料目录

`domainKnowledgeDir` 是可选的 Linux 绝对路径，指向对接方维护的本机行业 Markdown 资料库，可位于 `workspaceRoot` 之外。它仅作为领域参考资料源，不改变会话当前工作目录（`cwd`），不等同于可执行 Skill 目录，也不作为单次消息附件上传。

```ts
domainKnowledgeDir: "/opt/robotics/domain-docs"
```

目录扫描与读取规则：

- 首版仅索引和预载该目录及其子目录下的 `.md` 文件。创建会话时校验路径为真实存在的可读目录并缓存 `realpath`；目录扫描与后续工具读取均强制校验符号链接解析后的真实路径必须留在 `realpath(domainKnowledgeDir)` 内，跳过并拒绝任何指向目录外的符号链接。
- 推荐以顶层 `README.md`（若无则按字典序选取顶层入口文档）说明资料结构、核心术语与阅读导航；无 `README.md` 时仍生成目录树摘要供模型按路径与关键词检索，不强制特定文档模板。

| 阶段 | 必需行为 |
|---|---|
| 创建会话 | 校验目录存在且可读（失败则以 domain_knowledge_unavailable 拒绝创建）；通过 thread/start 将路径透传给 Runtime，注入优先查阅指令与独立只读权限守卫 |
| 每条新用户任务 | Runtime 在首次调用模型前重新扫描目录、生成有界目录摘要并读取入口文档正文，发出 context 加载事件，不依赖启动期静态缓存；若运行中目录变为缺失或不可读，在请求模型前直接以错误终态结束本轮 |
| 方案规划 | 涉及领域概念、设备协议或业务规则时，先使用 Glob / Grep / Read 查阅对应文档，识别给定术语与约束，禁止用通用常识臆造领域事实 |
| 编码与执行 | 严格对照已读文档中的接口定义、数据格式和约束调用工具；执行中遇到新领域细节继续按需检索，不只在首轮读一次 |
| 结果验证 | 对照文档中适用的验收条件自检，并在输出文本及 RunResult.referenceFiles 中如实呈现实际读取的文件依据 |

架构与安全边界约束：

- **单一扫描源**：SDK 仅透传配置，由 Runtime 在 `runTurn` 首次模型调用前原地完成扫描与参考块构造，不为准备资料额外发起一次模型调用，也不在 SDK 主进程维护第二份文档索引。
- **指令优先级（防提示词注入）**：“优先查阅”规定的是领域事实的取用优先级，而非将 Markdown 内容提升为系统级指令。行业资料放在带明确边界标记的参考上下文块中，不能覆盖 SDK 执行约束、工具权限或用户的显式指令。当用户需求、现场代码与行业资料不一致，或多份资料相互矛盾时，Agent 须明确指出冲突并通过 `AskUserQuestion` 请求澄清。
- **确定性容量预算**：禁止将全部 Markdown 正文一次性塞入上下文。首版固定内部预算：自动预载入口正文最多 **8 KiB**，目录文件树摘要最多 **16 KiB**，单次扫描最多遍历 **8 层深度、2,000 个文件系统条目**，且总注入量受模型剩余上下文窗口约束。超限截断时显式标注未展开部分并置 `truncated: true`，后续由模型通过 `Glob` / `Grep` / `Read` 分页查阅。
- **动态生效与压缩保留**：外部更新资料后，在下一条 `send()` 任务首次模型请求前自动重新扫描生效，不建设文件监听器、向量数据库或后台同步服务。自动或手动上下文压缩（compact）后，系统提示词中的查阅规则保留，且下一轮继续提供最新目录摘要，模型可在压缩后按需重读关键章节。
- **空目录与未命中诊断**：目录内无 `.md` 文件时发出 `context` 诊断状态（`status: "empty"`）；任务检索后无匹配行业资料时如实告知依据缺失，禁止编造行业规范。未传入 `domainKnowledgeDir` 时保持普通代码/通用 Agent 行为。

## 6. 对外 API 与错误语义

包名暂定 `@loom/agent-sdk`。公开类型不暴露 ADE、ACP、VS Code 或 Electron 窗口对象。

```ts
export type AgentErrorCode =
  | "invalid_config"
  | "runtime_unavailable"
  | "protocol_mismatch"
  | "domain_knowledge_unavailable"
  | "session_busy"
  | "session_closed"
  | "model_auth_error"
  | "model_rate_limited"
  | "model_timeout"
  | "model_request_error"
  | "stream_interrupted"
  | "tool_execution_error"
  | "invalid_result_submission"
  | "runtime_crashed";

export class AgentSdkError extends Error {
  readonly code: AgentErrorCode;
  readonly cause?: unknown;
}

export declare function createAgentSession(
  options: SessionOptions,
): Promise<AgentSession>;

export interface AgentSession {
  readonly sessionId: string;

  send(input: { text: string }): Promise<{ runId: string }>;
  getState(): SessionState;
  respond(input: InteractionResponse): Promise<ResponseReceipt>;
  cancel(): Promise<{ confirmed: boolean }>;
  dispose(): Promise<void>;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionItem {
  id: string;
  header?: string;
  question: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

export type PendingInteraction =
  | {
      interactionId: string;
      runId: string;
      kind: "question";
      questions: QuestionItem[];
    }
  | {
      interactionId: string;
      runId: string;
      kind: "approval";
      toolName: string;
      toolUseId: string;
      input: Record<string, unknown>;
      reason?: string;
    };

export type InteractionResponse =
  | {
      interactionId: string;
      kind: "question";
      answers: Record<string, string | string[]>;
    }
  | {
      interactionId: string;
      kind: "approval";
      decision: "allow" | "deny";
      reason?: string;
    };

export interface ResponseReceipt {
  interactionId: string;
  status: "applied" | "duplicate" | "expired" | "not_found";
}
```

核心操作契约：

| 对象或方法 | 行为与边界契约 |
|---|---|
| createAgentSession | 校验路径、Runtime 可执行性、协议版本及可选目录（domainKnowledgeDir / outputDir），启动子进程并完成 thread/start。成功 resolve 时会话已处于 ready 状态（消除回调访问未赋值 session 引用的启动竞态）；启动失败清理已建进程并以 AgentSdkError 拒绝 Promise |
| send | 非空文本校验通过且会话处于 ready 空闲态时，同步占用会话、分配唯一 runId、发出 run.started 事件并返回 { runId }。此后发生的资料加载失败、模型报错、断流或进程崩溃均通过该 runId 的唯一终态事件交付 |
| getState | 同步返回当前内存快照（会话状态、活动 Run、当前工具、待处理交互、行业目录状态、压缩状态及最近一次 RunResult），供渲染层刷新或重载后对齐视图 |
| respond | 按 interactionId 回填用户答案或单次允许/拒绝（不支持永久授权或入参篡改）。问题以 QuestionItem.id 为键，值为字符串或多选字符串数组，由 SDK 归一化给 Runtime。首次有效回填经 RPC 确认后返回 applied；已处理、已超时撤销或未知 ID 不抛未捕获异常，分别返回 duplicate、expired 或 not_found |
| cancel | 发送 turn/interrupt 并等待回合在有界窗口（默认 15s）内收敛。窗口内停止完成则产出 cancelled 终态并返回 { confirmed: true }；超时未停下则保持会话在 cancelling 状态并返回 { confirmed: false }，不暗自销毁进程，交由宿主提示用户并按需调用 dispose() 强制终止 |
| dispose | 关闭会话并终止独占 Runtime 及其子进程树；采用 single-flight Promise 保证并发重复调用幂等等待同一清理过程完成。若关闭时仍有未收敛的在途 Run，先补发唯一 interrupted 终态再发出 session.closed |

SDK 不自动重发用户消息，不承诺跨进程重启的持久幂等或断点续跑。

## 7. 状态流转与事件契约

所有事件先更新 `SessionOwner` 内存状态，再通过 `onEvent` 同步通知宿主。`AgentEvent` 为可辨识联合类型（discriminated union），宿主无需解析原始 JSON 字符串或自然语言猜测状态：

```ts
export interface EventBase {
  sessionId: string;
  runId?: string;
  timestamp: number;
}

export type RunStatus =
  | "running"
  | "waiting_input"
  | "waiting_approval"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface DomainKnowledgeStatus {
  directory: string;
  status: "loaded" | "empty" | "error";
  entryFiles: string[];
  totalMarkdownFiles: number;
  truncated: boolean;
  errorMessage?: string;
}

export type AgentEvent =
  | (EventBase & {
      type: "session.state";
      state: "ready" | "closed" | "unavailable";
      error?: { code: AgentErrorCode; message: string };
    })
  | (EventBase & {
      type: "run.state";
      runId: string;
      status: "started" | "waiting_input" | "waiting_approval" | "cancelling";
    })
  | (EventBase & {
      type: "run.completed";
      runId: string;
      result: RunResult;
    })
  | (EventBase & {
      type: "message.delta";
      runId: string;
      messageId: string;
      delta: string;
    })
  | (EventBase & {
      type: "message.completed";
      runId: string;
      messageId: string;
      text: string;
    })
  | (EventBase & {
      type: "tool.started";
      runId: string;
      toolUseId: string;
      toolName: string;
      input: Record<string, unknown>;
    })
  | (EventBase & {
      type: "tool.progress";
      runId: string;
      toolUseId: string;
      toolName: string;
      outputDelta: string;
    })
  | (EventBase & {
      type: "tool.completed";
      runId: string;
      toolUseId: string;
      toolName: string;
      isError: boolean;
      outputPreview: string;
    })
  | (EventBase & {
      type: "interaction.requested";
      runId: string;
      interaction: PendingInteraction;
    })
  | (EventBase & {
      type: "interaction.resolved";
      runId: string;
      interactionId: string;
      resolution: "responded" | "cancelled";
      reason?: string;
    })
  | (EventBase & {
      type: "context.domain_knowledge";
      runId: string;
      knowledge: DomainKnowledgeStatus;
    })
  | (EventBase & {
      type: "context.compaction";
      runId: string;
      compacting: boolean;
    })
  | (EventBase & {
      type: "usage.updated";
      runId: string;
      inputTokens: number;
      outputTokens: number;
      estimatedContextTokens: number;
      maxContextTokens: number;
    })
  | (EventBase & {
      type: "diagnostic";
      level: "info" | "warn" | "error";
      code?: AgentErrorCode;
      message: string;
    });
```

事件流核心不变式：

1. **唯一终态保证**：每条被 `send()` 接纳的 Run 必定且只触发一次 `run.completed` 事件，`result.status` 取值为 `completed | failed | cancelled | interrupted` 四者之一；若 Runtime 在产出终态前崩溃退出，由 `SessionOwner` 补发一次 `status: "interrupted"` 的 `run.completed` 并随后将 `session.state` 置为 `unavailable`。禁止在终态前后发出第二个成功或结束信号。
2. **消息标识稳定**：流式 `message.delta` 与最终 `message.completed` 共享同一个 `messageId`，渲染层可原地拼接并在完成时以权威全文对齐，不重复插入气泡。
3. **用量语义分离**：`inputTokens` / `outputTokens` 来自服务端响应且经过单轮去重归一化；`estimatedContextTokens` 为本地窗口水位估算，仅供界面进度展示，不当作计费账单依据。
4. **窗口重载无副作用**：渲染层刷新或关闭单页视图不隐式中断主进程中的在途 Run。

## 8. 状态归属与免历史持久化

SDK 只维护当前进程生命周期内的实时运行态快照 `SessionState`；完整聊天消息流、历史会话列表与界面视图状态由对接方 Electron 主进程按其自有存储方案持久化。渲染层重载后，通过“宿主保存的历史消息 + `session.getState()` 当前在途快照”即可完整恢复界面。

```ts
export interface SessionState {
  sessionId: string;
  lifecycle: "ready" | "closed" | "unavailable";
  activeRun: {
    runId: string;
    status: Exclude<RunStatus, "completed" | "failed" | "cancelled" | "interrupted">;
    activeTools: Array<{ toolUseId: string; toolName: string }>;
    pendingInteraction?: PendingInteraction;
    compacting: boolean;
  } | null;
  domainKnowledge?: DomainKnowledgeStatus;
  lastResult?: RunResult;
}
```

磁盘持久化边界：

- **默认关闭内核会话转录持久化**：Runtime 启动时默认固定启用免会话持久化模式（跳过内核默认的 `projects/*.jsonl` 完整对话转录与 `forkCheckpoint` 写入），严格保证不在 `configDir` 累积未受宿主管控的业务聊天历史。
- **受控临时文件清理**：`disabled` 模式下，`configDir` 仅存放单次会话运行所需的临时指令文件、`tmp/thread-<sessionId>.artifacts/` 外置缓冲及滚动上限受控的诊断日志；`dispose()` 正常完成时清理本会话临时工作文件。
- **按 `sessionId` 可选重启恢复增量（2026-11-18）**：显式传入 `persistence: 'create_or_resume' | 'resume_only'` 与合规 `sessionId` 时，SDK 在 `<configDir>/sessions/<sessionId>.json` 维护 Turn 级原子模型上下文检查点并在 `<sessionId>.artifacts/` 保存外置大输入/大输出，供宿主重启后按 `sessionId` 自动恢复推理上下文；详情与 `SessionState.persistence` 字段定义见 [会话持久化与按 sessionId 跨进程恢复设计](2026-11-18-session-recovery-design.md)。

## 9. 结果与本机文件交接

首版 `send()` 仅接收纯文本输入；Agent 通过内置文件工具直接访问 `workspaceRoot`、`outputDir`（若配置）与只读 `domainKnowledgeDir`，不设计附件上传 API、`attachmentId` 或二进制流仓库。后续文档引用输入见 [DeepSeek PDF 和 Word 聊天附件](2026-12-02-deepseek-document-attachments-design.md)。

最终回合结果统一收敛为 `RunResult`：

```ts
export interface ArtifactFileRef {
  path: string;
  name: string;
  mimeType?: string;
}

export interface RunResult {
  runId: string;
  status: "completed" | "failed" | "cancelled" | "interrupted";
  text: string;
  data?: unknown;
  files: ArtifactFileRef[];
  referenceFiles: string[];
  error?: {
    code: AgentErrorCode;
    message: string;
  };
}
```

`submit_result` 内部工具与终态合并规则：

1. **工具契约**：Runtime 内置注册 `submit_result` 工具，模型可见入参为 `{ data?: unknown; files?: Array<{ path: string; name?: string; mimeType?: string }> }`。纯问答或代码直接修改类任务若无结构化 JSON 或特定交付文件，无需调用该工具（此时 `data` 为 `undefined`、`files` 为 `[]`）。禁止扫描自然语言回复中的路径字符串猜测产物，普通 `Edit` / `Write` 过的文件也不自动列入 `files`。
2. **本机校验与路径归一化**：Runtime 拦截 `submit_result` 调用并绑定当前真实 `runId`（模型不可传入或伪造 `runId`）：
   - `data` 必须可通过 JSON 序列化校验；
   - `files` 中每项 `path`（若为相对路径则相对于 `workspaceRoot` 解析）必须存在、为常规文件（非目录），且其字面路径与 `realpath` 均位于 `realpath(workspaceRoot)` 或 `realpath(outputDir)` 之内，禁止符号链接越界引用外部系统文件；`name` 缺省取文件 `basename`。
   - 校验通过后经 Runtime 类型化内部事件记录为本轮候选成果，宿主不从 `tool.completed` 的预览文本中反解 JSON。
3. **同轮自愈与失败锁定状态机**（消除工具报错与最终文案的歧义）：
   - 普通工具（如 `Bash`、`Edit`）在执行过程中报错但随后被 Agent 修正并正常完成任务的，原失败保留在 `tool.completed` 事件历史中，最终 `RunResult.status` 仍可为 `"completed"`。
   - 若 `submit_result` 校验不通过，Runtime 向模型返回 `is_error: true` 及明确字段级原因，允许模型在同一 Run 内生成缺失文件或修正路径后再次调用 `submit_result`；同一 Run 内后续校验通过时，以最近通过的提交记录成果。
   - 若本轮曾经调用过 `submit_result` 发生基础 JSON 或文件校验失败，且直到模型结束回合都**没有任何后续校验通过的 `submit_result`**，Runtime 在回合收敛时强制将该轮终态置为 `status: "failed"`、`error.code: "invalid_result_submission"`（保留模型输出的 `text` 供排障，但绝不让一段自然语言成功回复掩盖成果提交失败）。
4. **行业资料依据记录（`referenceFiles`）**：记录本轮任务期间 Agent 通过 `Read` 工具实际读取过的 `domainKnowledgeDir` 内 Markdown 文件真实绝对路径（按读取顺序去重），自动预载的入口文档单独体现在 `context.domain_knowledge.entryFiles` 中，避免闲聊或未命中任务出现假阳性引用。
5. **业务校验职责分离**：本机会话可用 `SessionOptions.validateSubmittedResult` 在 `submit_result` 工具调用期间校验业务结构并返回具体错误。业务拒绝时清除本轮旧成果，允许 Agent 修正重提或回复取消。业务拒绝不触发基础校验的失败锁定。宿主仍以成功终态和实际返回的成果为准，负责项目版本及原子保存。

## 10. 业务适配与首版范围汇总

行业专家与研发辅助能力在首版通过 `instructions`、`domainKnowledgeDir` 与 8 个受控内置工具组合实现，不迁入多角色团队编排（ADE Teams）。行业 Markdown 是供 Agent 查阅的领域规范与接口事实，不要求改写为特定 Skill 包格式。

| 维度 | 首版纳入范围 | 首版明确排除 |
|---|---|---|
| 宿主与平台 | Linux x64 部署目标及 Windows x64、macOS arm64 开发联调，Electron / Node.js 主进程、本机 SDK（CJS/ESM）与单文件 Runtime | 独立 Web 后端、浏览器端运行、Kotlin / C# 等多语言 SDK |
| 进程模型 | 按会话按需启动的独占 app-server 子进程、fd 3 存活管道与进程树强回收 | 多会话共享进程池、全局并发队列、SSH 远程执行、Runner 守护服务 |
| 模型接入 | DeepSeek Anthropic Messages 兼容 HTTP / SSE、API Key 内存注入、非 thinking 模式、显式窗口预算 | ACP 模型隧道、LBS 登录鉴权、OpenAI 方言转换、隐式小模型旁路请求、跨服务商自动降级 |
| 工具与权限 | Read / Glob / Grep / Edit / Write / Bash / AskUserQuestion / submit_result；工作区内编辑放行、命令与越界单次审批 | 后台任务续跑、子代理编排、Skills / MCP 外部配置与市场、自定义权限规则管理、系统级容器沙箱 |
| 行业知识 | 本机只读 Markdown 目录、每轮任务级刷新、8KiB/16KiB 预算与 realpath 防越界校验 | 向量数据库、远端知识库服务（LBS）、文档上传解析后台、文件系统实时监听 |
| 状态与产物 | 实时类型化事件流、内存 SessionState、免会话 JSONL 持久化、submit_result JSON 与本机文件路径交接 | SDK 聊天历史数据库、事件游标回放、崩溃断点续跑、附件/产物版本仓库、Git diff 审查面板 |

## 11. 实施任务与依赖

以下为实施依赖与验收归属。当前已有本机实现，不将本机通过视为任务所列目标机验收完成，也不将排除项列为前置条件：

| 任务 | 前置依赖 | 具体实施内容 | 交付物与对应验收项 |
|---|---|---|---|
| T01 目标环境基线与最小构建闭包 | 无 | 确认客户 Linux 发行版、CPU 指令集（AVX2 支持度）、glibc、ELF 验签/挂载策略及 Electron 版本；基于 LAC main 稳定提交 dc5c452e9 提取 Runtime 源码闭包、AppServerClient 与 Linux 进程树模块；完成 bun-linux-x64-baseline（或目标架构）单文件构建、同级静态 rg 寻址、免会话 JSONL 持久化与 8 工具白名单裁剪 | 可在目标 Linux 独立启动并完成 initialize / thread/start 的精简 Runtime 与单包工程骨架；对应 A01、A02、A11 |
| T02 DeepSeek 直连净化与行业资料引擎 | T01 | 在 thread/start 接入内存级 ModelConfig、domainKnowledgeDir 与 outputDir；剥离 claude.ts 顶层 session_id 与 ACP 隧道，关闭 thinking / 实验 beta / 非流式隐式回退，补齐 SSE message_stop 强校验与超时看门狗对齐；在 TurnRunner 实现每轮首次请求前目录受限扫描、8KiB/16KiB 预算注入、context 事件及 realpath 只读权限守卫 | 通过 Node 探针跑通目标 DeepSeek 流式工具闭环、压缩及行业资料查阅与安全拦截；对应 A03、A04、A13、A14、A15 |
| T03 SessionOwner 与交互生命周期 | T01、T02 | 编写单会话独占 SessionOwner，实现 createAgentSession、send、getState、respond（含回执状态区分）、两阶段 cancel 与 single-flight dispose；完成工作区内编辑放行与命令/越界单次审批映射；验证精简 gracefulShutdown、存活管道与前台命令进程树无残留回收 | 完整的 TypeScript SDK（CJS/ESM 双导出）、状态机与进程回收测试；对应 A05、A06、A07、A08、A10 |
| T04 结构化结果与本机文件交接 | T03 | 在 Runtime 实现 submit_result 内部工具、JSON 可序列化校验、workspaceRoot / outputDir 归属与 realpath 存在性校验、同轮重试覆盖及失败降级状态机；汇总唯一 RunResult 与实际 Read 行业文档列表 referenceFiles | 结构化结果与文件产物完整闭环及正反例测试；对应 A09、A13 |
| T05 Electron 联调示例与目标机验收 | T03、T04 | 编写最小 Electron 主进程持有 + 渲染层 IPC 往返、窗口重载恢复与应用退出回收示例；配置 app.asar 外 Runtime 与静态 rg 资源路径，在客户目标 Linux 与真实 DeepSeek 端点完成全清单实测留证 | 可交付的 SDK 包、目标 Linux Runtime 与 rg 制品、接入说明及目标机验收记录；对应 A12 及全部验收项复核 |

## 12. 首版验收清单

以下为完整产品验收条件。已有本机证据列于复核记录；包含目标环境或尚未覆盖条件的条目保持未勾选，不以局部测试替代整项验收。

- [ ] A01：在客户实际 Linux 发行版、CPU 指令集、glibc 与 Electron / Node.js 版本下正常运行；`app.asar` 外同级放置的 Runtime 与静态 `rg` 可直接执行，兼容 `noexec` 用户目录与系统 ELF 校验策略，不依赖开发机 `PATH`、本地 LAC 或额外安装 Node.js / Bun。
- [ ] A02：基于 LAC `main` 稳定提交提取；发布为单一 SDK 包（同时支持 CJS 与 ESM 导入）并保持单一协议 schema 来源；未迁入 VSCode、Webview、Runner、LoomX 及多语言生成器，Runtime 编译闭包保留原因与硬关闭入口有明确记录。
- [ ] A03：`ModelConfig` 由主进程经本地 RPC 管道内存注入，不写入子进程环境变量，不依赖 Loom 登录、ACP 或 LBS，不受宿主个人环境变量或 `~/.claude` / `~/.loom` 干扰；API Key 不出现在工具 schema、事件流或诊断文本中。
- [ ] A04：在目标 DeepSeek 端点实测通过流式回复、单轮多工具配对回填、多轮对话与上下文压缩。请求按第 3 节关闭 thinking，省略顶层非标 `session_id`，`maxContextTokens` / `maxOutputTokens` 生效。SSE 严格以 `message_stop` 判定完成，生成首个块后半途断流能明确报错且不静默回退重复请求，鉴权 / 限流 / 超时错误码准确，token 用量不重复累加。
- [ ] A05：`sessionId`、`runId`、`messageId`、`toolUseId` 与 `interactionId` 全程一致；每条已接纳 Run（含资料预载失败或进程崩溃）有且仅有一次 `run.completed` 终态，不合成假成功帧；终态事件载荷与 `getState().lastResult` 一致。
- [ ] A06：`AskUserQuestion` 提问与命令 / 越界文件审批经宿主界面回填后继续执行；未知、重复或已撤销 `interactionId` 调用 `respond()` 返回明确的 `not_found | duplicate | expired` 回执；等待交互期间拒绝新 `send()`，渲染层重载不自动放行待决请求。
- [ ] A07：`Bash` 工具 schema 不含 `run_in_background`，超时自动转后台与消息转向后台化均已关闭；`Agent`、`Task*`、`Skill`、`Web*` 等非白名单工具及内置扩展、MCP、旁路 Haiku 分类请求均不可达。
- [ ] A08：`cancel()` 准确区分窗口内收敛（`confirmed: true` + `cancelled` 终态）与超时未收敛（`confirmed: false`，进程保持受控存活供宿主调用 `dispose()`）；启动期关闭、并发重复 `dispose()`、主进程正常退出及 `SIGKILL` 崩溃（`fd 3` 存活管道生效）均能彻底回收 Runtime 与在途前台 `Bash` 子进程树，零孤儿进程残留。
- [ ] A09：`RunResult` 准确交付最终助手文本、`submit_result` 提交的合法 JSON 与真实存在的常规文件引用；模型无法伪造 `runId`；支持同轮修正重试，且未解决的 `submit_result` 校验失败在回合结束时强制置为 `failed`（`invalid_result_submission`）；不存在文件、目录、越界路径或指向允许根目录外的符号链接均被拒绝，含空格与中文路径正常可用，不从自然语言猜路径。
- [ ] A10：Electron 主进程持有 SDK 与凭证；渲染层刷新或重开可通过宿主历史加 `getState()` 恢复在途状态；`onEvent` 回调抛错不影响 Agent 执行与终态收敛；`configDir` 下不产生持久 `.jsonl` 会话聊天转录文件。
- [ ] A11：工具池严格限定为 `Read`、`Glob`、`Grep`、`Edit`、`Write`、`Bash`、`AskUserQuestion`、`submit_result` 共 8 个工具；`workspaceRoot`（及可选 `outputDir`）内文件编辑自动放行，所有 `Bash` 命令与外部路径访问必经单次审批。
- [ ] A12：打包示例中 Runtime 与 `rg` 位于 `app.asar` 外且具备可执行权限；SDK 与 Runtime 启动时校验协议版本匹配；资源缺失、不可执行或版本失配时 `createAgentSession` 以明确 `AgentErrorCode` 拒绝并清理句柄。
- [ ] A13：使用含虚构专有术语、私有接口格式与验收规则的行业 Markdown 用例实测，证明 Agent 在规划前主动检索阅读、按约定实施并自检；`context.domain_knowledge.entryFiles` 与 `RunResult.referenceFiles` 准确区分自动预载入口与本轮 `Read` 实际查阅文件。
- [ ] A14：`domainKnowledgeDir` 位于 `workspaceRoot` 之外时，`Read` / `Glob` / `Grep` 免弹窗只读可用，但 `Edit` / `Write` 直接拒绝且不污染工作目录提示词；目录内指向外部的符号链接在预载与工具读取时均被拦截；外部修改 Markdown 后下一轮任务自动生效，上下文压缩后仍可按需重读。
- [ ] A15：覆盖未配置 `domainKnowledgeDir`、启动时路径缺失、运行中变为不可读、空目录、超深/海量文件目录、超 8KiB 入口文档及检索无匹配等边界；单次扫描深度、条目数与 8KiB / 16KiB 预算受控且截断标记清晰；恶意编写的越权指令型 Markdown 不能覆盖系统安全约束或工具权限。

## 13. 验证与交付要求

测试与验证聚焦首版已启用链路：公开类型与协议契约单测、可控本地 HTTP / SSE 桩服务故障注入测试（覆盖半途无 `message_stop` 断流、401/429/400/超时）、真实 Linux Runtime 进程生命周期与进程树清理集成测试，以及客户目标 Linux + Electron + 目标 DeepSeek 端点的端到端联调验收。不引入 LAC 的三 GUI 宿主矩阵与跨平台发布流水线。

非平凡行为改造先构造可复现的失败用例或反证测试（如未收到 `message_stop` 假成功、符号链接越界读取、二次脱组子进程残留），再实施修复并保留回归断言。关键长命令与实机联调保存完整 `stdout`、`stderr`、真实退出码与日志路径。未取得客户真实 DeepSeek 部署地址、凭证、额度或目标 Linux 机器前，相关条目必须如实标记为“未验证”，禁止用开发机 macOS 测试或本地 mock 通过替代目标环境验收。

开发仓保留源码与示例。业务 tgz 交付压缩 SDK、公开类型声明、文档及三个平台的 Runtime 和 ripgrep。交付检查拦截源码目录、独立 source map 和本项目的构建机路径。打包时从 tgz 提取 ELF、PE 和 Mach-O，逐个验证 Bun 模块区不存在内嵌 source map，无法识别模块区时拒绝交付。macOS Bun 原始二进制中的固定上游 CI 诊断路径按精确规则校验，ripgrep 保持与上游官方二进制的固定摘要一致。目标环境验收与 SDK 自测分别记录。
