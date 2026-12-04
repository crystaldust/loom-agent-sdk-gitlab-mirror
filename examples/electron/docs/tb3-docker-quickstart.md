# 在 Electron Demo 开发 TB3 技能

准备 Node.js 20 或以上、本机 Docker、包含 Linux x64 Bridge 的 Loom Agent SDK 本地归档，以及甲方已导入 Docker 的 ROS Jazzy/Nav2 镜像和 TB3 QYWX 工作区。Mac 使用 Colima 时，在启动 Demo 的同一个终端设置 `DOCKER_CONTEXT`，并确保工作区、会话目录和 Demo 安装的 SDK 二进制目录都能被 Docker VM 读取。SDK 和业务镜像保持原有发行方式。

## 安装 Demo 依赖

在 Demo 目录安装配套 SDK 和依赖。使用实际收到的归档路径。

```bash
npm install --no-save --package-lock=false /path/to/loom-agent-sdk.tgz
```

已有开发容器时按下一节连接。第一次从甲方交付展开工作区时，直接进入[首次准备 TB3 工作区](#首次准备-tb3-工作区)。

## 导入 TB3 项目

ZIP 和已解压目录都通过项目的 `release-manifest.json`、`.qywx/qywx.yaml` 和唯一的 Compose Profile 导入。对于 `nav2-jazzy-1.3.14-qywx-example.zip`，Profile 为 `tb3/sim`，镜像以实际的 `compose.yaml` 为准。此示例的 `tb3_nav2` Artifact 只提供演示节点清单，业务镜像提供真实开发依赖。

示例 Profile 把预制件只读挂到 `/opt/tb3_nav2`。`colcon build --merge-install` 在 `/ros2_ws` 执行，将安装树写入工作区的 `/ros2_ws/install`。升级 Demo 后，原 TB3 ZIP 可继续使用。

```bash
npm run start:docker
```

在配置中点击「导入硬件项目 ZIP」或「导入项目目录」，确认自动回填的目录，然后选择 Docker context 并点击「准备 Docker」。TB3 的领域知识来自容器内的 `/qywx-bundle/tb3_qywx/.qywx`，技能目录由其中的 `development/catalog.yaml` 推导。导入的工作区每轮有 30 分钟执行预算。导入包含示例任务的目录或 ZIP 后，启动会话时输入框会载入直线规划器示例任务。运行构建和单测时，在任务末尾要求相应的 Bash 调用显式设置 `timeout: 300000`（5 分钟）。只验证开发时可以把仿真留到后续验收。 [导入结构与工作区说明](../README.md#4-导入硬件项目并准备-docker)

## 连接已有开发容器

先设置配置文件路径。新项目运行 `docker:init` 生成配置，再填写正在运行的容器名、实际宿主工作区和会话目录。已有项目沿用原配置，可直接运行 `docker:check`。

```bash
TB3_PROFILE='/path/to/tb3-demo/docker-profile.json'
npm run docker:init -- "$TB3_PROFILE"
# Edit the profile to match the running container.
npm run docker:check -- "$TB3_PROFILE"
```

`docker:init` 使用 [配置样例](../docker-profile.example.json) 为新项目生成固定的 `workspaceId`。项目重新启动、升级和更换容器时保留该值。`docker:check` 输出容器 ID 和 SDK 版本，无需模型 Key。配置里的宿主相对路径以 JSON 文件所在目录为基准，容器路径使用 Linux 绝对路径。容器须有这三个绑定挂载。

| 用途 | 容器目录 | 权限 |
| --- | --- | --- |
| 源码、构建和交付 | /ros2_ws | 读写 |
| 当前 Demo 安装的 SDK Linux x64 二进制 | /opt/loom | 只读 |
| SDK 会话日志 | /var/loom-home/.loom | 读写 |

使用下面的命令查找 **当前 Demo 安装**的 SDK 挂载源。预检要求宿主 SDK、挂载源和容器 Bridge 版本一致。

```bash
node -p "require('@loom/agent-sdk').getContainerMountSpecs({ targetArch: 'x64' })[0].source"
```

工作区仿真已就绪时，继续[启动 Demo 并运行任务](#启动-demo-并运行任务)。

## 首次准备 TB3 工作区

以下 Bash 命令在 Demo 目录执行。把镜像和客户工作区改为实际输入。收到 `tb3_qywx_bundle` 时，`TB3_SOURCE` 指向其中的 `tb3_qywx/`。按甲方 `simulation-validation.md` 的 Artifact 物化步骤核验并解包，在下面的 `docker run` 中补上 Bundle 到 `/qywx-bundle`、解出的 install 根目录到 `/opt/tb3_nav2` 的只读绑定挂载。ROS、Nav2 与 Gazebo 的运行依赖由业务镜像提供。

```bash
TB3_IMAGE='your-local-tb3-jazzy-image:tag'
TB3_SOURCE='/path/to/customer/tb3_qywx'
TB3_DATA="$PWD/.tb3-local"
TB3_PROFILE="$TB3_DATA/docker-profile.json"
TB3_SDK_BIN="$(node -p "require('@loom/agent-sdk').getContainerMountSpecs({ targetArch: 'x64' })[0].source")"

(
set -e
test -f "$TB3_SOURCE/.qywx/qywx.yaml"
mkdir -p "$TB3_DATA/workspace/src" "$TB3_DATA/workspace/delivery" \
  "$TB3_DATA/workspace/log/ros" "$TB3_DATA/state"
if [ ! -e "$TB3_DATA/workspace/src/tb3_qywx" ]; then
  cp -R "$TB3_SOURCE" "$TB3_DATA/workspace/src/tb3_qywx"
fi
test -e "$TB3_PROFILE" || npm run docker:init -- "$TB3_PROFILE"

docker network inspect tb3-demo-net >/dev/null 2>&1 || docker network create --internal tb3-demo-net
test "$(docker network inspect -f '{{.Internal}}' tb3-demo-net)" = true
docker run -d --init --name tb3-demo --platform linux/amd64 --network tb3-demo-net \
  --user "$(id -u):$(id -g)" --shm-size 1g \
  -e HOME=/tmp -e ROS_LOG_DIR=/ros2_ws/log/ros \
  -e ROS_DOMAIN_ID=113 -e ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST \
  -e GZ_PARTITION=tb3-demo -e LIBGL_ALWAYS_SOFTWARE=1 -e QT_QPA_PLATFORM=offscreen \
  -e SDK_ROOT=/ros2_ws/src/tb3_qywx -e QYWX_DIR=/ros2_ws/src/tb3_qywx/.qywx \
  -e QYWX_WORKSPACE=/ros2_ws -e WORKSPACE_INSTALL=/ros2_ws/install \
  --mount "type=bind,src=$TB3_DATA/workspace,dst=/ros2_ws" \
  --mount "type=bind,src=$TB3_DATA/state,dst=/var/loom-home/.loom" \
  --mount "type=bind,src=$TB3_SDK_BIN,dst=/opt/loom,readonly" \
  --workdir /ros2_ws/src/tb3_qywx "$TB3_IMAGE" sleep infinity

npm run docker:check -- "$TB3_PROFILE"
)
```

启动仿真时先构建客户工作区，随后在 Nav2 启动阶段初始化 AMCL 位姿。坐标对应客户示例的默认出生点。仿真日志保存在宿主的 `.tb3-local/workspace/log/`。

```bash
(
set -e
docker exec -w /ros2_ws tb3-demo bash -ec '
  source /opt/ros/jazzy/setup.bash
  colcon build --merge-install
'
docker exec -d tb3-demo bash -ec '
  source /opt/ros/jazzy/setup.bash
  source /ros2_ws/install/setup.bash
  exec ros2 launch nav2_bringup tb3_simulation_launch.py headless:=True use_rviz:=False \
    > /ros2_ws/log/tb3-demo-simulation.log 2>&1
'
docker exec tb3-demo timeout 30s bash -ec '
  source /opt/ros/jazzy/setup.bash
  ros2 topic pub --times 9 -r 2 -w 1 /initialpose geometry_msgs/msg/PoseWithCovarianceStamped \
    "{header: {frame_id: map}, pose: {pose: {position: {x: -2.0, y: -0.5}, orientation: {w: 1.0}}}}"
'
docker exec tb3-demo timeout 45s bash -ec '
  source /opt/ros/jazzy/setup.bash
  for node in /amcl /bt_navigator /planner_server /controller_server /behavior_server; do
    for attempt in {1..10}; do
      state=$(timeout 3s ros2 lifecycle get "$node" 2>/dev/null) || state=""
      [[ $state == "active [3]" ]] && break
      sleep 1
    done
    if [[ $state != "active [3]" ]]; then
      echo "$node did not become active. Check /ros2_ws/log/tb3-demo-simulation.log." >&2
      exit 1
    fi
    echo "$node: $state"
  done
'
)
```

## 启动 Demo 并运行任务

确认仿真的五个生命周期节点都显示 `active [3]` 后再启动。`docker:init` 生成的 TB3 配置包含 `"runTimeoutMs": 900000`，给单轮留出 15 分钟。已有配置可在顶层补上该值。冷构建或多场景仿真可按实测提高到 `1800000`（30 分钟）。等待审批或回复提问时暂停整轮计时。模型请求和单条 Bash 命令各自计时。

```bash
npm run start:docker -- "$TB3_PROFILE"
```

在另一个终端运行时，使用已核对的配置文件绝对路径，并保持相同的 Docker context。

1. 确认配置抽屉显示 Docker 容器和容器工作区。填写团队提供的 DeepSeek 端点、模型和 API Key，也可以通过已保存的设置或环境变量预设。Key 由宿主模型代理使用。
2. 点击「启动会话」。使用默认按需审批时，在窗口确认本轮需要执行的命令。
3. 复制下面的任务发送给 Agent。报告和日志在宿主工作区的 `delivery/`，也会以文件产物出现在 Demo 的结构化结果中。

> 按当前工作区 QYWX 规范创建 TB3「到点后等待」技能。通过 NavigateToPose 请求显式选择新行为树，抵达后调用 Nav2 原生 Wait 等待 2 秒。编译安装，执行单测和 QYWX 静态检查。编译和测试的 Bash 调用显式设置 `timeout: 300000`，冷构建可根据实测用 `480000` 到 `600000` 毫秒。运行 Gazebo 验证正常到达后等待，以及等待期间取消，记录 Wait 反馈和导航终态。把验收报告和实际日志写入 /ros2_ws/delivery，并用 submit_result 提交。

样例通过 `executionTarget.env.ROS_LOG_DIR` 把 Agent 调用 ROS 的日志写入工作区。普通用户启动的容器只需要对工作区和挂载的会话目录有写权限。每次 Agent 构建后，运行安装产物的命令须重新加载 `/ros2_ws/install/setup.bash`。

打开历史时使用配置中的会话目录。继续会话、扫描容器技能和删除会话要求目标容器在运行。若出现挂载核验错误，先核对 `DOCKER_CONTEXT` 及上述三个绑定挂载。若 Nav2 一直未激活，查看 `tb3-demo-simulation.log`，并确认启动期间向同一个 ROS Domain 发布了初始位姿。

达到轮次预算后 Demo 请求取消本轮。单独启动的仿真由原启动方管理。

## 版本切换

在另一个 Demo 目录安装新版本 SDK，并用该安装生成的二进制目录启动候选容器。复制已有配置到同一个配置目录并改 `containerId`，保留项目 ID 和工作区、成果、会话挂载。分别从对应版本的 Demo 目录运行各自的检查或启动命令。候选通过 `docker:check` 后，关闭旧 Demo 的活跃会话并备份状态，再从候选 Demo 打开原会话验证。回退时关闭候选会话，使用原 Demo、原 SDK 容器和原配置恢复。将源码、会话和产物放在持久化绑定中，切换时可复用这些目录。
