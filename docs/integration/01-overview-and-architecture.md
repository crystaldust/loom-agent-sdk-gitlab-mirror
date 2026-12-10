# 01. 架构、平台与交付打包

本章说明 `@loom/agent-sdk` 的进程架构、三端责任边界、支持平台与二进制制品规范，以及在 Node.js / Electron 工程中的打包与资源寻址规则。

## 1. 系统架构与进程边界

SDK 采用「薄 Node.js 控制层 + 本地独占 Agent Runtime 子进程」架构。每个 `AgentSession` 在创建时按需派生一个独占的 `loom-runtime` 原生子进程和一个内部线程（`thread`），不构建跨会话共享进程池、全局调度队列或后台常驻守护进程。

下图展示宿主模式。Docker 模式下同一会话接口经 Bridge 驱动容器内 Runtime，模型请求默认经宿主代理。见 [12 Docker 工作区接入](12-docker-workspaces.md)。

```mermaid
flowchart TB
  subgraph RendererProc["渲染进程 (Chromium Renderer / Webview)"]
    Renderer["渲染层 UI"]
  end

  subgraph HostProc["宿主主进程 (Electron Main / Node.js)"]
    HostIPC["宿主 IPC 转发与凭证管理"]
    SDK["@loom/agent-sdk (会话控制与托管器)"]
    Store["免 Runtime 只读查询 (历史分页 / listSkills)"]
    HostIPC <-->|"Session API + deletePersistedSession + AgentEvent"| SDK
    HostIPC <-->|"listSessions / getSessionMessages / hasPersistedSession / listSkills"| Store
  end

  subgraph ChildProc["独占子进程 (loom-runtime)"]
    RPC["私有 NDJSON 控制面 (stdin/stdout)"]
    Liveness["存活守卫 (POSIX fd 3 / Windows stdin EOF)"]
    Turn["轮次执行内核 + 模型请求净化"]
    Tools["受控 8 基础工具 + 按需 Skill 工具与路径守卫"]
    RG["同级静态 ripgrep (rg)"]
    RPC <--> Turn
    Turn <--> Tools
    Tools --> RG
  end

  Renderer <-->|"宿主自有 IPC (Preload 白名单)"| HostIPC
  SDK <-->|"本地管道 JSON-RPC v1 (含维护态 session/delete)"| RPC
  SDK -.->|"宿主异常退出触发管道 EOF"| Liveness
  Store -.->|"免 Runtime 只读分页查询"| Journal["本地会话日志与 OS 锁 (~/.loom)"]
  Store -.->|"免 Runtime 本地技能枚举"| Disk
  Turn <-->|"持锁写入、删除与跨进程恢复"| Journal
  Turn <-->|"Anthropic Messages HTTP / SSE"| Endpoint["兼容模型服务端"]
  Tools <-->|"授权目录内文件读写"| Disk["workspaceRoot / outputDir / domainKnowledgeDir / skillsDirs"]
```

核心设计边界：

- **控制协议私有化**：SDK 与 `loom-runtime` 之间通过本地 `stdin`/`stdout` 行分隔 JSON（NDJSON JSON-RPC 2.0，协议版本 `v1`）通信。接入方只使用公开 SDK 方法与类型化 `AgentEvent`，不直接启动 `loom-runtime` CLI 或调用私有 RPC。
- **单会话单在途任务**：一个 `AgentSession` 同时只能运行一个 Run，多个并发对话必须通过创建多个独立 `AgentSession` 实现，崩溃与取消作用域天然隔离在各自子进程内。
- **跨进程环境隔离**：宿主模式将模型配置通过初始化管道传入 Runtime 内存。Docker 默认代理模式由宿主持有真实凭证。子进程环境与宿主的 `process.env` 分开管理。

## 2. 责任矩阵与首版边界

| 责任方 | 负责内容 | 明确不负责 / 排除项 |
|---|---|---|
| @loom/agent-sdk 与 Runtime | 会话与进程生命周期、模型直连协议净化、行业资料与本地受控技能（skillsDirs）扫描及目录权限校验、8 基础工具与按需 Skill 工具执行及审批挂起、取消收敛、进程树回收、结构化成果基础校验、可选按 sessionId 的 Turn 级模型上下文持久化与重启恢复 | 前端 UI 聊天记录展示库、用户账号登录、多宿主插件/MCP/远端技能市场、在途 Run 断点续跑、多 Agent 团队编排、跨机器文件传输、操作界面 |
| 接入产品（Electron / Node 宿主） | 界面呈现、IPC 通道与发送方鉴权、API Key 安全保存（加密或受控权限文件）、UI 展示历史与交互卡片持久化、窗口重载恢复、产物预览与导出 | 不解析 Runtime raw stdout、不篡改内部控制协议、不绕过一次性审批 |
| 业务适配层 | 配置 instructions 业务提示词、domainKnowledgeDir 行业资料与 skillsDirs 本地技能目录，按需通过 input.skill 显式触发技能，定义业务 JSON Schema 并对 RunResult.data 做领域验收 | 不把客户业务 Markdown 或技能 frontmatter 当作系统权限覆写规则 |

首版能力排除清单：

- 不支持在途 Run 断点续跑和磁盘事件游标回放。跨进程重启按已完成的 Turn 边界恢复模型上下文。`send()` 和 `run()` 接收文本、可选显式技能触发和宿主上传后的文档文件引用。本机文件通过工具读取。详见 [任务输入规范](04-inputs-outputs-and-results.md#1-任务输入规范)。
- 不支持运行时热切换模型、工作区、输出目录、行业资料目录、技能目录、`userId`、`permissionMode` 或指令（需变更时应先 `dispose()` 旧会话，再新建会话）。
- 不支持 OpenAI Chat Completions / Responses 方言转换或 ACP 模型隧道。
- 不支持永久授权规则编辑或自定义工具注入。

## 3. 交付物与平台矩阵

标准交付目录（`dist/delivery/`）包含以下文件：

| 文件或目录 | 说明 |
|---|---|
| loom-agent-sdk-0.4.13.tgz | 自包含 npm 安装包，含压缩后的 ESM/CJS 入口、单文件 index.d.ts 声明、第三方许可与三平台二进制 |
| INTEGRATION.md | 主对接入口文档 |
| integration/ | 按模块拆分的 12 份完整技术文档 |
| SHA256SUMS | 交付 tarball 的 SHA-256 摘要文件 |

包内预置二进制与平台特性对比：

| 平台标识 | 包内路径 | 可执行文件 | 构建与签名特征 | 进程回收与工具差异 |
|---|---|---|---|---|
| linux-x64 | bin/linux-x64 | loom-runtime、rg、loom-bridge | bun-linux-x64-baseline（不强制 AVX2）+ 静态 ELF rg，权限 0755 | 目标部署平台，含 Linux x64 Docker 用 Bridge。Runtime 通过 fd 3 感知宿主退出，并通过进程组守卫回收命令 |
| win32-x64 | bin/win32-x64 | loom-runtime.exe、rg.exe | bun-windows-x64-baseline，未加 Authenticode 签名 | 开发联调平台；经 stdin EOF 触发退出，超时调用 taskkill.exe /PID ... /T /F；暂禁用 Bash 工具，支持其余 7 基础工具 + 按需 Skill 工具；强制本地路径安全校验 |
| darwin-arm64 | bin/darwin-arm64 | loom-runtime、rg | bun-darwin-arm64，最低 macOS 13，本地临时签名（ad-hoc codesign） | 开发联调平台；POSIX 进程组 + fd 3 存活管道；支持完整 8 基础工具 + 按需 Skill 工具 |

> 环境与验收提示：
> 1. 安装包不要求目标机安装 Bun；独立 Node.js 接入要求 `Node.js >= 20.0.0`（Electron 内置匹配的 Node.js）。
> 2. 包内校验依赖（`zod`）已打包内联，无需业务工程额外安装；打包门禁已校验三平台二进制不含内嵌或独立 source map 及源码泄露；第三方许可位于 `node_modules/@loom/agent-sdk/dist/THIRD_PARTY_NOTICES.txt`。
> 3. Linux 目标机必须实机核对 CPU 指令集、glibc 版本、挂载分区是否带 `noexec` 属性及系统 ELF 签名拦截策略（如统信 UOS 等安全策略）。
> 4. 交付 tarball 暂不预置 `linux-arm64` 二进制；如需支持其他 Linux 架构需由 SDK 提供方另行编译交付。

## 4. 安装校验与依赖打包

### 4.1 完整性校验与安装

```bash
# Linux 验证 SHA-256
sha256sum -c SHA256SUMS

# macOS 验证 SHA-256
shasum -a 256 -c SHA256SUMS
```

```powershell
# Windows PowerShell 验证后人工比对 SHA256SUMS 内容
Get-FileHash .\loom-agent-sdk-0.4.13.tgz -Algorithm SHA256
```

校验通过后在业务项目中安装：

```bash
npm install ./loom-agent-sdk-0.4.13.tgz
```

### 4.2 ESM 与 CommonJS 导入

包内 `package.json` 同时定义了条件导出（`import` 指向 `./dist/esm/index.js`，`require` 指向 `./dist/cjs/index.js`），并各自配套独立声明文件 `index.d.ts`：

```ts
// ESM / TypeScript (NodeNext / Bundler)
import { createAgentSession, AgentSdkError, type AgentEvent, type SessionOptions } from '@loom/agent-sdk'
```

```js
// CommonJS
const { createAgentSession, AgentSdkError } = require('@loom/agent-sdk')
```

### 4.3 二次打包与 Electron ASAR 配置

SDK 自动按宿主系统和架构定位包内 `bin/<platform>-<arch>/` 下的 Runtime。`rg`（Windows 上为 `rg.exe`）已随 SDK 放在 Runtime 同目录，Runtime 会自动使用它。

1. **禁止将 `@loom/agent-sdk` 内联打包**：使用 `esbuild`、`tsup`、`Vite`、`webpack` 编译 Electron 主进程代码时，必须把 `@loom/agent-sdk` 声明为外部依赖（external），并确保运行时 `node_modules/@loom/agent-sdk/` 目录完整随应用发布。
   - esbuild / tsup：`external: ['@loom/agent-sdk']`
   - Vite / Rollup：`build.rollupOptions.external: ['@loom/agent-sdk']`
   - webpack：`externals: { '@loom/agent-sdk': 'commonjs2 @loom/agent-sdk' }`
2. **Electron ASAR 必须解封二进制目录**：下面这一条 `asarUnpack` 规则同时覆盖 Runtime 和 `rg`，使两个文件都位于 `app.asar.unpacked` 中，供主进程和 Runtime 分别启动。

```json
{
  "build": {
    "asarUnpack": [
      "node_modules/@loom/agent-sdk/bin/**"
    ]
  }
}
```

## 5. Runtime 与 ripgrep 寻址解析规则

SDK 启动时通过以下确定性顺序自动定位 `loom-runtime` 与同目录 `rg`，**不联网下载、不向用户目录动态释放文件、不回退搜索系统 PATH**：

```mermaid
flowchart TD
  Start["解析 SDK 包根目录 (须保持 @loom/agent-sdk external)"] --> LocateOk{"包根目录可定位?"}
  LocateOk -->|"否"| ErrBundle["抛出 runtime_unavailable (禁止内联打包 SDK)"]
  LocateOk -->|"是"| PkgPath["拼接包内路径: bin/{platform}-{arch}/loom-runtime(.exe)"]
  PkgPath --> MapAsar["映射 app.asar -> app.asar.unpacked"]
  MapAsar --> ExistsUnpacked{"目标文件存在?"}
  ExistsUnpacked -->|"是"| CheckExec{"常规文件且可执行 (X_OK)?"}
  ExistsUnpacked -->|"否"| InAsar{"原路径含 app.asar?"}
  InAsar -->|"是"| ErrAsar["抛出 runtime_unavailable (提示配置 asarUnpack)"]
  InAsar -->|"否"| DevFallback{"开发路径 dist/runtime/{platform}-{arch}/ 存在?"}
  DevFallback -->|"是"| CheckExec
  DevFallback -->|"否"| ErrMissing["抛出 runtime_unavailable (未找到匹配平台二进制)"]
  CheckExec -->|"是"| Resolved["返回可执行文件绝对路径"]
  CheckExec -->|"否"| ErrNotExec["抛出 runtime_unavailable (非文件或无执行权限)"]
```

关于 `rg` 的查找约束：

- Runtime 在运行期严格查找 `process.execPath`（即 `loom-runtime`）同级目录的 `rg`（Windows 下 `rg.exe`）；若缺失或无执行权限，`Grep` 与 `Glob` 工具均会明确失败报错（`Runtime ripgrep is missing or not executable`），不会静默回退到系统 `PATH` 中的 `rg`。
- 公开 `SessionOptions` 已移除路径覆盖字段，确保打包后始终与同目录 `bin/<platform>-<arch>/` 交付物一致。

## 6. 接入前环境检查清单

| 检查维度 | 检查要求 | 失败典型表现 |
|---|---|---|
| Node.js 运行时 | 独立 Node.js 接入要求版本 >= 20.0.0；Electron 内置对应主进程 Node.js | 包加载或原生 API 异常 |
| 主进程打包配置 | webpack / Vite / tsup / esbuild 必须将 @loom/agent-sdk 设为 external | runtime_unavailable（无法定位包根目录） |
| Electron 归档配置 | electron-builder 必须将 SDK 的 bin 目录加入 asarUnpack（见 4.3 节） | runtime_unavailable（提示二进制仍在 app.asar 内） |
| 文件权限与挂载策略 | Linux/macOS 下 loom-runtime 与 rg 权限 0755；所在分区未禁用执行（noexec） | runtime_unavailable（EACCES / spawn 失败）或 Grep / Glob 报错 |

---

下一章：[02. 初始化、配置项与环境隔离](02-initialization-and-configuration.md)
