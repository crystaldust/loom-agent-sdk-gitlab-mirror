# GO2-W 仿真验收

## 启动与就绪

从当前 QYWX Profile 和启动脚本确认工作区、ROS namespace、`agent_id` 和 Gazebo partition。用仿真托管入口查询目标实例，按需启动。检查世界服务有响应、`/clock` 在推进、里程计与姿态数据新鲜、任务服务可用。导航任务还要确认 LiDAR、`odom → base_link`，并在预检总时限内等待 Nav2 lifecycle 进入 `active`。等待失败时记录缺失项和最后观测到的状态。

判断起卧就绪时同时看适配器状态和 Gazebo 机身姿态。需要观察画面时，再连接 VNC 并打开对应世界的 Gazebo 客户端。

失败后重新摆位时，平面复位只设位置和朝向。若适配器显示站立，但实际机身仍低或关节未恢复，先用当前 Profile 的姿态恢复入口或受控冷启动恢复，再摆位，并重新确认连续站稳。运动未开始且轮速命令为零时仍有漂移，先核对当前加载的 SDF、机身与关节反馈、仿真步长和位置控制增益。调整时保留同场景对照，测 RTF 和实际站稳窗口。

## 提交与验收

### 时钟及停稳预检

启仿真后，在执行第一个长动作前运行 `preflight.py --motion`，用 ROS `/clock` 对单调墙钟测 RTF，并从连续机身里程计确认站立与低速。低姿态动作另外验证实际机身高度和姿态。传入已在当前执行器生效的 `--stop-wall-s` 时，报告按实测 RTF 估算墙钟等待可覆盖的仿真时间。预算提示用于优先检查，运动验收仍逐帧核对终态前的连续低速窗。

检查行为树退出节点的时钟及条件。固定 `Sleep` 依赖当前负载，临时扩展等待后重跑原判据。已有连续低速节点时，核对实际注册、时钟、端口默认值与断流后停轮，再验证用例。发生回拨、过阈或采样间断时重新累计有效窗口。

### 距离调整与双向验收

复用演示入口的参数计算方式。驱动是 Python 脚本，接收能力 ID 与方向 `1` 或 `-1`，输出一行 `kind=submitted` 的 JSON，其中保存 `capability`、`mission`、实发 `params.target_pose` 和执行器 `response`。验收脚本独立订阅真实机身里程计、站姿与任务状态。现有入口符合该契约后可以直接调用。

```bash
python3 "${LOOM_SKILL_DIR}/scripts/demo-acceptance.py" smoke --driver sim/go2w/demo/run_motion.py
python3 "${LOOM_SKILL_DIR}/scripts/demo-acceptance.py" run --driver sim/go2w/demo/run_motion.py \
  --distance-m 2 --output delivery/demo-acceptance
```

离线冒烟检查驱动语法、任务收据和 JSON 判定的正反例。仿真入口保存每个驱动的标准输出、错误输出、退出码和独立原始帧。按用户的距离和容差传入 `--distance-m`、`--tolerance-m`，能力 ID 可用 `--forward-capability`、`--backward-capability` 覆盖。若驱动本身支持用不同距离调参，先按任务需求配置，再按相同值验收。审计已保存的帧用 `audit --forward PATH --backward PATH --distance-m N`。从失败报告选首个失败判据，保留旧运行目录。输出经 `tee` 时，调用器设置 `set -o pipefail` 以保留非零退出码。

- 用当前 Bundle 的任务入口提交，沿用它配置的 ROS、overlay 和能力目录。在支持直接调用的 Profile 中，`check.py <capability_id> <params>` 验证单项能力，无参数会运行起卧和步态检查。
- 记录 `mission_id`、节点事件和任务终态。等待超时且任务仍在运行时按 ID 取消，并核实该任务已进入终态再提交下一轮。短任务遥测缺帧时按同一 ID 核对执行器日志。
- `StandDog` 和 `SitDog` 的 SUCCESS 表示请求被接受。确认实际起卧时看机身姿态及稳定性。导航验收记录起止位姿、实际经过的航点、切点速度和结束速度。起卧衔接改动用同一个实例覆盖「卧下 → 起身 → 导航」。
- 验收「停稳后卧下」时，从同一仿真时轴对齐到点事件、Gazebo 机身速度、卧下命令和最终关节状态。用卧下命令之前连续的新鲜样本核对停稳窗口，再检查卧姿。用缺失或停止更新的速度源覆盖超时分支，核实执行器收尾且没有发出卧下命令。
- 仿真较慢时，分别记录启动到就绪、就绪到提交、提交到终态的墙钟耗时。从目标世界的统计计算同一时段的实时因子 `Δsim_time / Δreal_time`。批量运行可用当前 Profile 的无界面模式，保留导航所需的 LiDAR 渲染。
- 将任务记录和采样文件放进可写工作区。恢复前保存执行器、Nav2、Gazebo、适配器及桥接的相关日志，确认进程归属后通过托管入口管理该实例。同一实例由托管入口维护一套 Nav2。

## 低姿态通过有碰撞的障碍

1. 从当前 Profile 的桥接配置对照 Gazebo Transport 源话题和 ROS 目标话题。用容器内的 `ros2 topic info --verbose` 和实际消息验证名称、类型和 QoS。需要机身高度、roll 或 pitch 时，确认 Gazebo 的机身里程计发布三维数据，例如 OdometryPublisher 的 `dimensions=3`。
2. 先从洞口前已对齐的自由空间测试。用实际碰撞几何验证净高低于站姿碰撞外廓。选择目标点时为车身全长和停止容差留余量。
3. 记录站立基线、降姿态和低速通行。按同一时间轴核对世界里的位移、高度、俯仰与顶板前后沿。验收区间从前伸碰撞体开始重叠顶板到机身尾部完全离开。停稳后需要恢复站姿时，确认恢复发生在洞外。
4. 如果在入口附近失去进度，比较车头碰撞外廓、顶板前沿、行驶姿态和轮子接触情况。先在开阔地测量稳定的低姿态和移动中的包络，再调整姿态或场景并复跑。核对顶板仍能阻挡正常站姿。

## 脚本输入和输出

- 用 Profile 启动仿真。GO2-W Humble 测试镜像运行脚本前加载 `/opt/ros/humble/setup.bash`、`/opt/go2w-install/local_setup.bash`、`/opt/go2w-release/local_setup.bash`。仿真托管入口负责启动和停止进程。
- [预检](../scripts/preflight.py)默认查 `go2w_training`、`/go2w_sim`、`go2w_sim`。用 `--world`、`--namespace`、`--agent-id` 选择其他实例。若桥接改名，用 `--odom`、`--joints` 指定 ROS 消费端话题。失败退出码为 1，输出包括每项检查、发布者数量和可用样本；跳转到失败的那一环，避免用反复重启替代诊断。
- [插件构建](../scripts/build-plugin.sh)保留 `configure.log` 和 `build.log`。编译成功后通过工作区 launcher 把路径交给执行器，`verify` 使用当前启动日志核对成功载入指定库。共享库构建成功后，再用预检的 `--capability` 检查枚举。行为树 ID 要避开已注册的节点名。
- [动作验收](../scripts/verify-motion.py)使用任务服务，并输出任务 ID、终态、带时间的采样和独立判据。基线必须静止且有三维机身里程计。顶板用标准 GO2-W 碰撞外廓和实际 SDF 的静态盒子评估，当前洞口验收假设从 `+x` 方向穿越。开阔地无需 `--roof`。用 `--min-drop`、`--min-advance`、`--max-stop-speed` 和 `--stop-window` 指定本次验收边界。每次试跑使用单独的 `--output` 路径。

低顶板动作先用 `--motion --require-3d --require-joints`。就绪回执与带顶板矩阵入口均会检查连续低速和高度稳定。机身高度使用最近至少 3 秒仿真时间的连续站姿里程计，窗口内最高和最低相差至多 2.5 毫米。没有足够的新鲜样本或窗口断流时，`standing_height_stable` 为 false。在水平速度达标而高度仍变动时，先查站姿恢复和仿真参数，对照 `standing_height_span_m` 复测。在姿态稳定前保持停止提交动作。

### 批量验收与续跑

从当前 Bundle 根目录运行。已经完成的单次验证无需重写为新的 Shell 流程。

```bash
suite="${LOOM_SKILL_DIR}/scripts/verify-suite.py"
matrix="${LOOM_SKILL_DIR}/assets/crawl-acceptance.json"
python3 "$suite" --matrix "$matrix" --plan
python3 "$suite" --workspace "$PWD" --matrix "$matrix"
python3 "${LOOM_SKILL_DIR}/scripts/resume_record.py" show
```

- [低顶板示例矩阵](../assets/crawl-acceptance.json)覆盖默认通行、重新摆位、入口过近、短距离和近退出点、垂直净空不足、两次断流和重启复测。用例的摆位、参数、阈值和日志判据都属于当前场景。复用到其他场景时调整矩阵，故障注入仅在隔离仿真世界中执行。
- 批量脚本按 GO2-W Humble Profile 自动加载 overlay，可用重复的 `--setup` 指定其他 overlay。默认使用 `/tmp/go2w-sim/world.sdf` 和同目录的执行器日志。用 `--world-sdf`、`--executor-log`、`--plugin`、`--supervisor`、`--partition`、`--namespace` 等参数匹配当前 Profile。
- 每个用例保存 `motion.json`、`motion.log` 和对应执行器日志。轨迹中 `samples` 的 `t`、`joint_samples` 的 `t` 是仿真秒，`wall` 是单调墙钟秒。位置用米，欧拉角和关节角用弧度，轮角保留原始反馈。报告包含实际净空、停稳窗口、恢复站姿误差和实时率。
- 预期被拒的用例仍需核对执行器的失败原因、任务终态、停轮和姿态。断流用例暂停已选仿真世界，要求按墙钟限时退出，然后恢复并重启隔离仿真。批量脚本退出码 0 表示所有用例符合预期，1 表示用例失败，2 表示配置或预检失败。
- 冻结指定动作阶段时，在用例参数里给该阶段留出足够的注入时间，保留正常用例的默认行为。用目标节点的错误日志核对冻结实际命中的阶段。记录暂停请求到保护触发的总时间，并用仿真时钟或节点日志另核对实际冻结持续时间。
- 按相同参数重新调用并附加 `--resume`，跳过同一工作区、Profile、矩阵、实际世界、有效能力配置及插件哈希下已通过的用例。配置目录可用 `--capabilities-dir` 指定。不同构建或能力配置用 `--output` 指定新的记录目录，可通过续跑记录工具的 `--file` 读取。`--evidence` 保存当前 Bundle 内已有文件的相对路径。
- 材质验证先检查实际加载的 SDF 和关联网格，再单独用 Gazebo 取帧。回放使用已保存的位姿和关节仿真时间戳，沿用实际视觉定义，保留停稳后的站姿段。

## Electron GO2-W Profile 示例

此例用于带 `/opt/loom-desktop` 的 `go2w/gazebo` Profile。示例工作区为 `/bundle`，`agent_id` 为 `go2w_sim`。先确认当前实例的路径和命名。

```bash
python3 /opt/loom-desktop/go2w-sim.py status
python3 /opt/loom-desktop/go2w-sim.py start  # 需要启动时
gz service -s /gazebo/worlds --reqtype gz.msgs.Empty --reptype gz.msgs.StringMsg_V --timeout 5000 --req ''
gz model -m go2w -p
ros2 lifecycle get /go2w_sim/bt_navigator
python3 /opt/loom-desktop/show-gazebo.py   # 需要 GUI 且世界已加载时
```

确认世界服务返回预期世界。此例的里程计和适配器状态为 `/go2w_sim/odom` 和 `/go2w_sim/sport/state`，其中 `mode=1`、`2`、`5` 分别表示站立、过渡和卧下。任务状态和事件见 `/agent/go2w_sim/agent_state` 与 `/agent/go2w_sim/task_events`。若需要定位日志，从托管入口确认日志目录，此例为 `/tmp/go2w-sim`。

下面的目标只适用于接近原点且朝向 `+x` 的空旷起点。其他起点按实际位姿换算。

```bash
bash /bundle/sim/go2w/in_container.sh task go2w_forward_sit \
  '{"forward_waypoint":{"x":2.0,"y":0.0,"yaw":0.0}}'
bash /bundle/sim/go2w/in_container.sh cancel "$mission_id"  # 已取得任务 ID 且需要取消时
```

## 在测试 Bundle 加载停稳节点

先核实当前二进制支持 `bt_plugin_dir`。把 [示例插件的构建文件](../assets/odom-stop-plugin/CMakeLists.txt) 和同目录源码复制到测试工作区。用执行器所在镜像和同一组 ROS、执行器 overlay 构建。在测试 launcher 启动执行器的 ROS 参数中加入 `-p bt_plugin_dir:=<插件目录>`，并从执行器日志核实该 `.so` 已加载。

```bash
cmake -S "$plugin_source" -B "$plugin_build" -DCMAKE_LIBRARY_OUTPUT_DIRECTORY="$plugin_dir"
cmake --build "$plugin_build"
```

如果 CMake 报 `Threads` 探测失败，先看实际编译器错误。通过 ccache 构建时确认缓存目录可写，或在临时容器关闭 ccache 并换新的构建目录。


## 构建和就绪回执

用当前 Profile 的 ROS 及执行器 overlay 构建。运行 `GO2W_BUILD_QUIET=1 bash "${LOOM_SKILL_DIR}/scripts/build-plugin.sh" build <源码目录> <构建目录> <插件目录> <库名.so>`。构建回执保留配置和编译日志、真实退出码及首条错误。产物记录路径、更新时间和 SHA-256。首次编译用 `exit_code=0` 且 `artifact.rebuilt=true` 的回执。增量构建可以复用未变化的产物，前提是回执与同一工作副本和构建目标匹配。

配置托管执行器的 `bt_plugin_dir` 和项目世界后，运行以下入口取得就绪回执。托管实例已启动且输入仍匹配时只用 `--ready`。需要应用新世界、能力配置或插件时，加 `--restart` 才会重启该 Bundle 自己的托管仿真。

```bash
python3 "${LOOM_SKILL_DIR}/scripts/verify-suite.py" \
  --workspace "$PWD" --matrix sim/go2w/acceptance/crawl-acceptance.json --ready --restart
```

回执在 `delivery/acceptance/readiness-receipt.json`。它记录 overlay、真实站稳和 RTF、三维机身里程计、关节、能力枚举、当前执行器启动日志、加载结果及世界、能力、插件指纹。自定义 Profile 用 `--setup`、`--supervisor`、`--world-sdf`、`--executor-log`、`--capabilities-dir` 等传实际值。保持当前 Bundle、世界、能力和插件一致，按失败检查项继续取证。

开阔地短程冒烟通过后直接按项目矩阵运行。首个带顶板正例用矩阵的摆位、实发参数和完整判据记录证据。它失败时批量入口停在该用例，保留轨迹和终态。修复后按指纹决定续跑或打开新的证据目录。
