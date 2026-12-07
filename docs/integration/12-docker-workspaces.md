# 12. Docker 工作区接入

把 Agent 工具放到已有 ROS、编译器和仿真依赖的 Linux 容器时，在 Electron 主进程或 Node.js 宿主创建会话，并传入 `executionTarget: { kind: 'docker', ... }`。SDK 使用本机 Docker CLI 核验目标和挂载，在容器中启动 Bridge 与 Runtime。宿主继续负责会话、审批、事件及产物展示。

省略 `executionTarget` 或传入 `{ kind: 'host' }` 时使用宿主模式。Docker 模式要求指定的容器已运行，容器、镜像或挂载核验失败时会结束本次启动。

## 1. 准备容器与挂载

当前交付包包含 **Linux x64** 容器组件，目录中有 `loom-bridge`、`loom-runtime` 和 `rg`。Docker 镜像使用 `linux/amd64`，甲方 TB3 制品为 x86_64。宿主机的 CPU 架构与容器镜像架构分别检查。业务镜像需提供 SDK 二进制运行所需的 Linux 环境，以及工作区所需的编译和运行依赖。目标设备先核对架构、ELF 执行策略和挂载是否允许执行，再在实际容器中运行下文预检。

| 挂载内容 | 容器路径示例 | 读写要求 |
|---|---|---|
| 业务工作区 | /ros2_ws | 读写绑定挂载，传入 executionTarget.mounts |
| 当前宿主 SDK 的 Linux 二进制目录 | /opt/loom | 只读绑定挂载，目录内保留三个可执行文件 |
| 持久化会话状态 | /var/loom-home/.loom | 配置 hostStateDir 时使用读写绑定挂载，目录由容器执行用户读写 |
| 已发布 SDK、客户资料或技能目录 | 由业务镜像和容器配置决定 | 可按实际需要设置只读挂载 |

`getContainerMountSpecs({ targetArch: 'x64', hostStateDir })` 返回 SDK 二进制和状态两类挂载描述。每项含 `source`、`target`、`readOnly` 与 `purpose`。省略 `hostStateDir` 时只返回 SDK 二进制挂载。宿主应用把这些描述交给自己的容器启动入口，并自行声明业务挂载。

下面用已经安装 SDK 的 Node.js 项目准备一个 TB3 开发容器。用已经导入 Docker 的业务镜像，并将示例路径换成实际目录。工作区已有 `src/tb3_qywx`，其他 SDK 或仿真资源按镜像的交付说明绑定。

以下示例用固定项目 ID。接入新项目时，用宿主持久化的项目 ID 替换 `tb3-dev-local`，以后重启、换容器和升级都沿用同一值。已有项目沿用原值。原配置省略 ID 时，跳过下面的 ID 设置行，并在加载会话配置前执行 `unset TB3_WORKSPACE_ID`，保持原有会话绑定。

```bash
export TB3_IMAGE='your-local-tb3-jazzy-image:tag'
export TB3_WORKSPACE='/workspace/tb3/ros2_ws'
export TB3_STATE='/workspace/tb3/agent-state'
export TB3_WORKSPACE_ID='tb3-dev-local'
mkdir -p "$TB3_STATE" "$TB3_WORKSPACE/delivery"
TB3_SDK_BIN="$(node -p "require('@loom/agent-sdk').getContainerMountSpecs({ targetArch: 'x64' })[0].source")"

docker run -d --init --name tb3-dev --platform linux/amd64 --network none \
  --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$TB3_WORKSPACE,dst=/ros2_ws" \
  --mount "type=bind,src=$TB3_STATE,dst=/var/loom-home/.loom" \
  --mount "type=bind,src=$TB3_SDK_BIN,dst=/opt/loom,readonly" \
  "$TB3_IMAGE" sleep infinity
```

默认宿主代理模式可在 `--network none` 的容器中通过容器回环访问模型代理。业务程序如果依赖 Docker 网络，自行配置网络。用 Colima 或 Docker Desktop 时，宿主路径必须对 Docker VM 可见，运行 Demo 与执行 Docker 命令时使用同一个本机 Docker 引擎。

挂载核验使用**覆盖目标路径的最深挂载**。例如，若在读写绑定的 `/ros2_ws` 下另挂一个 Docker volume 到 `/ros2_ws/delivery`，该目录就无法作为可映射的输出目录。升级 SDK 后，按新安装位置与版本重新核对 `/opt/loom` 挂载。

## 2. 创建与恢复会话

下例在宿主代码中声明执行目标。业务路径均使用容器内的 POSIX 绝对路径，挂载的 `hostPath` 和 `hostStateDir` 使用宿主目录。

```ts
import { type DockerExecutionTarget, type SessionOptions } from '@loom/agent-sdk'

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

export const executionTarget: DockerExecutionTarget = {
  kind: 'docker',
  containerId: 'tb3-dev',
  workspaceId: process.env.TB3_WORKSPACE_ID?.trim() || undefined,
  mounts: [{ hostPath: requiredEnv('TB3_WORKSPACE'), containerPath: '/ros2_ws' }],
  hostStateDir: requiredEnv('TB3_STATE'),
  workingDirectory: '/ros2_ws/src/tb3_qywx',
  setupScript: '/opt/ros/jazzy/setup.bash',
  env: { ROS_LOG_DIR: '/ros2_ws/log/ros' },
}

export function sessionOptions(onEvent: SessionOptions['onEvent']): SessionOptions {
  return {
    executionTarget,
    workspaceRoot: '/ros2_ws',
    outputDir: '/ros2_ws/delivery',
    permissionMode: 'default',
    model: {
      protocol: 'anthropic-messages',
      baseUrl: requiredEnv('AGENT_MODEL_BASE_URL'),
      model: requiredEnv('AGENT_MODEL_NAME'),
      apiKey: requiredEnv('AGENT_MODEL_API_KEY'),
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
    },
    onEvent,
  }
}
```

将 `sessionOptions(onEvent)` 传给 `createAgentSession()` 或托管器的 `replaceSession()`。宿主按 [07 提问与审批回填](07-interactions-and-human-in-the-loop.md) 投递审批事件并回填结果。继续历史会话时，用相同的执行目标、工作区与 `userId`，向 `resumeAgentSession()` 或托管器的 `resumeSession()` 同时传入 `sessionId`。变更目标、工作目录或资料目录通过新建或恢复会话生效。

集成宿主可在配置交付或版本切换前调用 `checkDockerWorkspace()`。它使用真实容器与 Bridge 验证版本、绑定挂载及执行用户的目录访问权限，无需配置模型。输出目录按传入的 `outputDir` 检查。预检在调用结束后释放自己的 Bridge。ROS 初始化脚本、Runtime 与模型连通性在实际会话中验证。

```ts
import { checkDockerWorkspace } from '@loom/agent-sdk'

const ready = await checkDockerWorkspace({
  executionTarget,
  workspaceRoot: '/ros2_ws',
  outputDir: '/ros2_ws/delivery',
})
// ready.containerId, ready.sdkVersion
```

用 `onStartupProgress` 展示握手、创建和恢复等阶段，启动预算与模型请求预算分别配置。详见 [02 初始化与配置](02-initialization-and-configuration.md)。

Docker 会话先等待 Bridge 握手，再等待容器内 Runtime 完成握手及会话打开。Bridge 握手和 Runtime 握手各自使用 `runtimeTimeouts.initializeMs`，默认各 30 秒。宿主等待会话打开的期限为 Runtime 握手预算加相应的新建或恢复预算，再加 5 秒通信余量。带会话 ID 的 `create_or_resume` 取新建和恢复预算中较大的值。`setupScript` 的 15 秒采样期限和工作区预检分别计时。

| 配置 | Docker 模式语义 |
|---|---|
| containerId | 已运行容器的名称或 ID。SDK 核验后将本次会话固定到完整容器 ID |
| workspaceRoot | 容器内工作区边界，须位于经核验的读写绑定挂载 |
| workingDirectory | 容器内 Runtime 的初始工作目录，位于 workspaceRoot 内。TB3 可从 src/tb3_qywx 起步，同时保留整个 ros2_ws 工作区 |
| outputDir | 可选容器产物目录，须由已声明的读写绑定挂载覆盖。可以独立于 workspaceRoot，目录内文件工具读写免审批 |
| domainKnowledgeDir、skillsDirs | 容器内资料和技能目录。SDK 文件工具在目录内读写免审批，实际写入由容器用户和挂载权限决定 |
| setupScript | 宿主选定的可信容器脚本，启动时采样环境。优先使用镜像内置或只读挂载的脚本 |
| env | 业务环境变量键值。HOME、IS_SANDBOX、SDK 保留变量和模型凭证由宿主管理 |
| bundleMountPath、stateHomeDir | 可选，分别默认为 /opt/loom 和 /var/loom-home。改变时须同步变更容器挂载和启动配置 |
| user、dockerBinary | 可选，指定 docker exec 的用户与宿主 Docker CLI 路径。省略 user 时沿用容器的默认用户 |

Bridge 从容器 `/` 启动并采样 `setupScript`。脚本加载的资源应使用绝对路径或相对脚本自身定位。Runtime 和工具使用会话的初始工作目录。技能构建后如需使用新安装的 ROS Overlay，在相应命令中加载工作区的 `/ros2_ws/install/setup.bash`。非 root 容器中可用 `ROS_LOG_DIR` 将 ROS 日志写入工作区。经其他命令单独启动的仿真进程由启动入口设置对应环境。

## 3. 网络、审批与进程归属

- **`networkMode: 'host-proxy'`（默认）**：宿主向配置的模型端点发请求，模型 API Key 留在宿主。配置最终服务地址，宿主代理拒绝 HTTP 重定向。官方 DeepSeek 的思考开关按真实模型地址执行，与宿主直连模式一致。
- **`networkMode: 'direct'`**：容器内 Runtime 直接访问模型端点，模型凭证随会话配置进入容器。宿主需确认容器对应的网络、证书和凭证使用约定。
- **工具与权限**：读写、搜索、技能与 Bash 均在目标容器中发生。按需审批和受保护路径规则见 [06 工具与权限](06-tools-and-permissions.md)。宿主应显示 `session.getState().permissionMode` 的实际值。使用 root 且未显式声明可信沙箱时，免审批会降为按需审批。只有宿主已经确认容器隔离可信时才使用 `assumeSandbox: true`。
- **宿主网页工具**：若会话配置网页回调，Runtime 将受限网页请求经 Bridge 交给宿主执行。容器可以继续使用断网模式。宿主配置变更在新建或恢复会话时生效。
- **进程归属**：`cancel()` 用于取消轮次，`dispose()` 用于释放该会话及 SDK 所持有的 Runtime。业务容器、仿真和外部服务由其启动方管理。容器停止时，宿主应在目标恢复后重新核验并打开会话。

Electron 由主进程持有 Docker 配置、会话和模型凭证。渲染层通过 Preload 调用任务、审批和历史白名单接口。SDK 包内 `bin/**` 需解包为可绑定的物理文件。源码随附的 Electron Demo 提供 `docker:init`、`docker:check` 和 `start:docker`。Demo profile 可选 `runTimeoutMs`，默认每轮 300000 毫秒，等待审批或提问回填时暂停计时。启动、模型请求和工具自身的超时按各自配置或 Runtime 规则生效。桌面二次打包见 [10 Electron IPC 与部署](10-electron-ipc-and-deployment.md)。

## 4. 历史、续聊与删除

Docker 持久化会话绑定容器内工作区根、对应的宿主实际目录以及可选 `workspaceId`。同一工作区换容器后可用原绑定恢复。跨工作区恢复默认失败，只有宿主明确启用 `allowWorkspaceRebind: true` 的恢复调用可执行迁移。

为新项目生成一次 `workspaceId` 并写入项目配置，容器替换、应用升级和重启时继续使用同一值。已有项目保留原值，包括原来省略 ID 的情况。若需移动宿主实际目录或给旧项目补 ID，先按旧配置和原 `userId` 保存待迁移的 `sessionId` 列表，释放会话并备份状态目录。随后使用目标配置逐个 `resumeAgentSession()`，仅在这次调用的 `executionTarget` 传 `allowWorkspaceRebind: true`。关闭已迁移的会话后，使用常规配置核对目标历史和旧工作区的访问结果。绑定按会话更新，批量操作中断后可从记录的 ID 继续。

```ts
import {
  deletePersistedSession,
  getSessionMessages,
  hasPersistedSession,
  listSessions,
  listSkills,
  type DockerExecutionTarget,
} from '@loom/agent-sdk'

export async function readWorkspace(
  executionTarget: DockerExecutionTarget,
  workspaceRoot: string,
  sessionId: string,
) {
  const scope = { executionTarget, workspaceRoot }
  const list = await listSessions({ ...scope, limit: 20 })
  const exists = await hasPersistedSession({ ...scope, sessionId })
  const messages = exists ? await getSessionMessages({ ...scope, sessionId, limitTurns: 30 }) : undefined
  return { list, messages }
}

export function scanWorkspaceSkills(executionTarget: DockerExecutionTarget, skillsDirs: string[]) {
  return listSkills({ executionTarget, skillsDirs })
}

export function removeWorkspaceSession(
  executionTarget: DockerExecutionTarget,
  workspaceRoot: string,
  sessionId: string,
) {
  return deletePersistedSession({ executionTarget, workspaceRoot, sessionId })
}
```

配置 `hostStateDir` 后，列表、查存在和预览可在容器离线时通过宿主绑定目录查询。常规界面同时传 `executionTarget` 与实际 `workspaceRoot`，让 SDK 按工程过滤。省略历史查询的 `workspaceRoot` 时，SDK 只能用唯一的可写挂载目标作为工作区根。多个可写挂载或挂载的子目录都应显式传入工作区根。若会话配置了 `userId`，这些操作也需要传同一值。

未指定 `hostStateDir` 时，SDK 通过运行中的容器查询历史。容器重建后能否恢复取决于原状态目录是否保留。

删除与技能扫描须连接运行中的容器。删除持有会话排他锁时再次校验工作区归属。仍被占用时返回 `session_busy`，删除返回 `false` 表示此次未删除存档。分页与续聊界面见 [11 会话历史与隔离](11-session-history-and-isolation.md)。

## 5. 工具事件与宿主产物

- Bash 执行期间通过 `tool.progress.outputDelta` 提供有界的 stdout 和 stderr 增量，与 `tool.started` 使用相同的 `toolUseId`。用 `outputPreview` 展示结束时的预览，并从 `tool.completed.execution` 读取退出码、信号、超时或取消字段。静默期间工具继续按命令期限运行。字段与示例见 [05 工具执行事件](05-events-and-message-formats.md#53-工具执行事件)。
- Agent 通过 `submit_result` 提交文件，SDK 核验容器真实路径、绑定挂载及宿主映射。成功的 `RunResult.files[].path` 是宿主路径，`containerPath` 保留容器路径。宿主打开或复制产物使用 `path`。
- 容器侧的行业资料引用与技能元数据使用容器路径。界面应通过已知业务挂载处理需要打开的资料，产物直接使用经过核验的文件引用。相关约定见 [04 输入与成果](04-inputs-outputs-and-results.md)。

## 6. 升级与回退

1. 保留现用 Demo 或宿主应用与 SDK 的安装目录、实际镜像版本和启动参数。另建候选安装目录，将新 SDK 归档安装到候选目录，并从该安装解析 `getContainerMountSpecs()` 的二进制路径。
2. 启动候选容器，使用独立容器名与新 `/opt/loom` 绑定。候选配置沿用原项目 ID、实际工作区、容器工作区根、产物路径、`hostStateDir`、执行 UID 和 `userId`。保留两份配置，保证相对路径解析到相同的宿主目录。候选容器先执行预检，预检通过后再接入业务。
3. 停止接收新任务，等待现有会话关闭。按客户运维流程备份原状态，并由仿真启动方安排需要独占工作区的编译或仿真。用候选版本恢复同一个 `sessionId`，检查历史并验证实际工具和产物。
4. 回退时先关闭候选会话，再用保留的宿主 SDK、容器二进制和旧配置继续。切换保留源码、交付目录和会话目录。跨版本续聊在切换前用真实归档验证。如果目标旧版本无法读取新写入的状态，另行保存候选状态，用切换前的会话副本恢复。

## 7. 首次接入核对与排障

| 现象 | 核对项 |
|---|---|
| 找不到 Docker、容器或 Bridge，出现 runtime_unavailable | 同一终端检查 Docker CLI 与当前 context。核对容器在运行、镜像是 Linux x64、/opt/loom 是当前 SDK 目录的只读绑定挂载 |
| 升级后预检失败 | 用新安装的 SDK 解析挂载源，核对容器版本。确认执行用户和容器挂载策略允许执行 Bridge |
| 工作区或输出目录无法核验 | 对比 Docker 实际挂载源与 executionTarget.mounts。查看目标下方是否存在覆盖路径的 volume 或只读挂载 |
| 非 root 用户无法启动或创建 ROS 日志 | 检查工作区、状态目录权限及执行 UID。ROS_LOG_DIR 指向工作区中的可写目录 |
| 容器可启动但模型请求失败 | host-proxy 检查宿主的模型端点、凭证和最终 URL。direct 检查容器网络与证书 |
| 续聊失败或列表缺少会话 | 核对 workspaceRoot、宿主绑定源、workspaceId、hostStateDir 和 userId。状态目录与目标工程均正确后再重新打开 |
| 命令没有生成可打开的成果 | 核对 Bash 退出状态和 submit_result 的结果，确认文件在可映射的读写绑定下 |

目标环境验收时，从 Electron 主进程创建会话，执行一次读取、带审批准入的编译或测试，再提交一个文件并从宿主打开。随后重建同一工作区的容器并恢复会话，检查跨工程历史隔离和取消确认。TB3 的实机与仿真验收沿用业务工作区的规范。

---

上一章：[11. 会话历史、恢复与多账户隔离](11-session-history-and-isolation.md)
