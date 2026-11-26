# Loom Agent SDK 0.4.9 开发与对接文档

`@loom/agent-sdk` 面向 Electron 主进程与 Node.js（>= 20.0.0）宿主。宿主通过公开 API 持有会话，Runtime 可运行在宿主或已启动的本机 Linux Docker 容器内。SDK 支持 Anthropic Messages 兼容端点、受控工具与按需启用的只读技能、历史查询和多账户隔离。

本文档是接入总览与快速入口，技术规范分为 12 个专题。公开 TypeScript 接口以包内 `dist/esm/index.d.ts`（或 `dist/cjs/index.d.ts`）为准。

## 1. 整体架构与阅读导航

下图展示宿主模式。容器的挂载、代理网络和会话接线见 [12 Docker 工作区接入](integration/12-docker-workspaces.md)。

```mermaid
flowchart LR
  Renderer["渲染层 UI / Webview"] <-->|"宿主自有 IPC"| Main["Electron 主进程 / Node.js"]
  Main <-->|"公开 API 与事件流"| SDK["@loom/agent-sdk (会话控制 / 托管器 / 历史查询 / 技能枚举)"]
  SDK <-->|"私有 NDJSON JSON-RPC v1 + 存活守卫"| Runtime["独占本机 Runtime (loom-runtime)"]
  SDK -.->|"免 Runtime 只读历史查询"| Journal["本机持久化会话日志 (~/.loom)"]
  SDK -.->|"免 Runtime 本地技能枚举 (listSkills)"| FS
  Runtime <-->|"持锁写入、删除与跨进程恢复"| Journal
  Runtime <-->|"Anthropic Messages HTTP / SSE"| Model["兼容模型端点 (如 DeepSeek)"]
  Runtime <-->|"受控文件 / 检索 / 命令 / Skill 工具 + 静态 rg"| FS["本机工作区 / 产物目录 / 只读行业资料与技能目录"]
```

### 核心标识符速览

| 标识符 | 作用域与生成方 | 用途 |
|---|---|---|
| sessionId | 会话级，可由宿主指定合规标识或由 SDK 生成 | 标识逻辑会话。持久化模式下与 userId 一起确定日志、历史读取和删除的归属 |
| sessionInstanceId | 每次打开会话时由 SDK 生成 | 对齐快照与事件，区分同一 sessionId 的不同实例 |
| runId | 轮次级，由 SDK 生成 | 关联 run.state、流式消息、工具与 run.completed，同时作为该轮用户消息的 messageId |
| messageId | 消息级，用户消息复用 runId，助手回复按文本块分配 | 关联同一条消息的 message.delta、message.completed、message.discarded 与持久化历史消息 |
| toolUseId | 工具调用级，由模型工具块生成 | 在并行或连续调用多个工具时唯一标识单个工具卡片与进度 |
| interactionId | 交互级，由 Runtime 请求生成 | 唯一标识一次审批或提问卡片，调用 session.respond() 时原样回填 |

### 按模块查阅完整文档

| 模块 | 文档 | 核心覆盖范围 |
|---|---|---|
| 01 架构与交付 | [架构、平台与交付打包](integration/01-overview-and-architecture.md) | 进程边界、责任矩阵、三平台交付物、安装包校验、external 与 asarUnpack、寻址规则 |
| 02 初始化与配置 | [初始化、配置项与环境隔离](integration/02-initialization-and-configuration.md) | createAgentSession 启动流、SessionOptions（含 skillsDirs）、ModelConfig、请求净化与子进程环境隔离 |
| 03 状态与生命周期 | [会话生命周期、状态机与进程回收](integration/03-lifecycle-and-state-machine.md) | 单会话托管、closing 过渡态、RunPhase 细粒度阶段、send/run(含 AbortSignal)/subscribe/getState/cancel/dispose 与崩溃自保 |
| 04 输入与结果 | [输入规范、结构化输出与成果交接](integration/04-inputs-outputs-and-results.md) | send 与 run 的输入约束（含显式 skill 触发与 AbortSignal）、RunResult（含 invokedSkills、usage、persistenceError）与 submit_result 校验自愈 |
| 05 事件与消息格式 | [事件流、消息格式与流式协议](integration/05-events-and-message-formats.md) | 20 种事件（含全周期压缩、阶段推进、流式撤回、结构化重试与持久化锁状态）、轮次时序和快照与实时事件的衔接 |
| 06 工具与权限 | [内置工具参考与权限安全模型](integration/06-tools-and-permissions.md) | 8 个基础工具与受控 Skill 工具、default 与 bypassPermissions 权限矩阵及路径守卫 |
| 07 提问与审批 | [人机交互：提问与审批回填](integration/07-interactions-and-human-in-the-loop.md) | PendingInteraction、QuestionItem ID 归一化、respond 回执状态机与撤销 |
| 08 行业资料与本地技能 | [本机行业资料与受控本地技能集成](integration/08-domain-knowledge.md) | domainKnowledgeDir 扫描、8KiB/16KiB 预算、只读守卫、referenceFiles 与 skillsDirs / listSkills 完整公开契约 |
| 09 错误与排错 | [错误码参考、诊断与排错指南](integration/09-errors-and-troubleshooting.md) | 22 个 AgentErrorCode 分组速查、isRetryableErrorCode、错误双通道、凭证与 stderrTail 脱敏与常见故障排查 |
| 10 Electron 与验收 | [Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md) | 主进程/Preload 安全接线、历史与多账户 IPC 通道、渲染层恢复与上线验收清单 |
| 11 历史与账户隔离 | [会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) | listSessions、getSessionMessages 游标分页、resume_only、userId 隔离与实时流合并 |
| 12 Docker 工作区 | [Docker 工作区接入](integration/12-docker-workspaces.md) | Linux x64 Bridge、挂载和版本预检、容器会话与历史、宿主代理、产物映射、Electron/TB3 接入与回退 |

### 按角色推荐阅读路径

- **首次接入聊天、历史列表与续聊**：本页快速开始 → [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) → [02 初始化与配置](integration/02-initialization-and-configuration.md) → [05 事件与消息格式](integration/05-events-and-message-formats.md)
- **前端渲染与人机交互**：[05 事件与消息格式](integration/05-events-and-message-formats.md) → [03 会话生命周期与状态机](integration/03-lifecycle-and-state-machine.md) → [07 人机交互：提问与审批回填](integration/07-interactions-and-human-in-the-loop.md) → [04 输入与结果](integration/04-inputs-outputs-and-results.md)
- **安全与权限评审**：[06 内置工具参考与权限安全模型](integration/06-tools-and-permissions.md) → [08 本机行业资料目录集成](integration/08-domain-knowledge.md) → [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) → [10 Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md)
- **桌面工程打包与运维排错**：[01 架构、平台与交付打包](integration/01-overview-and-architecture.md) → [09 错误码参考与排错指南](integration/09-errors-and-troubleshooting.md) → [10 Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md)
- **容器内编译与仿真**：[12 Docker 工作区接入](integration/12-docker-workspaces.md) → [10 Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md)

## 2. 交付文件与导入方式

| 交付文件 | 用途 |
|---|---|
| loom-agent-sdk-0.4.9.tgz | 自包含 npm 包，含 ESM/CJS 入口、公开类型声明、三平台 Runtime 和 ripgrep，以及 Linux x64 Bridge |
| INTEGRATION.md | 本入口文档（对应源码仓 docs/integration.md） |
| integration/ | 12 份按模块拆分的完整专题文档目录 |
| SHA256SUMS | 当前 tgz 的 SHA-256 校验摘要 |

1. 校验并本地安装：`sha256sum -c SHA256SUMS`（macOS 用 `shasum -a 256 -c SHA256SUMS`），确认后执行 `npm install ./loom-agent-sdk-0.4.9.tgz`。三平台明细、Windows PowerShell 校验与完整打包规则见 [01 架构、平台与交付打包](integration/01-overview-and-architecture.md#3-交付物与平台矩阵)。
2. 导入公开 API：

```ts
import {
  createAgentSession,
  resumeAgentSession,
  createSessionManager,
  checkDockerWorkspace,
  getContainerMountSpecs,
  listSessions,
  getSessionMessages,
  hasPersistedSession,
  deletePersistedSession,
  listSkills,
  AgentSdkError,
  isRetryableErrorCode,
  APP_SERVER_PROTOCOL_VERSION,
} from '@loom/agent-sdk'
```

```js
const {
  createAgentSession,
  resumeAgentSession,
  createSessionManager,
  checkDockerWorkspace,
  getContainerMountSpecs,
  listSessions,
  getSessionMessages,
  hasPersistedSession,
  deletePersistedSession,
  listSkills,
  AgentSdkError,
  isRetryableErrorCode,
  APP_SERVER_PROTOCOL_VERSION,
} = require('@loom/agent-sdk')
```

3. Electron 工程接入两条必配规则：二次打包器必须将 `@loom/agent-sdk` 设为 `external`，`electron-builder` 必须配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]`；详见 [01 § 4.3](integration/01-overview-and-architecture.md#43-二次打包与-electron-asar-配置)。

## 3. 5 分钟快速开始

以下 Node.js / Electron 主进程示例使用宿主模式，演示启动会话、发送消息、接收流式与交互事件和退出回收。容器示例见 [12 Docker 工作区接入](integration/12-docker-workspaces.md)。

```ts
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createAgentSession, type AgentEvent, type AgentSession } from '@loom/agent-sdk'

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

async function main() {
  // 演示目录准备；生产环境应校验用户选中的真实目录而非隐式新建
  const workspaceRoot = join(process.cwd(), 'agent-workspace')
  mkdirSync(workspaceRoot, { recursive: true })

  let session: AgentSession | undefined

  function onEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'message.delta':
        process.stdout.write(event.delta)
        break
      case 'message.completed':
        // 生产渲染层必须以 message.completed.text 覆盖同一 messageId，不能仅靠累加 delta
        process.stdout.write('\n')
        break
      case 'interaction.requested':
        // 生产环境应将交互卡片送交前端 UI，由用户决定后调用 session.respond()
        if (event.interaction.kind === 'approval') {
          void session
            ?.respond({
              interactionId: event.interaction.interactionId,
              kind: 'approval',
              decision: 'deny',
              reason: 'Quickstart denies unreviewed interactive tools by default',
            })
            .catch((err) => console.error('respond error:', err))
        } else {
          const answers = Object.fromEntries(
            event.interaction.questions.map((q) => [q.id, q.options?.[0]?.label ?? 'default']),
          )
          void session
            ?.respond({ interactionId: event.interaction.interactionId, kind: 'question', answers })
            .catch((err) => console.error('respond error:', err))
        }
        break
      case 'session.state':
        if (event.state === 'unavailable') {
          console.error('Session unavailable:', event.error)
        }
        break
    }
  }

  session = await createAgentSession({
    workspaceRoot,
    outputDir: join(workspaceRoot, 'output'),
    model: {
      protocol: 'anthropic-messages',
      baseUrl: requiredEnv('AGENT_MODEL_BASE_URL'),
      model: requiredEnv('AGENT_MODEL_NAME'),
      apiKey: requiredEnv('AGENT_MODEL_API_KEY'),
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
    },
    instructions: '按用户要求完成任务；需要结构化交付时使用 submit_result。',
    onEvent,
  })

  try {
    const result = await session.run({ text: '说明当前工作目录中的项目结构。' })
    console.log('Run finished:', result.status, result.runId)
    if (result.error) console.error('Run error:', result.error.code, result.error.message)
  } finally {
    await session.dispose()
  }
}

main().catch((err: unknown) => {
  console.error('Quickstart failed:', err)
  process.exitCode = 1
})
```

### 3.1 历史会话查询与续聊速览

只读列表和聊天历史可直接查询。需要继续对话时，用模型配置启动 Runtime，并在同一次调用取得恢复后的历史首页。完整分页和账户隔离见 [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md)。

```ts
import {
  getSessionMessages,
  listSessions,
  resumeAgentSession,
  type ModelConfig,
  type SessionOptions,
} from '@loom/agent-sdk'

export async function resumeLatestForAlice(
  model: ModelConfig,
  onEvent: SessionOptions['onEvent'],
): Promise<void> {
  // 1. 拉取当前账户侧边栏最近 20 个会话（可选传 userId 隔离多账户）
  const { sessions } = await listSessions({ limit: 20, userId: 'alice' })
  const latest = sessions[0]
  if (!latest) return

  const { session, turns, nextCursor } = await resumeAgentSession({
    workspaceRoot: latest.workspaceRoot,
    sessionId: latest.sessionId,
    userId: 'alice',
    model,
    onEvent,
  })
  try {
    console.log('Loaded turns:', turns.length)
    if (nextCursor) {
      const older = await getSessionMessages({ sessionId: latest.sessionId, userId: 'alice', before: nextCursor })
      console.log('Older turns:', older.turns.length)
    }
    const result = await session.run({ text: '继续上一次的排查进度。' })
    console.log('Run finished:', result.status)
  } finally {
    await session.dispose()
  }
}
```

> 注意：`createAgentSession()` 成功返回仅表示本地目录校验、Runtime 进程启动、`v1` 协议握手与初始化完成，不代表远端模型鉴权已通过。鉴权（`model_auth_error`）、限流（`model_rate_limited`）或网络超时（`model_timeout`）将在首个 Run 的 `run.completed.result.error` 与 `session.run()` 返回的 `result.error` 中报告。

## 4. 核心契约速览

| 维度 | 核心规则 |
|---|---|
| 公开操作 | createAgentSession、resumeAgentSession、createSessionManager、历史管理 API、listSkills 与 isRetryableErrorCode，现有会话支持 send、run（可选 AbortSignal）、subscribe、getState、respond、cancel、dispose |
| 会话并发 | 同一账户空间内同一 sessionId 由 OS 排他锁跨进程保护。单会话同一时刻仅允许一个在途轮次 |
| 凭证隔离 | apiKey 仅通过本地管道注入 Runtime 内存，绝不写入子进程环境变量、事件流、日志或诊断正文；严禁向渲染层下发原始密钥 |
| 工具范围 | 8 个固定基础工具（Read、Glob、Grep、Edit、Write、Bash[Windows 暂禁用]、AskUserQuestion、submit_result）+ 显式配置 skillsDirs 时按需开放只读 Skill 工具 |
| 权限策略 | 默认 permissionMode 为 default（workspaceRoot 与 outputDir 读写自动放行，目录外访问与 Bash 单次审批）；支持创建时配置 bypassPermissions 免审批模式；无论何种模式均保持 ~/.loom 内部状态保护、domainKnowledgeDir 与 skillsDirs 严格只读、.git 等 safetyCheck 敏感路径审批、AskUserQuestion 交互及 POSIX root 无 IS_SANDBOX=1 自动降级，不支持永久规则编辑 |
| 上下文与持久化 | 默认 persistence 为 create_or_resume，支持 resume_only 与 disabled；支持可选 userId 按 users/{accountKey}/ 目录树隔离存档与锁并共享 runtime 配置 |
| 唯一终态 | 每条已接纳轮次触发一次 run.completed，run() 返回同一轮的 RunResult |
