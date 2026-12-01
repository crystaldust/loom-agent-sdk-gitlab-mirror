# @loom/agent-sdk

面向 Electron 主进程与 Node.js（>= 20.0.0）宿主的本机 Agent SDK。包内预置压缩后的 ESM / CommonJS 入口、TypeScript 类型声明、三平台（Linux x64、Windows x64、Apple 芯片 macOS）`loom-runtime` 可执行文件及同级静态 `rg`（ripgrep），零外部运行时依赖，目标机器无需安装 Bun。

SDK 可在已经运行的本机 Linux x64 Docker 容器内执行工具。容器模式使用随包的 Linux Bridge，接入方法见 [12. Docker 工作区接入](docs/integration/12-docker-workspaces.md)。

> 说明：`loom-runtime` 仅允许由本 SDK 通过私有协议拉起，禁止在终端直接启动（直接运行或传入 `--help`、`--version` 等参数会立即报错退出）。

## 校验与安装

```bash
# Linux / macOS 分别校验摘要后本地安装
sha256sum -c SHA256SUMS        # Linux
shasum -a 256 -c SHA256SUMS     # macOS
npm install ./loom-agent-sdk-0.4.13.tgz
```

Windows PowerShell 用 `Get-FileHash .\loom-agent-sdk-0.4.13.tgz -Algorithm SHA256` 核对 `SHA256SUMS` 后执行 `npm install .\loom-agent-sdk-0.4.13.tgz`。完整交付清单、三平台差异及源码构建见 [01. 架构、平台与交付打包](docs/integration/01-overview-and-architecture.md)。

## 快速开始

在 Electron 主进程或 Node.js 服务中调用 `createAgentSession()` 启动会话（默认开启持久化并写入本地历史列表）：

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
  // 演示目录准备；生产环境应校验用户已打开的工作区目录而非隐式新建
  const workspaceRoot = join(process.cwd(), 'workspace')
  mkdirSync(workspaceRoot, { recursive: true })

  let session: AgentSession | undefined

  function onEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'message.delta':
        process.stdout.write(event.delta)
        break
      case 'message.completed':
        // 生产渲染层应以 message.completed.text 覆盖同一 messageId 避免末尾片段丢失
        process.stdout.write('\n')
        break
      case 'interaction.requested':
        // 生产环境应交给前端卡片由用户确认，且 respond() 必须捕获异常
        if (event.interaction.kind === 'approval') {
          void session
            ?.respond({
              interactionId: event.interaction.interactionId,
              kind: 'approval',
              decision: 'deny',
              reason: 'Require explicit user approval',
            })
            .catch((err) => console.error('respond error:', err))
        } else {
          const answers = Object.fromEntries(
            event.interaction.questions.map((q) => [q.id, q.options?.[0]?.label ?? '']),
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
    model: {
      protocol: 'anthropic-messages',
      baseUrl: requiredEnv('AGENT_MODEL_BASE_URL'),
      model: requiredEnv('AGENT_MODEL_NAME'),
      apiKey: requiredEnv('AGENT_MODEL_API_KEY'),
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
    },
    onEvent,
  })

  try {
    const result = await session.run({ text: '检查当前工作区目录结构并给出简要说明。' })
    console.log('status:', result.status, result.error ?? '')
  } finally {
    await session.dispose()
  }
}

void main()
```

### 包根导出与历史查询入口

- **ESM / TS**：`import { createAgentSession, resumeAgentSession, createSessionManager, listSessions, getSessionMessages, hasPersistedSession, deletePersistedSession, listSkills, AgentSdkError, isRetryableErrorCode, APP_SERVER_PROTOCOL_VERSION } from '@loom/agent-sdk'`
- **CommonJS**：`const { createAgentSession, resumeAgentSession, createSessionManager, listSessions, getSessionMessages, hasPersistedSession, deletePersistedSession, listSkills, AgentSdkError, isRetryableErrorCode, APP_SERVER_PROTOCOL_VERSION } = require('@loom/agent-sdk')`

`session.run(input, { signal })` 直接返回单轮结果并支持 `AbortSignal` 取消，`session.send()` 返回接纳后的 `runId` 供交互式 UI 使用，`session.subscribe()` 支持多监听器订阅。Electron 主进程可用 `createSessionManager()` 管理单个活跃会话。续聊时通过 `resumeAgentSession()` 或 `manager.resumeSession()` 一次取得会话与历史首页。

## Electron 打包两项硬规定

1. **主进程二次打包设为 external**：`esbuild`/`tsup` 配 `external: ['@loom/agent-sdk']`，`Vite`/`Rollup` 配 `build.rollupOptions.external: ['@loom/agent-sdk']`，`webpack` 配 `externals: { '@loom/agent-sdk': 'commonjs2 @loom/agent-sdk' }`，保证 SDK 运行时能够定位同包 `bin/` 目录。
2. **electron-builder 解封二进制**：配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]` 保留可执行权限。详细寻址规则见 [01. 架构、平台与交付打包](docs/integration/01-overview-and-architecture.md#43-二次打包与-electron-asar-配置)。

## 核心安全与运行边界摘要

- **凭证与协议隔离**：`model.baseUrl` 配置最终模型服务地址，省略 `/v1/messages`。宿主模式通过管道传递模型配置，Docker 默认代理模式由宿主持有真实 API Key。SDK 使用 Anthropic Messages 兼容协议，默认关闭思考展示。支持 DeepSeek Anthropic 思考协议的端点可通过 `model.thinking: true` 开启。
- **固定工具与权限**。基础工具有 `Read`、`Glob`、`Grep`、`Edit`、`Write`、`Bash`（Windows x64 暂不开放）、`AskUserQuestion`、`submit_result`。配置 `skillsDirs` 后可调用只读加载工具 `Skill`。文件工具在 `workspaceRoot`、`outputDir`、`domainKnowledgeDir` 和 `skillsDirs` 内可免审批读写。SDK 内部状态受保护。详见[工具与权限](docs/integration/06-tools-and-permissions.md)。
- **会话持久化与多账户隔离**：默认开启本地 JSONL 日志落盘并受 OS 排他锁保护，支持 `listSessions()` / `getSessionMessages()` 分页免模型查阅历史及按可选 `userId` 做多账户隔离；详见 [11. 会话历史、恢复与多账户隔离](docs/integration/11-session-history-and-isolation.md)。
- **退出清理与验收边界**：使用托管器的 Electron 应用在 `before-quit` 等待 `manager.dispose()` 完成，独立持有会话时等待 `session.dispose()`。本机已完成 Apple Silicon macOS 可控 HTTP/SSE 与真实子进程集成校验。Linux x64 目标机（glibc/指令集/`noexec`/ELF 策略）、Windows 原生 Electron 及真实 DeepSeek 生产端点仍需目标环境实机验收。

## 完整接入文档

请从 [对接总览文档](docs/integration.md) 开始，按顺序或专题查阅：

- [01. 架构、平台与交付打包](docs/integration/01-overview-and-architecture.md)
- [02. 初始化、配置项与环境隔离](docs/integration/02-initialization-and-configuration.md)
- [03. 会话生命周期、状态机与进程回收](docs/integration/03-lifecycle-and-state-machine.md)
- [04. 输入规范、结构化输出与成果交接](docs/integration/04-inputs-outputs-and-results.md)
- [05. 事件流、消息格式与流式协议](docs/integration/05-events-and-message-formats.md)
- [06. 内置工具参考与权限安全模型](docs/integration/06-tools-and-permissions.md)
- [07. 人机交互：提问与审批回填](docs/integration/07-interactions-and-human-in-the-loop.md)
- [08. 本机行业资料目录集成](docs/integration/08-domain-knowledge.md)（含与 `skillsDirs` 边界对比）
- [09. 错误码参考、诊断与排错指南](docs/integration/09-errors-and-troubleshooting.md)
- [10. Electron IPC 接线与目标环境验收](docs/integration/10-electron-ipc-and-deployment.md)
- [11. 会话历史、恢复与多账户隔离](docs/integration/11-session-history-and-isolation.md)（重点推荐：历史列表、分页消息、`resume_only` 与 `userId` 隔离）
- [12. Docker 工作区接入](docs/integration/12-docker-workspaces.md)（挂载、容器会话、宿主代理、产物与 TB3 排障）
