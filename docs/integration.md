# Loom Agent SDK 0.1.0 开发与对接文档

`@loom/agent-sdk` 是面向 Electron 主进程与 Node.js（>= 20.0.0）宿主的本机 Agent SDK。宿主通过公开 API 创建并持有会话，SDK 为每个会话启动独占的本机 Runtime 子进程，由 Runtime 直连 Anthropic Messages 兼容模型端点并执行受控工具；同时提供免 Runtime 的只读历史会话管理与可选多账户隔离能力。

本文档是接入总览与快速入口，完整技术规范已按专题拆分为 11 份独立文档。公开 TypeScript 接口以包内 `dist/esm/index.d.ts`（或 `dist/cjs/index.d.ts`）为准。

## 1. 整体架构与阅读导航

```mermaid
flowchart LR
  Renderer["渲染层 UI / Webview"] <-->|"宿主自有 IPC"| Main["Electron 主进程 / Node.js"]
  Main <-->|"公开 API 与事件流"| SDK["@loom/agent-sdk (SessionOwner)"]
  SDK <-->|"私有 NDJSON JSON-RPC + 存活管道"| Runtime["独占本机 Runtime (loom-runtime)"]
  Runtime <-->|"Anthropic Messages HTTP / SSE"| Model["兼容模型端点 (如 DeepSeek)"]
  Runtime <-->|"受控 8 工具白名单 + rg"| FS["本机工作区 / 产物目录 / 只读行业资料"]
```

### 核心概念与五类标识符速览

| 标识符 | 作用域与生成方 | 用途 |
|---|---|---|
| sessionId | 会话级，可由宿主指定合规标识或由 SDK 生成 | 标识独占会话与所有事件归属；持久化模式下作为跨进程日志、历史读取与删除的主键 |
| runId | 任务级，每次 send() 接纳时由 SDK 生成 | 标识单次在途任务，用于关联 run.state、流式消息、工具与 run.completed；同时作为持久化用户消息的 messageId |
| messageId | 消息块级，按 Turn 与文本块分配 | 关联同一条助手回复块的 message.delta、message.completed 与持久化历史消息 |
| toolUseId | 工具调用级，由模型工具块生成 | 在并行或连续调用多个工具时唯一标识单个工具卡片与进度 |
| interactionId | 交互级，由 Runtime 请求生成 | 唯一标识一次审批或提问卡片，调用 session.respond() 时原样回填 |

### 按模块查阅完整文档

| 模块 | 文档 | 核心覆盖范围 |
|---|---|---|
| 01 架构与交付 | [架构、平台与交付打包](integration/01-overview-and-architecture.md) | 进程边界、责任矩阵、三平台交付物、安装包校验、external 与 asarUnpack、寻址规则 |
| 02 初始化与配置 | [初始化、配置项与环境隔离](integration/02-initialization-and-configuration.md) | createAgentSession 启动流、SessionOptions、ModelConfig、请求净化与子进程环境隔离 |
| 03 状态与生命周期 | [会话生命周期、状态机与进程回收](integration/03-lifecycle-and-state-machine.md) | SessionLifecycle、RunStatus、send/getState/cancel/dispose 与崩溃自保 |
| 04 输入与结果 | [输入规范、结构化输出与成果交接](integration/04-inputs-outputs-and-results.md) | send 输入约束、RunResult 契约、submit_result 校验与同轮自愈状态机 |
| 05 事件与消息格式 | [事件流、消息格式与流式协议](integration/05-events-and-message-formats.md) | 14 事件速查矩阵、Run 时序、含历史水合的前端归并器参考与全量 Schema |
| 06 工具与权限 | [内置工具参考与权限安全模型](integration/06-tools-and-permissions.md) | 8 个内置工具入参/可见输出边界与 UI 映射、default 与 bypassPermissions 权限矩阵及路径守卫 |
| 07 提问与审批 | [人机交互：提问与审批回填](integration/07-interactions-and-human-in-the-loop.md) | PendingInteraction、QuestionItem ID 归一化、respond 回执状态机与撤销 |
| 08 行业资料 | [本机行业资料目录集成](integration/08-domain-knowledge.md) | domainKnowledgeDir 扫描、8KiB/16KiB 预算、只读守卫与 referenceFiles |
| 09 错误与排错 | [错误码参考、诊断与排错指南](integration/09-errors-and-troubleshooting.md) | 17 个 AgentErrorCode 分组速查、错误双通道、凭证脱敏与常见故障排查 |
| 10 Electron 与验收 | [Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md) | 主进程/Preload 安全接线、历史与多账户 IPC 通道、渲染层恢复与上线验收清单 |
| 11 历史与账户隔离 | [会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) | listSessions、getSessionMessages 游标分页、resume_only、userId 隔离与实时流合并 |

### 按角色推荐阅读路径

- **首次接入聊天、历史列表与续聊**：本页快速开始 → [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) → [02 初始化与配置](integration/02-initialization-and-configuration.md) → [05 事件与消息格式](integration/05-events-and-message-formats.md)
- **前端渲染与人机交互**：[05 事件与消息格式](integration/05-events-and-message-formats.md) → [03 会话生命周期与状态机](integration/03-lifecycle-and-state-machine.md) → [07 人机交互：提问与审批回填](integration/07-interactions-and-human-in-the-loop.md) → [04 输入与结果](integration/04-inputs-outputs-and-results.md)
- **安全与权限评审**：[06 内置工具参考与权限安全模型](integration/06-tools-and-permissions.md) → [08 本机行业资料目录集成](integration/08-domain-knowledge.md) → [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md) → [10 Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md)
- **桌面工程打包与运维排错**：[01 架构、平台与交付打包](integration/01-overview-and-architecture.md) → [09 错误码参考与排错指南](integration/09-errors-and-troubleshooting.md) → [10 Electron IPC 接线与目标环境验收](integration/10-electron-ipc-and-deployment.md)

## 2. 交付文件与导入方式

| 交付文件 | 用途 |
|---|---|
| loom-agent-sdk-0.1.0.tgz | 自包含 npm 包，含 ESM/CJS 入口、公开类型声明及三平台 Runtime 与 ripgrep |
| INTEGRATION.md | 本入口文档（对应源码仓 docs/integration.md） |
| integration/ | 11 份按模块拆分的完整专题文档目录 |
| SHA256SUMS | 当前 tgz 的 SHA-256 校验摘要 |

1. 校验并本地安装：`sha256sum -c SHA256SUMS`（macOS 用 `shasum -a 256 -c SHA256SUMS`），确认后执行 `npm install ./loom-agent-sdk-0.1.0.tgz`。三平台明细、Windows PowerShell 校验与完整打包规则见 [01 架构、平台与交付打包](integration/01-overview-and-architecture.md#3-交付物与平台矩阵)。
2. 导入公开 API：

```ts
import {
  createAgentSession,
  listSessions,
  getSessionMessages,
  hasPersistedSession,
  deletePersistedSession,
  AgentSdkError,
  APP_SERVER_PROTOCOL_VERSION,
} from '@loom/agent-sdk'
```

```js
const {
  createAgentSession,
  listSessions,
  getSessionMessages,
  hasPersistedSession,
  deletePersistedSession,
  AgentSdkError,
  APP_SERVER_PROTOCOL_VERSION,
} = require('@loom/agent-sdk')
```

3. Electron 工程接入两条必配规则：二次打包器必须将 `@loom/agent-sdk` 设为 `external`，`electron-builder` 必须配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]`；详见 [01 § 4.3](integration/01-overview-and-architecture.md#43-二次打包与-electron-asar-配置)。

## 3. 5 分钟快速开始

以下 Node.js / Electron 主进程示例演示「启动会话 → 发送消息 → 接收流式与交互事件 → 正常退出回收」最小闭环：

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
  let resolveRun!: () => void
  const runDone = new Promise<void>((resolve) => {
    resolveRun = resolve
  })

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
          resolveRun()
        }
        break
      case 'run.completed':
        console.log('Run finished:', event.result.status, event.result.runId)
        if (event.result.error) {
          console.error('Run error:', event.result.error.code, event.result.error.message)
        }
        resolveRun()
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
    const { runId } = await session.send({ text: '说明当前工作目录中的项目结构。' })
    console.log('Accepted run:', runId)
    await runDone
  } finally {
    await session.dispose()
  }
}

void main()
```

### 3.1 历史会话查询与续聊速览

无需启动 Runtime 或传入模型配置，即可按需拉取历史列表与聊天轮次并恢复会话（完整分页、隔离与合并细节见 [11 会话历史、恢复与多账户隔离](integration/11-session-history-and-isolation.md)）：

```ts
import {
  createAgentSession,
  getSessionMessages,
  listSessions,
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

  // 2. 分页读取最近 20 轮聊天（仅当 nextCursor !== null 时将其传给 before 加载更早轮次）
  const page = await getSessionMessages({
    sessionId: latest.sessionId,
    userId: 'alice',
    limitTurns: 20,
  })
  const olderPage = page.nextCursor
    ? await getSessionMessages({
        sessionId: latest.sessionId,
        userId: 'alice',
        before: page.nextCursor,
        limitTurns: 20,
      })
    : null
  console.log('Loaded turns:', page.turns.length, 'older:', olderPage?.turns.length ?? 0)

  // 3. 强制从既有历史恢复并续聊（persistence: 'resume_only'）
  const resumed = await createAgentSession({
    workspaceRoot: latest.workspaceRoot,
    sessionId: latest.sessionId,
    userId: 'alice',
    persistence: 'resume_only',
    model,
    onEvent,
  })
  try {
    await resumed.send({ text: '继续上一次的排查进度。' })
  } finally {
    await resumed.dispose()
  }
}
```

> 注意：`createAgentSession()` 成功返回仅表示本地目录校验、Runtime 进程启动、`v1` 协议握手与初始化完成，不代表远端模型鉴权已通过。鉴权（`model_auth_error`）、限流（`model_rate_limited`）或网络超时（`model_timeout`）将在首个 Run 的 `run.completed.result.error` 中报告。

## 4. 核心契约速览

| 维度 | 核心规则 |
|---|---|
| 公开操作 | createAgentSession、listSessions、getSessionMessages、hasPersistedSession、deletePersistedSession、send、getState、respond、cancel、dispose；协议版本固定 v1 |
| 会话并发 | 同一账户空间内同一 sessionId 由 OS 排他锁跨进程保护；单会话同一时刻仅允许一个在途 Run，并发 send 返回 session_busy |
| 凭证隔离 | apiKey 仅通过本地管道注入 Runtime 内存，绝不写入子进程环境变量、事件流、日志或诊断正文；严禁向渲染层下发原始密钥 |
| 工具范围 | 固定 8 个内置工具白名单：Read、Glob、Grep、Edit、Write、Bash（Windows 暂禁用）、AskUserQuestion、submit_result |
| 权限策略 | 默认 permissionMode 为 default（workspaceRoot 与 outputDir 读写自动放行，目录外访问与 Bash 单次审批）；支持创建时配置 bypassPermissions 免审批模式；无论何种模式均保持 ~/.loom 内部状态保护、domainKnowledgeDir 只读与 AskUserQuestion 交互，不支持永久规则编辑 |
| 上下文与持久化 | 默认 persistence 为 create_or_resume，支持 resume_only 与 disabled；支持可选 userId 按 users/<accountKey>/ 目录树隔离存档与锁并共享 runtime 配置 |
| 唯一终态 | 每条被 send() 接纳的 Run 必定且只触发一次 run.completed 事件（completed / failed / cancelled / interrupted） |
