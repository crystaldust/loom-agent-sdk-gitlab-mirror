# Loom Agent SDK 容器工作区执行模式设计

- 日期：2026-11-26
- 状态：设计定稿（已吸收架构与源码级评审 P1/P2 全部修订项）
- 基线版本：`@loom/agent-sdk` v0.4.6（`main` `3471395`）
- 目标版本：`@loom/agent-sdk` v0.5.0（向后兼容本机模式，新增可选容器工作区执行能力）

---

## 1. 背景与设计目标

当前 `@loom/agent-sdk` v0.4.6 在客户设备上启动本机 `loom-runtime` 子进程，所有工程工具均直接作用于宿主机文件系统与进程环境（见 [现有会话启动实现](../../src/sessionOwner.ts)）。

在面向机器人（如 ROS 2 / Navigation2 TB3）、嵌入式交叉编译与行业定制工具链的 Electron 开发场景中，客户的真实开发环境位于一个**本机已启动的 Linux Docker 容器**内：

1. Electron 客户端创建并管理开发容器，将宿主机项目目录挂载为容器工作区，并在容器内维护编译环境与常驻仿真服务（如 Gazebo / Nav2）。
2. Agent 开发代码时，不仅要读写挂载的工作区目录，还必须直接查阅镜像内置的 SDK 头文件、CMake 导出、插件索引与只读挂载制品（如 `/opt/ros/jazzy`、`/opt/tb3_nav2`），并在同一容器环境内执行增量编译、单元测试与节点验证。
3. 开发容器可能处于受限离线环境（如 `--network none` 物理断网，或宿主受企业代理与自签 CA 管控），同时桌面客户端需覆盖 Linux x64 目标部署平台及 Windows x64 / Apple Silicon macOS 联调环境。

### 核心设计目标

1. **容器内工程闭环**：`Read`、`Glob`、`Grep`、`Edit`、`Write`、`Bash`、`Skill`、`submit_result` 在绑定容器的同一路径空间与工具链环境内执行，消除编译报错路径与检索路径割裂，并为 Windows 宿主补齐完整 Linux `Bash` 编译能力。
2. **宿主掌控凭证、模型连接与审批**：默认由宿主持有真实 `apiKey`、模型外网连接与人工交互审批；支持开发容器在物理断网环境下正常调用模型并完成编译测试。
3. **工程身份、容器身份与最深挂载强核验（Fail-Closed）**：创建和恢复会话时，核对持久化工作区身份、64 位不可变容器 ID、镜像架构、全量挂载最深前缀匹配及读写位；目标失效或挂载被遮蔽/替换时立即报错中止，绝不回退宿主机执行，也绝不跨不同客户工程串连历史会话。
4. **最小内核增量、对业务镜像零侵入**：不要求业务镜像预装 Node.js 或改动 Dockerfile，通过强制只读挂载 SDK 自带的 Linux 二进制运行；复用容器内原生 `fd 3` 存活哨兵与进程组回收，仅在内核补齐提交前产物宿主复核钩子与命令退出码结构化字段两处轻量扩展。
5. **契约、断线对账与产物交付一致**：沿用现有 [会话接口](../../src/types.ts)、`AgentEvent`、`SessionState` 与 `AgentSessionManager`；断线恢复严格对齐准入前、执行中、终态已落盘三态对账；`submit_result` 在工具返回前完成宿主侧权威复核，支持模型同轮自修正。

### 非目标

- SDK 不负责构建镜像、`docker run` / `docker compose` 编排、GPU / X11 设备映射，也不接管 Gazebo / Nav2 等常驻业务仿真的生命周期（由客户应用独立管理，SDK 仅提供标准挂载规格辅助函数并在绑定容器内执行会话）。
- 首版不支持 Alpine（musl）基础镜像；目标容器需为 glibc Linux 环境（如 Ubuntu / Debian 等标准发行版）。
- 首版不支持容器停止状态下的离线会话删除（只读历史查询支持免容器直读，删除须经持锁执行端完成以杜绝跨进程竞态）。
- 不改变既有单会话独占模型、工具白名单安全底线、JSONL 会话日志格式（`loom-agent-sdk-journal` v1）与多账户 `userId` 隔离边界。

---

## 2. 架构选型与核心拍板决策

### 2.1 候选实现路线对比

| 候选方案 | 实现方式 | 优势 | 劣势与工程风险 | 结论 |
|---|---|---|---|---|
| 方案 B：本机 Runtime + 文档拷贝与命令包装 | 启动时 docker cp 导出镜像文档，靠提示词约束 Agent 用 Bash 调 docker exec 编译 | 改动最小 | Windows 宿主禁用 Bash 直接不可用；编译器报错的容器路径与宿主路径割裂；宿主审批与安全边界变弱 | 不采用 |
| 方案 C：本机 Runtime + 逐工具远程路由 | Runtime 留在宿主机，改造 Read、Glob、Grep、Edit、Write、Bash、submit_result 逐个跨容器执行 | 模型连接、凭证与日志天然留在宿主机 | 需重写 runtime/icode 全部文件工具、ripgrep 检索、realpath 权限守卫与技能扫描；Windows 内核混排 Win32 与容器 POSIX 路径易出错；后续每新增工具均需跨容器适配 | 不采用 |
| 方案 A2（定稿方案）：容器内薄 Bridge + 原生 Runtime，配合宿主模型隧道与前置核验 | 宿主经两步 inspect 核验容器、架构与全量挂载后，通过 docker exec -i 连接强制只读挂载的 loom-bridge，由容器内 SDK 驱动 Runtime，模型请求与产物提交前复核经同一 stdio 管道由宿主裁决 | 兼具方案 C 的安全收益（真实 apiKey、模型外网连接与审批均留在宿主，支持断网容器）；同时保持文件与检索工具内核零重写，100% 复用原生路径守卫、ripgrep、fd 3 与进程组清理 | 需新增轻量 NDJSON Bridge 协议、两处内核轻量扩展（产物提交前复核钩子与命令退出码透出）及 Linux Bridge 可执行体 | 采用 |

### 2.2 核心设计拍板决策（D1–D8）

| 编号 | 决策项 | 定稿方案 | 约束与理由 |
|---|---|---|---|
| D1 | 会话目标配置与工作目录 | SessionOptions 新增可选 executionTarget（host 或 docker）；DockerExecutionTarget 区分 workspaceRoot（受控工作区根）与可选 workingDirectory（初始 cwd，须位于 workspaceRoot 内） | 解决 TB3 等场景初始工作目录在 /ros2_ws/src/tb3_qywx 而构建需读写 /ros2_ws/build、install、log 的边界冲突 |
| D2 | 工作区身份持久化与防串工程 | 首次创建容器持久化会话时，在会话制品目录原子写入 workspace-binding.json（绑定规范化宿主源路径摘要、容器 workspaceRoot 与可选 workspaceId）；恢复时允许同一工程换新容器，跨不同宿主工程默认拒绝，仅显式传 allowWorkspaceRebind: true 时允许迁移 | 防止两个客户工程都挂载到 /ros2_ws 且共用 hostStateDir 时，用 A 的 sessionId 误恢复到工程 B |
| D3 | 全量挂载最深前缀核验与强制只读二进制包 | 解析容器全部实际 Mounts，对任意目标路径按覆盖它的最深挂载项判定类型（须为 bind）、源路径与读写位；bundleMountPath 强制要求只读绑定挂载且来源匹配宿主 SDK 二进制目录 | 防止子路径被匿名 Docker volume 遮蔽后把宿主机同名旧文件误当新产物交付，并防止容器内 root 篡改宿主机二进制 |
| D4 | 产物提交前宿主同步复核 | 在 SubmitResultTool 返回模型前增加可选异步复核钩子，经 Bridge 调用宿主 artifact/verify 完成最深挂载换算与宿主机文件复核；失败直接向模型返回工具错误 | 确保模型在同一轮内收到明确拒绝原因并自修正，防止日志已记为 completed 后宿主才发现产物不可导出 |
| D5 | 断线三态终态对账 | 严格沿用准入前（直接 reject 准入 Promise）、已准入未完结（interrupted）、终态已落盘（按落盘状态 completed/failed/cancelled 收敛）三态规则；无 hostStateDir 且无法对账时在错误与诊断中显式标记对账受限 | 保持宿主 UI 与持久化历史终态一致，避免已完成构建因断线误报中断而导致重复执行 |
| D6 | 历史只读免容器与删除持锁串行 | 配置 hostStateDir 时，listSessions / getSessionMessages / hasPersistedSession 支持宿主机免容器只读查询；deletePersistedSession 统一必须经运行态容器内持 OS 排他锁执行，首版不开放离线直删 | 彻底消除宿主机离线检查后删除与另一进程在容器内恢复同一会话之间的跨 VM 竞态误删风险 |
| D7 | 模型网络默认模式 | 默认采用 host-proxy（经同一 stdio 管道将模型请求转发回宿主代发），保留 direct 直连选项 | 统一覆盖物理断网容器、企业代理/自签 CA 与真实 apiKey 零入容器隔离 |
| D8 | 结构化命令退出信息与可抢占技能扫描 | tool.completed 增加可选 execution 结构化字段承载真实 exitCode / signal；Bridge 保留可终止扫描机制，免会话 listSkills 使用受宿主超时管控的短命进程 | 为宿主提供无需解析文本的真实退出码证据，并保证慢速挂载下扫描可取消、不阻塞会话控制面 |

---

## 3. 总体架构与运行时拓扑

```mermaid
flowchart LR
  subgraph Host["Electron 主进程 / Node.js 宿主"]
    API["公开 SDK API\nSessionOptions.executionTarget"]
    Lease["进程内租约表 + 免容器只读历史引擎"]
    Verify["TargetVerifier\n(container + image 两步 inspect / 最深挂载核验)"]
    Adapter["ContainerRuntimeAdapter\n(默认 DockerCliAdapter)"]
    Proxy["ContainerSessionProxy\n(三态断线对账 / 交互审批 / 提交前产物复核)"]
    LlmFwd["HostLlmProxy\n(持有真实 apiKey 与宿主网络)"]
    API --> Lease
    Lease --> Verify
    Verify --> Proxy
    Proxy --> Adapter
    Proxy <--> LlmFwd
    LlmFwd -->|"HTTPS (真实 apiKey)"| LLM["模型 API 端点"]
  end

  subgraph Mounts["经最深前缀核验的本机绑定挂载"]
    M1["宿主机项目根 -> 容器 workspaceRoot (bind, rw)"]
    M2["宿主 SDK bin/linux-<arch> -> /opt/loom (bind, 强制 ro)"]
    M3["宿主 hostStateDir -> /var/loom-home/.loom (bind, rw)"]
  end

  subgraph Container["客户已启动的 Linux 容器 (锁定 64 位容器 ID)"]
    Bridge["/opt/loom/loom-bridge\n(NDJSON 服务端 + 独立通道 env 采样 + 127.0.0.1 代理)"]
    InnerSDK["容器内 @loom/agent-sdk\n(workspace-binding 校验 / JSONL 排他锁)"]
    RT["/opt/loom/loom-runtime + rg\n(二进制直启 + 独立进程组 + fd 3 守卫)"]
    Env["workingDirectory 源码 / 构建目录 / 镜像只读 SDK / 常驻仿真"]
    Bridge --> InnerSDK
    InnerSDK <-->|"JSON-RPC stdio + fd 3"| RT
    RT -->|"127.0.0.1:PORT (一次性 token)"| Bridge
    RT <-->|"Read / Glob / Grep / Edit / Write / Bash / submit_result"| Env
  end

  Adapter <-->|"docker exec -i <64-char-id>\n单一 stdio NDJSON (控制面 + 事件 + 产物复核 + LLM 隧道)"| Bridge
  M1 -.-> Container
  M2 -.-> Container
  M3 -.-> Container
  Lease -.->|"离线只读查询 & 断线尾部对账"| M3
```

---

## 4. 公开 API 与类型契约

公开类型单源维护在 `src/types.ts`，经 `src/index.ts` 导出，不新增破坏性的 `AgentErrorCode`，也不暴露内部适配器句柄、一次性代理令牌或构建机路径。

### 4.1 执行目标配置（`ExecutionTarget`）

```ts
export type ContainerNetworkMode = 'host-proxy' | 'direct'

export interface ContainerDirectoryMount {
  /** 宿主机侧绝对目录路径 */
  hostPath: string
  /** 容器内挂载的 POSIX 绝对目录路径 */
  containerPath: string
  /** 期望挂载是否为只读；承载 workspaceRoot 与 outputDir 的挂载须为 false（默认 false） */
  readOnly?: boolean
}

export interface HostExecutionTarget {
  kind: 'host'
}

export interface DockerExecutionTarget {
  kind: 'docker'
  /**
   * 可选：客户应用分配的稳定工作区标识（符合安全标识符格式）。
   * 持久化会话首次创建时会连同规范化宿主机工作区源路径指纹一并绑定。
   */
  workspaceId?: string
  /**
   * 当客户工程目录搬迁后需将既有 sessionId 显式重绑到新工作区或新 workspaceId 时设为 true。
   * 默认 false（跨不同客户工程恢复同一 sessionId 会直接拒绝）。
   */
  allowWorkspaceRebind?: boolean
  /** 已启动的目标容器实例 ID 或容器名称（预检后内部锁定为 64 位完整容器 ID） */
  containerId: string
  /**
   * 宿主目录到容器目录的绑定挂载声明（必须显式涵盖承载 workspaceRoot 及可选 outputDir 的读写挂载）。
   */
  mounts: ContainerDirectoryMount[]
  /**
   * 可选：工具执行的初始工作目录（容器内 POSIX 绝对路径，如 '/ros2_ws/src/tb3_qywx'）。
   * 省略时默认等于 SessionOptions.workspaceRoot；提供时其字面路径与容器内 realpath 均须位于 workspaceRoot 内。
   */
  workingDirectory?: string
  /** 容器内强制只读挂载的 SDK 二进制目录，默认 '/opt/loom' */
  bundleMountPath?: string
  /**
   * 可选：宿主机侧用于持久化容器会话状态的目录（绑定挂载到 '<stateHomeDir>/.loom'）。
   * 提供时：SDK 核验该状态挂载可读写，支持断线日志尾部对账与免容器只读查询历史。
   */
  hostStateDir?: string
  /** 容器内承载 .loom 会话状态的 HOME 目录，默认 '/var/loom-home' */
  stateHomeDir?: string
  /**
   * 可选：容器内受控环境初始化脚本的 POSIX 绝对文件路径（例如 '/opt/ros/jazzy/setup.bash'）。
   * 注意：source 会实际执行该脚本，仅可指向受信任的镜像内置或只读挂载脚本，禁止传入用户输入。
   */
  setupScript?: string
  /**
   * 模型请求网络模式，默认 'host-proxy'：
   * - 'host-proxy'：经 stdio 隧道由宿主代发模型请求，支持断网容器且真实 apiKey 不入容器。
   * - 'direct'：由容器内 Runtime 直连 model.baseUrl。
   */
  networkMode?: ContainerNetworkMode
  /**
   * 容器以 root 运行且使用 bypassPermissions 时，是否由宿主显式裁决处于可信容器沙箱（注入 IS_SANDBOX=1）。
   * 默认 false（保持 fail-closed 降级保护）。
   */
  assumeSandbox?: boolean
  /** 可选：docker exec 执行用户（如 '1000:1000'），未传时沿用容器默认用户 */
  user?: string
  /**
   * 可选：注入容器执行环境的业务变量白名单（如 ROS_AUTOMATIC_DISCOVERY_RANGE）。
   * 严禁包含 LOOM_* / ANTHROPIC_* / CLAUDE_* / IS_SANDBOX 等保留键或模型凭证。
   */
  env?: Record<string, string>
  /** 可选：docker CLI 可执行文件名或绝对路径，默认 'docker' */
  dockerBinary?: string
}

export type ExecutionTarget = HostExecutionTarget | DockerExecutionTarget
```

### 4.2 会话、事件、产物与免会话接口契约

1. **`SessionOptions` 与 `ResumeAgentSessionOptions`**：
   - 新增可选字段 `executionTarget?: ExecutionTarget`（省略或 `kind: 'host'` 时使用现有本机模式）。
   - 当 `executionTarget.kind === 'docker'` 时，`workspaceRoot`、`outputDir`、`domainKnowledgeDir`、`skillsDirs` 均为**容器内 POSIX 绝对路径**。
2. **交付产物引用 `ArtifactFileRef` 扩展**：
   ```ts
   export interface ArtifactFileRef {
     /** 宿主可直接打开的本地绝对路径（容器模式下为经最深绑定挂载核验换算并复核后的宿主机路径） */
     path: string
     name: string
     mimeType?: string
     /** 容器模式下保留容器内经过 realpath 核实的绝对路径；本机模式为 undefined */
     containerPath?: string
   }
   ```
3. **命令执行退出信息扩展（`tool.completed`）**：
   ```ts
   export interface ToolExecutionOutcome {
     /** 进程退出码（信号终止或未启动完成时为 null 或 undefined） */
     exitCode?: number | null
     /** 终止信号名称（如 'SIGTERM'、'SIGKILL'） */
     signal?: string | null
     /** 是否因工具超时被终止 */
     timedOut?: boolean
     /** 是否因用户取消或会话中断被终止 */
     cancelled?: boolean
   }
   ```
   在 `AgentEvent` 的 `tool.completed` 分支新增可选字段 `execution?: ToolExecutionOutcome`（本机模式与容器模式的 `Bash` 工具统一填充；审批拒绝或参数校验未启动子进程时 `execution` 为 `undefined`，宿主可精确区分非零退出码、信号终止、取消与未启动）。
4. **免会话历史与技能接口**：
   - **纯只读历史接口（`listSessions` / `getSessionMessages` / `hasPersistedSession`）**：Docker 调用可传入 `{ hostStateDir?: string; executionTarget?: DockerExecutionTarget; workspaceRoot?: string }`。提供状态目录时支持宿主机离线查询，其他调用经运行态 `loom-bridge` 查询。
   - **`deletePersistedSession`**：Docker 调用可传入 `executionTarget` 和 `workspaceRoot`。删除必须通过运行态目标容器内的 `loom-bridge` 执行。容器侧维护进程在会话排他锁内校验工作区身份，通过后再清理日志与会话产物。目标容器未运行时返回 `runtime_unavailable`。
   - **`listSkills`**：可选接收 `executionTarget?: DockerExecutionTarget`，传入时启动专门的一次性短命 `loom-bridge` 进程执行扫描，受宿主机侧 10 秒超时与 `AbortSignal` 强终止保护。
5. **宿主挂载规划辅助函数 `getContainerMountSpecs`**：
   - 输出标准 `sdk-bundle`（`source: <unpacked>/bin/linux-<arch>`，`target: '/opt/loom'`，`readOnly: true`）与可选 `sdk-state`（`source: hostStateDir`，`target: '/var/loom-home/.loom'`，`readOnly: false`）挂载项，自动处理 `app.asar.unpacked` 路径转换。

---

## 5. 身份绑定、两步预检与最深挂载核验

### 5.1 两步容器与镜像架构核验（`TargetVerifier`）

针对 Docker `container inspect` 仅包含 `Platform` 与镜像 ID、不包含 CPU `Architecture` 的事实，预检固定采用绑定同一 `dockerBinary` 的两步只读查询：

1. **第一步：`docker container inspect <containerId>`**：
   - 提取 64 位完整容器 `Id`、`Image`（镜像 SHA-256 ID）、`Platform`、`State`（`Running`、`Paused`、`Restarting`）与**全量实际 `Mounts` 列表**。
   - 校验 `Platform === 'linux'`、`State.Running === true` 且非暂停或重启态；锁定该 **64 位完整容器 ID** 用于本会话后续全部 `docker exec` 调用（防止中途同名容器被删除重建后串入新容器）。
2. **第二步：`docker image inspect <ImageId>`**：
   - 提取镜像精确 `Os` 与 `Architecture`（如 `amd64` 或 `arm64`），核对与 `bundleMountPath` 所挂载的 SDK Linux 二进制目标架构严格一致；不匹配立即抛出 `runtime_unavailable`。
3. **状态目录可写预检**：
   - 在 `bridge/initialize` 握手阶段，容器内 `loom-bridge` 以实际执行用户身份校验 `<stateHomeDir>`（默认 `/var/loom-home`）及 `<stateHomeDir>/.loom` 目录链可创建、可读写且非符号链接（覆盖非 root `user` 或容器未预建默认目录的情况）。

### 5.2 全量挂载最深前缀匹配算法（防子卷遮蔽）

为防止父目录绑定挂载合法、但子目录（如 `/ros2_ws/install`）被额外挂载了 Docker volume 或其他目录造成产物错位，SDK 基于容器**全量实际 `Mounts`** 执行最深前缀裁决：

1. **最深挂载解析函数 `resolveDeepestMount(allContainerMounts, targetContainerPath)`**：
   - 将容器全部实际 `Mounts[].Destination` 与目标路径按 POSIX 规则规范化后，按路径段边界找出覆盖 `targetContainerPath` 的**最长路径前缀挂载项 `M_deepest`**。
2. **`bundleMountPath`（默认 `/opt/loom`）强制只读与可信源校验**：
   - 覆盖 `bundleMountPath` 的 `M_deepest` 必须满足：`Destination === normalizePosix(bundleMountPath)`、`Type === 'bind'`、**`RW === false`（强制只读，非建议）**，且规范化后的 `Source` 与当前宿主 SDK 解析出的受信 `bin/linux-<arch>` 目录一致；此外校验 `bundleMountPath` 下不存在任何子挂载遮蔽。
3. **工作区、产物目录与状态目录核验**：
   - 对照 `executionTarget.mounts` 逐项匹配容器实际 `Mounts`（兼容 Linux `realpath`、macOS `/private` 软链及 Windows Docker Desktop `/run/desktop/mnt/host/<drive>/` 双向路径归一化），核对 `Type === 'bind'` 及 `RW` 属性。
   - 覆盖 `workspaceRoot`、显式 `outputDir` 与（当提供 `hostStateDir` 时）`<stateHomeDir>/.loom` 的 `M_deepest` 均必须属于已核验且 `RW === true` 的绑定挂载。
   - 若 `outputDir` 子树下存在任何未在 `executionTarget.mounts` 中声明的遮蔽子挂载（如匿名 volume），启动预检直接拒绝；若 `workspaceRoot` 下存在未声明的子挂载（如用户单独将编译缓存挂为 volume），启动时记录子挂载边界并在产物提交复核时拒绝导出落在非绑定子挂载内的文件。

### 5.3 工作区身份持久化绑定（防跨工程串连会话）

当 `persistence !== 'disabled'` 时，单纯依赖容器内路径（如两个不同工程都挂到 `/ros2_ws`）会导致 `computeProjectKey('/ros2_ws')` 相同，进而在共享 `hostStateDir` 时按 `sessionId` 误恢复另一份客户工程的历史：

1. **绑定记录持久化**：
   - 会话首次创建（在容器内取得 `sessionId.lock` 排他锁后），在会话制品目录 `<artifactsRootDir>/<sessionId>/workspace-binding.json` 通过临时文件 + `fsync` + `rename` 原子写入绑定身份（不改动 `.jsonl` 首行 `SessionCreatedRecordSchema.strict()` 结构，保持日志格式 100% 兼容）：
     - `version: 1`、`sessionId`
     - `containerWorkspaceRoot`（如 `'/ros2_ws'`）
     - `hostWorkspaceSourceHash`（覆盖 `workspaceRoot` 的 `M_deepest` 规范化宿主机真实源路径的 SHA-256 十六进制摘要，既精确标识物理工程目录，又不在磁盘写入明文宿主机用户路径）
     - `workspaceId`（若创建时提供了 `executionTarget.workspaceId`）
2. **恢复与续聊核对规则**：
   - 容器模式下打开任何已存在的持久化会话（`resumeAgentSession` 或 `create_or_resume` 命中既有 `.jsonl`）时，**必须存在有效的 `workspace-binding.json`**（缺失或损坏直接抛 `session_recovery_failed`）。
   - **同一工程重建容器**：新容器的 `hostWorkspaceSourceHash`、`containerWorkspaceRoot` 与原绑定记录一致，且 `workspaceId` 一致 → **校验通过，正常恢复**。
   - **跨不同客户工程访问**：若 `hostWorkspaceSourceHash`、`containerWorkspaceRoot` 或 `workspaceId` 任一不一致：
     - 当 `allowWorkspaceRebind !== true`（默认）时，立即抛出 `AgentSdkError('session_recovery_failed', ...)` 拒绝打开，原会话日志不受任何修改；
     - 仅当客户应用显式设置 `allowWorkspaceRebind: true` 时，在持有会话排他锁的前提下原子重写 `workspace-binding.json` 为新工程身份并完成恢复。
3. **历史访问范围**：
   - Docker 模式的 `listSessions`、`getSessionMessages`、`hasPersistedSession` 和 `deletePersistedSession` 可以接收容器内的 `workspaceRoot`。Demo 从启动配置传入该路径，历史列表在分页前应用工作区身份核验。
   - 历史调用省略 `workspaceRoot` 时使用唯一的可写挂载目标。工作区位于挂载的子目录时，或配置有多个可写挂载时，调用方应指定实际工作区根目录。
   - 宿主读取共享状态时，使用声明的挂载和持久化绑定核对容器路径、宿主实际目录与 `workspaceId`。删除在容器中持有会话排他锁时再次核对绑定。历史操作只能访问当前工作区，迁移仅通过显式恢复完成。

---

## 6. 权限层级边界、提交前产物复核与 Bridge 协议

### 6.1 目录职责划分与真实权限强制层级

为避免“只能写工作区和产物目录”的笼统表述与实际权限机制产生偏差，明确区分三类目录与两层强制边界：

1. **三类目录职责**：
   - **`workspaceRoot`（受控工作区根目录，如 `/ros2_ws`）**：结构化文件工具在 `default` 与 `bypassPermissions` 下自动放行常规读写的范围，也是构建输出（`build/`、`install/`、`log/`）与 `submit_result` 默认可导出范围。
   - **`workingDirectory`（工具初始工作目录 `cwd`，如 `/ros2_ws/src/tb3_qywx`）**：位于 `workspaceRoot` 内部，作为 `loom-runtime` 启动目录、`Bash` 默认执行目录与相对路径基准目录。
   - **`outputDir`（可选独立导出产物目录）**：工作区之外显式授权读写并允许导出交付物的绑定挂载目录。
2. **文件工具与 `Bash` 各自的实际强制层（如实声明契约边界）**：

| 操作通道 | default 模式行为 | bypassPermissions 模式行为 | 实际强制边界所在层 |
|---|---|---|---|
| Edit / Write 结构化文件工具 | workspaceRoot、outputDir、domainKnowledgeDir、skillsDirs 内写入免审批，其他路径逐次审批 | 常规路径免审批，授权目录外的敏感路径仍需审批 | Runtime 校验 realpath 与 SDK 状态保护，实际写入由容器用户及挂载权限决定 |
| Read / Glob / Grep 结构化检索工具 | workspaceRoot、outputDir、domainKnowledgeDir、skillsDirs 内自动放行；目录外（如 /opt/ros/jazzy）触发单次审批 | 常规只读路径免审直接查阅；受保护 .loom 状态目录仍硬拒绝与静默剔除 | Runtime 内核路径守卫 + 容器内 Linux 文件读权限 |
| Bash 命令执行 | 每次命令均强制触发单次 waiting_approval 审批 | 跳过常规审批直接执行（静态命中高危路径除外；root 未设 IS_SANDBOX=1 时自动降级回 default） | 由容器执行用户 UID/GID 权限与 Docker 挂载属性强制限制：:ro 挂载卷（/opt/loom、/qywx-bundle、/opt/tb3_nav2）由内核阻断写入；若容器以 root 运行，容器根文件系统可写层（如 /opt/ros/jazzy）无法仅靠文件工具守卫阻断 Bash 修改，需靠非 root 用户运行或容器隔离策略保障 |
| submit_result 产物导出 | 自动执行容器内校验 + 提交前宿主同步复核 | 同左 | 容器内核实普通文件位于 workspaceRoot 或 outputDir 内 + 宿主核实最深挂载为已声明 rw 绑定挂载且宿主机文件真实对应 |

### 6.2 `submit_result` 提交前宿主同步复核闭环

为保证宿主拒绝不可导出产物时模型能在**同一轮内**修正，避免“容器内已向模型返回 `ok: true` 并写入 `completed` 日志后宿主才报错”，在内核增加一处最小化前置钩子：

1. **内核轻量钩子（`directProviderState.ts` + `SubmitResultTool.ts`）**：
   - 在 `DirectProviderThreadState` 新增可选回调 `verifySubmittedFiles?: (files: Array<{ path: string; realPath: string; size: number }>) => Promise<{ ok: true } | { ok: false; error: string }>`（本机模式下为 `undefined`，现有本机路径零改动）。
   - 在 `SubmitResultTool.call` 完成容器内普通文件、`safeRealpath` 与 `workspaceRoot` / `outputDir` 边界校验后、发出 `submit_result_candidate` 与返回 `{ ok: true }` **之前**，若存在 `verifySubmittedFiles` 且 `files.length > 0`，等待该钩子结果。
2. **跨 Bridge 同步复核流程**：
   - 容器内 `loom-runtime` 发出 `artifact_verify_request` 事件并挂起等待 `artifact/verifyRespond` RPC，经容器内 SDK 与 `loom-bridge` 向宿主 `ContainerSessionProxy` 发送 `artifact/verify` 请求。
   - 宿主对每个候选文件的 `realContainerPath` 执行：
     - 调用 `resolveDeepestMount` 在容器**全量实际 `Mounts`** 中查找最深挂载 `M_deepest`；若 `M_deepest` 不是已声明且 `RW === true` 的 `bind` 挂载（例如落在了 `/ros2_ws/install` 的匿名 Docker volume 子卷中），立即返回 `{ ok: false, error: 'File resides in a non-exported mount ...' }`；
     - 换算得到宿主机路径 `hostPath`，在宿主机执行 `lstatSync`、`realpathCanonical` 与 `statSync`，确认宿主机对应普通文件真实存在、`realpath` 未逃逸出预检锁定的宿主机挂载根且字节大小匹配。
   - **复核失败**：容器内 `SubmitResultTool` 置 `threadState.unresolvedSubmitError = error`，发出 `submit_result_failed`，并向模型返回 `is_error: true` 及具体原因；模型可在当轮改写到合法绑定挂载目录后重新提交，若未修正即结束对话，内核既有守卫自动将该轮判为 `failed`（`invalid_result_submission`）。
   - **复核通过**：宿主登记本次已验证的 `{ path: hostPath, containerPath }` 映射并返回 `{ ok: true }`，模型正常收尾，终态 `RunResult.files` 直接携带已验证的宿主机 `path`。

### 6.3 受控环境初始化（`setupScript`）独立通道采样与权限裁决

1. **可信来源与执行性质声明**：
   - `source <setupScript>` 会在容器内实际执行 shell 代码，仅校验“普通文件”只能排除目录/FIFO/设备，不能替代脚本内容可信度审查。因此 `setupScript` 必须由客户应用指向受信任的镜像内置脚本或只读挂载脚本（如 `/opt/ros/jazzy/setup.bash`），严禁绑定未受控的工作区可写脚本或外部输入。
2. **环境数据与错误诊断通道分离**：
   - `loom-bridge` 以独立管道 `stdio: ['ignore', 'pipe', 'pipe']`（带超时如 10 秒）启动采样子进程，仅丢弃脚本普通 `stdout` 噪声，**保留独立 `stderr` 管道不丢弃**：
     ```text
     /bin/bash -c 'set -e; source "$1" >/dev/null && env -0' _ <setupScript>
     ```
   - 退出码为 0 时：从 `stdout` 解析 `NUL` 分隔的环境变量字典；
   - 非零退出或超时时：从独立的 `stderr` 管道读取错误文本，经长度截断（上限 2 KiB）与 `scrubApiKey` 脱敏后装入 `AgentSdkError('runtime_unavailable', ...)` 返回宿主。
3. **宿主最终权限裁决（防脚本自提权）**：
   - 采样得到的键值仅作为 `baseEnv` 输入 `buildIsolatedRuntimeEnv({ baseEnv })`：所有 `LOOM_*`、`CLAUDE_*`、`ANTHROPIC_*`、代理及敏感键一律被清除；`HOME`、`IS_SANDBOX` 等安全控制变量严格由宿主 `DockerExecutionTarget` 显式配置最终决定，`setupScript` 导出的同名变量不生效。

### 6.4 `bridge-v1` NDJSON 传输协议与可抢占技能扫描

1. **双向帧类型（`src/protocol/bridgeV1.ts`）**：
   - 宿主 -> 容器请求：`bridge/initialize`、`session/create`、`session/resume`、`session/send`、`session/respond`、`session/cancel`、`session/getState`、`session/dispose`、`history/list`、`history/messages`、`history/has`、`history/delete`、`skills/list`。
   - 容器 -> 宿主请求：`artifact/verify`（提交前产物复核，携带 `runId` 与候选文件元数据，宿主返回 `{ ok, mappedFiles?, error? }`）。
   - 网页工具帧：`webTool.req` 与 `webTool.res`。Bridge 用 `web-tools-v1` 声明支持。请求含会话和运行标识、请求 ID、工具名及参数。宿主核对当前运行并返回受限结果，检索凭证只存在宿主。
   - 单向事件帧：`agent.event`、`startup.progress`。
   - 模型隧道帧：`llm.req`、`llm.abort`、`llm.res.head`、`llm.res.chunk`、`llm.res.end`、`llm.res.err`（写队列保证控制面与 `artifact/verify` 帧优先于大体积 `llm.res.chunk`）。
2. **可取消、带超时的技能扫描（不阻塞控制面）**：
   - 打包 `loom-bridge` 时**保留内嵌 `__LOOM_SKILL_CATALOG_WORKER_SOURCE__`**（不置为 `undefined`），继续沿用 `src/skillCatalog.ts` 的 10 秒计时器、`AbortSignal` 取消与 `worker.terminate()` 隔离语义，防止慢挂载同步阻塞 `loom-bridge` 事件循环；若目标 Bun 运行时对 `eval Worker` 存在兼容限制，则自动切换为派生受控子进程 `/opt/loom/loom-bridge --internal-scan-skills` 执行扫描并支持超时 `SIGKILL` 回收。
   - 顶层免会话 `listSkills` 固定使用一次性短命 `loom-bridge` 调用，宿主侧同时持有超时与 `AbortSignal` 强终止兜底。

---

## 7. 宿主 LLM 代理隧道设计（支持断网容器）

在默认的 `networkMode: 'host-proxy'` 下，容器即使配置为 `--network none` 物理断网，也可安全完成模型推理与工具循环：

```mermaid
sequenceDiagram
  autonumber
  participant RT as 容器内 loom-runtime
  participant BR as 容器内 loom-bridge (127.0.0.1 代理)
  participant PX as 宿主 HostLlmProxy
  participant API as 上游大模型端点

  Note over BR: 监听容器内 127.0.0.1:0，生成 256-bit 一次性 proxyToken
  Note over BR,RT: 注入容器内 SDK 的 baseUrl=http://127.0.0.1:PORT, apiKey=proxyToken

  RT->>BR: POST /v1/messages (x-api-key: proxyToken)
  BR->>BR: timingSafeEqual 校验 proxyToken + 校验 POST 路径与请求头白名单
  BR->>PX: stdout NDJSON: llm.req (reqId, path, headers, body)
  PX->>API: 注入真实 baseUrl 与真实 apiKey，经宿主网络/代理/CA 发起 HTTPS 请求
  API-->>PX: HTTP status + SSE stream headers
  PX-->>BR: stdin NDJSON: llm.res.head (reqId, status, headers)
  BR-->>RT: 写回响应头
  loop 流式分片传输 (绑定 drain 背压)
    API-->>PX: SSE chunk
    PX-->>BR: stdin NDJSON: llm.res.chunk (reqId, data)
    BR-->>RT: 写入 chunk 并 flush
  end
  API-->>PX: Stream EOF
  PX-->>BR: stdin NDJSON: llm.res.end (reqId)
  BR-->>RT: 结束响应
```

安全不变式：真实 `model.apiKey` 零入容器；`127.0.0.1` 回环监听 + 32 字节一次性 `proxyToken` 恒定时间校验（防同容器其他进程盗用）+ `/v1/messages` 路径白名单；`loom-runtime` 断开时发送 `llm.abort` 联动宿主 `AbortController.abort()`。

模型代理拒绝上游 HTTP 重定向。宿主仅向配置的模型地址发送请求与凭证，响应携带重定向时返回包含 HTTP 状态的上游错误。

---

## 8. 断线三态终态对账与进程回收

### 8.1 传输断开时的三态对账（对齐本机 `SessionOwner` 语义）

当 `docker exec` 通道在活跃轮次期间意外断开（如 Bridge 异常退出、SSH/通道闪断或容器停止）时，宿主 `ContainerSessionProxy` 严禁一律盲目报 `interrupted`，而是严格对齐 `src/sessionOwner.ts` 的三态对账逻辑：

1. **已收到容器侧终态事件缓存**：直接按该终态收敛。
2. **未收到终态事件，但配置了 `hostStateDir`（标准推荐配置）**：
   - 宿主直接对 `hostStateDir` 调用只读 `inspectJournalRunForRecovery(sdkPaths, sessionId, logId, runId)` 检查日志尾部：
     - **状态一（尚未准入）**：宿主未收到 `run.state('started')` 且日志中无该 `runId` 的 `turn.started` → 清空活跃轮次并直接 `reject` `send()` / `run()` 的准入 Promise（不发出伪造的 `run.completed` 事件）；
     - **状态二（终态已落盘）**：日志尾部已存在匹配的 `turn.finished`（`completed` / `failed` / `cancelled` / `interrupted`）→ 按日志真实终态发出 `run.completed`（若为 `completed` 则附带本轮已通过 `artifact/verify` 缓存的产物引用），确保 UI 与持久化历史完全一致；
     - **状态三（已准入但未完结）**：已收到 `run.state('started')` 或日志有 `turn.started` 但无 `turn.finished` → 收敛为 `run.completed(interrupted)`。
3. **未配置 `hostStateDir`（会话日志仅在容器内部目录）**：
   - 若容器仍运行，尝试一次短超时（2 秒）只读对账；
   - 若容器已停止或对账不可达：准入确认前断连直接 `reject` 准入 Promise；已准入后断连收敛为 `run.completed(interrupted)`，同时在 `RunResult.error` 与 `diagnostic`（`details.reconciliation = 'unverified_without_host_state_dir'`）中明确提示宿主要求恢复容器后核对历史最终状态。

### 8.2 三层进程回收双保险与常驻仿真隔离

- **正常 `dispose()`**：宿主置 `closing` → 中止在途 `HostLlmProxy` 请求 → `session/dispose` 驱动容器内 `loom-runtime` 进程组退出并释放 `lockFile` → 宿主置 `closed`（回收失败保留 `closing` 可重试）。
- **宿主崩溃断连**：`docker exec` 关闭触发 `loom-bridge` 的 `stdin EOF` 自动 `dispose()`；若 `loom-bridge` 被 `SIGKILL`，容器内 `loom-runtime` 通过 `fd 3` 存活哨兵自杀并清理同组编译子进程。
- **不误杀常驻仿真**：信号仅发往 `loom-runtime` 独立进程组，容器内由客户应用独立启动的 Gazebo / Nav2 进程不受取消或会话销毁影响。

---

## 9. 打包交付与长期可扩展性设计

### 9.1 二进制布局与构建门禁

- 在 `bin/linux-x64/` 下新增 `loom-bridge`（`bun-linux-x64-baseline`，权限 `0755`），与 `loom-runtime`、`rg` 同目录只读挂载至容器 `/opt/loom`。
- 更新 `scripts/pack-delivery.mjs`、`tests/unit/deliveryBuild.test.ts` 与 `tests/unit/brandCleanliness.test.ts`，校验 `bin/linux-x64/loom-bridge` 的 `0755` 权限、ELF 头、无内嵌 source map、无构建机绝对路径与禁用域名。

### 9.2 五个长期扩展切面

1. **`linux/arm64` 扩展**：复用 `scripts/runtime-targets.mjs` 已有的 `linux-arm64` 配置与两步 `image inspect` 架构校验，平滑覆盖 Apple Silicon 原生 arm64 容器与 Jetson / 信创 ARM 工控机。
2. **多容器引擎适配（Podman / Nerdctl）**：Docker CLI 收敛于内部 `ContainerRuntimeAdapter`（仅 `inspectContainer`、`inspectImage`、`spawnExec` 三个原语），后续可扩展 Rootless Podman。
3. **远端开发机容器联调与演进**：单一双向 stdio 管道承载全部控制面、产物复核与模型流量，内部测试钩子可直接注入 `ssh -T ... docker exec -i` 验证远端容器。
4. **SDK 新能力透明转发**：切面位于高层 `AgentSession`，后续新增 `session.compact()` 等能力仅需在 `bridge/initialize` 的 `capabilities` 增量协商转发。
5. **单可执行体合并与常驻守护演进**：首版独立编译隔离 `src/`（Zod v3）与 `runtime/icode`（Zod v4）依赖树；后续统一依赖后可合并为单二进制双入口消除体积增量，协议帧已预留 `sessionId` 支持升级单容器多会话守护模式。

---

## 10. 分阶段实施计划与验收清单

### PR #37 审查修复与验证

1. 先统一公共入口的执行目标校验，并核对容器历史、持锁删除、初始化环境和模型代理的边界。反例使用不同工作区的测试会话、合成凭证和无外网测试容器。
2. 绑定 `run()` 的终态等待与它自己接收的请求。覆盖并发拒绝后第一轮仍能完成，保留已接收会话的状态。
3. 验证无效 Docker 配置的实际启动退出码。升级 SDK 与 Demo 依赖版本，使用新归档检查安装、容器接线和本机启动。复跑全量测试。

Linux 原生验证、启动预检、项目身份和轮次预算的后续实施及验收记录见 [Docker 工作区高优先级修复实施计划](../plans/2026-11-26-docker-workspace-rollout.md)。

### 实施阶段

1. **Phase 1：两步核验、工程身份绑定、Bridge 控制面与提交前产物复核**
   - 定义 `ExecutionTarget`、`ArtifactFileRef.containerPath`、`ToolExecutionOutcome` 与 `src/protocol/bridgeV1.ts`。
   - 在 `runtime/icode` 补齐 `Bash` 退出码透出与 `SubmitResultTool` 的可选 `verifySubmittedFiles` 钩子。
   - 实现 `ContainerRuntimeAdapter`、`TargetVerifier`（两步 inspect + 最深挂载解析 + 强制只读 `/opt/loom`）、`workspace-binding.json` 持久化绑定、`loom-bridge`（独立通道 `setupScript` 采样 + 可终止技能扫描）、`ContainerSessionProxy`（含三态断线对账）与 `getContainerMountSpecs`。
2. **Phase 2：宿主 LLM 代理隧道与免会话接口**
   - 实现 `HostLlmProxy` 与容器内 `127.0.0.1` 代理（`proxyToken` 鉴权、白名单、`llm.abort` 取消、优先级写队列与背压）。
   - 接入免容器 `hostStateDir` 只读历史查询、经运行态容器持锁执行的 `deletePersistedSession` 及短命可超时 `listSkills`。
3. **Phase 3：构建打包、通用容器集成与 TB3 端到端实机验收**
   - 实现 `scripts/build-bridge.mjs`，更新 `pack-delivery.mjs` 与交付洁净门禁。
   - 完成通用 Docker 集成测试与 TB3 新建挂载容器端到端验收，通过后同步更新 `README.md`、`docs/integration.md`、`docs/integration/` 专题与 `DEVELOPMENT.md`。

### 验收清单（仅对取得直接实测证据的条目勾选）

#### A. 静态检查与单元测试
- [x] `npm run typecheck` 通过，公开 `.d.ts` 不泄露内部适配器、代理令牌或构建机路径。
- [x] **两步预检与最深挂载核验**：验证 `container inspect` + `image inspect` 两步架构校验；验证父目录为 `rw` 绑定挂载但子目录（如 `/ros2_ws/install`）被 Docker volume 遮蔽时拒绝导出该子目录文件；验证 `bundleMountPath` 非只读或来源不匹配时被拒。
- [x] **跨工程防串连与显式迁移**：同一工程换新容器恢复成功；另一份客户工程挂载到相同 `/ros2_ws` 共用 `hostStateDir` 时默认恢复被拒（`session_recovery_failed`），显式设 `allowWorkspaceRebind: true` 后可安全迁移。
- [x] **删除互斥与只读历史分离**：容器未启动时 `listSessions` / `getSessionMessages` / `hasPersistedSession` 经 `hostStateDir` 正常只读返回；`deletePersistedSession` 在容器未运行时报 `runtime_unavailable`，在会话活跃持锁时报 `session_busy`。
- [x] **提交前宿主复核回执**：`submit_result` 指向非绑定子卷或符号链接越界文件时，工具在同一轮向模型返回错误供自修正；修正为合法绑定挂载文件后同轮成功完成。
- [x] **断线三态对账**：分别在请求准入前、准入后执行中、终态已写入 JSONL 但未转发回宿主三个时间点断开连接，验证宿主分别表现为 reject 准入 Promise、`run.completed(interrupted)`、以及与落盘一致的 `run.completed(completed/failed/cancelled)`；同时覆盖无 `hostStateDir` 时的受限对账诊断。
- [ ] **结构化退出码、`setupScript` 诊断与技能扫描取消**：分别验证命令非零退出码（1 与 2）、信号取消与审批拒绝的 `tool.completed.execution` 字段；验证 `setupScript` 报错时独立捕获脱敏 `stderr` 且无法覆盖 `IS_SANDBOX`；验证慢挂载下 `listSkills` 超时与 `AbortSignal` 取消生效且不阻塞控制面。（注：已测 `exitCode` 0 与 2、`setupScript` 非零退出 `stderr` 捕获、`target.env.IS_SANDBOX` 拒绝与 `listSkills` 的 `AbortSignal` 取消；其余子项待补测。）
- [x] `HostLlmProxy` 错误 token 401、非白名单路径拒绝、SSE 流式转发与 `llm.abort` 取消单测通过；现有本机模式单元与集成测试零回归（macOS 本机 `vitest run`：32 passed | 2 个平台条件文件 skipped〔`runtimeProcessTree.e2e.test.ts` 4 用例、`sdkWindowsLongPath.e2e.test.ts` 2 用例〕，共 303 passed | 7 skipped〔含 `skillCatalog.test.ts` 1 用例〕）。

#### B. 通用 Docker 容器集成验收
- [ ] 在真实 Linux glibc 容器（含 `--network none` 物理断网配置）下，以强制只读 `/opt/loom:ro` 与可写状态目录启动会话，核验运行用户对状态目录可写，完成问答、只读镜像检索、编辑编译与提交前产物复核全流程。（注：`node19` 上已完成 `--network none` 建会、`/opt/ros/jazzy` 只读检索、`colcon build --merge-install` / `colcon test` 编译测试与 `.so` 提交前复核；容器内 `Edit`/`Write` 工具交互编辑尚未单独跑通。）
- [x] 正常 `dispose()` 与强杀宿主连接触发 `stdin EOF` 两条路径下，容器内 `loom-bridge`、`loom-runtime` 及编译子进程全部退出，既有独立常驻进程继续运行（注：测试容器未传 `--init` 时，`sleep 600` 作为 PID 1 不回收孤儿进程，已退出守卫会留下 1 条 `STAT=Z` `<defunct>` 记录，零活跃残留进程）。
- [x] `npm run pack:delivery` 与交付、品牌洁净门禁全部通过，记录实际包体积变化（`0.4.6 --allow-same-version` 本地验证产出 `bin/linux-x64/loom-bridge` 为 94M、`loom-runtime` 为 100M、`rg` 为 5.2M、`dist/delivery/loom-agent-sdk-0.4.6.tgz` 为 147M；正式对外交付前仍需执行版本递增打包）。

#### C. TB3 容器工作区端到端验收与故障注入验收
- [ ] **前置环境准备**：基于 TB3 Jazzy 镜像创建带 `/opt/loom:ro`、宿主机工作区 `:/ros2_ws:rw` 及宿主机状态目录 `:/var/loom-home/.loom:rw` 挂载的新开发容器（配置 `workspaceRoot: '/ros2_ws'`、`workingDirectory: '/ros2_ws/src/tb3_qywx'`、`setupScript: '/opt/ros/jazzy/setup.bash'`），核验执行用户可读写状态目录并启动无界面 TB3 仿真。
- [ ] **增量开发与配置更新**：真实 Loom 会话读取容器中 `/opt/ros/jazzy` 的规划器头文件与工作区规范，在 `/ros2_ws/src/tb3_qywx/user/packages/` 创建直线规划器插件包，并更新工作区内的 `nav2_bringup` Overlay 启动配置。
- [ ] **构建、测试与取消隔离**：Agent 在 `/ros2_ws` 执行 `colcon build --merge-install` 与 `colcon test`；宿主收到实时 `tool.progress` 输出、`tool.completed.execution` 真实退出码与宿主可打开的测试结果引用；取消用例确认在途构建子进程退出、既有 TB3 仿真进程继续运行。
- [ ] **Overlay 生效与导航验证**：加载 `/ros2_ws/install/setup.bash` 并重启相应仿真节点后，确认 `ros2 pkg prefix --share nav2_bringup` 指向 Overlay、规划器宿主加载新插件类，指定实例的 `ComputePathToPose` 返回符合契约的直线路径，默认 `NavigateToPose` 使用新规划器完成导航到达。
- [ ] **目标失效与挂载替换防回退（反例验收）**：停止目标容器，或将其工作区挂载替换为其他工程目录 / 在产物路径加挂遮蔽 volume，确认 SDK 立即报告目标失效或拒绝导出产物，且宿主机本机上未执行任何原定发往容器的命令或文件修改。
