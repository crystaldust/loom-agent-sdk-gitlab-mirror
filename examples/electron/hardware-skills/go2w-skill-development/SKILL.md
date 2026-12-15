---
name: go2w-skill-development
description: QYWX GO2-W 机器狗（Gazebo Harmonic / ROS 2 Humble / BehaviorTree.CPP v4）轻量平台开发护栏与脚本入口。提供核心配置与插件路径、姿态切换防滑防抖原则、1秒离线契约快检及安全仿真重启。
---

# GO2-W 机器狗仿真平台轻量指南

## 1. 核心生效入口（直接读这 3 处，禁止全盘目录普查）
工作区位于 `/bundle`，运行期 `agent_id` 为 `go2w_sim`（命名空间 `/go2w_sim`，服务 `/agent/go2w_sim/{list_capabilities,execute_task}`）：
- `/bundle/src/agent_bt_manager/capabilities/`：
  1. `<capability_id>.xml`：`BTCPP_format="4"`，`main_tree_to_execute` 与 `<BehaviorTree ID="...">` 一致。已注册内置节点见 `/opt/go2w-source/src/agent_bt_manager/include/agent_bt_manager/bt_actions.hpp`（含 `StandDog`、`SitDog`、`SwitchDogGait`、`ApproachGoal`、`ApproachGoals`、`GotoWaypoint`、`GotoWaypoints`、`GeoPosesToOdom`、`PoseTranslation` 等）。
  2. `capabilities_manifest.json`：新增条目的 `platforms` 须包含 `"go2w"`。**严禁在同一参数上同时声明 `required: true` 与 `default`（投影规则禁止必填项带默认值）**：若希望无参或默认可跑，只写 `default`（不写 `required: true`）并给速度/半径/距离参数加 `"min": 0.01`；若要求调用方必传目标点（如 `pose2` 对象 `{"x":1.5,"y":0.0,"yaw":0.0}` 或 `waypoints` 数组），则设 `required: true` 且不写 `default`。
  3. `params_schema.json` 与运行期软链：每次改完 `capabilities_manifest.json` 或新增 `.xml`，直接运行下方 `check-go2w-contract.py --sync`，自动由镜像 `param_rules.py` 重新生成 `params_schema.json` 并调用 `prepare_capabilities.py` 同步到 `/tmp/go2w-sim/capabilities`。

## 2. 物理稳定性、全外廓包络与 BT 端口防坑五条铁律
- **消除 4ms 关节接触颤振/静止倒退并开启三维里程计**：基线 `/bundle/sim/go2w/world.sdf` 默认 `<max_step_size>0.004</max_step_size>` 在 12 腿高刚度位置控制（`p_gain=150`）下会产生轮足接触高频数值颤振并推着机身静止后退，且 `prepare_world.py` 的 `OdometryPublisher` 默认仅输出二维（`z=0`）。**涉及姿态变化、精细直行或高度检查时，必须将 `world.sdf` 的 `<max_step_size>` 改为 `0.002`**，并在 `prepare_world.py` 的 `OdometryPublisher` 参数列表追加整数项 `("dimensions", 3)`（无需另起临时世界试探），随后运行 `go2w-sim-ctl.sh restart`（脚本已内置 `HOME=/tmp` 并自动等待 Nav2 生命周期全部激活；手动调 `gz` CLI 亦须带 `HOME=/tmp`）。
- **整机三维全外廓（`<visual>` 大于 `<collision>`）与刚体首尾余量**：`go2w.urdf` 躯干简化 `<collision>` 盒仅高出 `base_link` `+0.057 m`、半长 `0.188 m`，但真实 3D 外壳网格 `base.dae` 顶高为 **`Z_top_visual ≈ +0.10 m`**（高出碰撞盒 `4 cm`），车头 `Head_upper` 前伸 **`L_front ≈ 0.35 m`**，腿部折叠时后膝关节与后轮向后外伸达 **`L_rear ≈ 0.40～0.44 m`**，全宽约 `0.44 m`（`W_half ≈ 0.22 m`）。**空间受限机动必须按上述真实视觉与连杆全外廓预留 `≥ 5 cm` 净空（严禁只看碰撞不报错而容忍 `base.dae` 3D 网格穿模），进出受限区须分别按前端 `L_front + 0.4～0.7 m` 与尾端 `L_rear + 0.4～0.6 m` 控制变姿点与恢复点，姿态恢复采用小步斜坡平滑过渡防仰头前倾**。
- **`StandDog` 与 `SitDog` 是瞬时同步节点（0ms 返回）**：发指令后 12 个腿关节需约 `2s` 才物理到位。从卧姿起步前须在 `<StandDog/>` 后加固定字面量 `<Sleep msec="2500"/>` 等机身完全站稳再发轮速；结尾在 `<SitDog/>` 后同样加 `<Sleep msec="2500"/>` 等 `SportModeState.mode == 5` 完全趴稳再返回成功。**严禁把 manifest 的 `integer` 黑板键绑给内置 `<Sleep msec="{...}"/>`**（内置端口为 `unsigned int`，与黑板 `int` 类型冲突会被执行器直接拒单）。
- **闭环停稳后再切换卧姿（防“边滑边卧下”）**：导航节点到达半径内底盘仍有残余线速度。切换卧姿前优先使用本 SKILL 随附的闭环停稳插件 `assets/odom-stop-plugin`：复制到 `/bundle/src/go2w_odom_stop_plugin`，用 `scripts/build-plugin.sh` 编译出 `libgo2w_odom_stop.so`，在 `/bundle/sim/go2w/in_container.sh` 的 `agent_executor` 启动参数加上 `-p bt_plugin_dir:=/bundle/install/bt_plugins` 并重启仿真，在 `<SitDog/>` 前放入 `<WaitForOdomStop odom_topic="/go2w_sim/gazebo/odom" linear_mps="0.025" angular_radps="0.06" settle_ms="600" timeout_ms="10000"/>`。
- **短距直线推进防末端左右摆头**：内置单点 `ApproachGoal` 采用双曲率平滑制导律，在接近目标点（`< 0.5m`）时视线角敏感易出现“先左转、又右转”的末端修向摆头。多点远距导航可用 `ApproachGoals`（设 `align_goal_yaw="false"`，已对齐时不启用 `align_first="true"`）；**若需求是“沿当前朝向相对直行 `d` 米”，优先在自定义 BT 动作节点中锁死起始航向 `yaw0` 做定航向直线闭环推进（平滑前向线速度 + 小比例航向阻尼 `Kp * wrap(yaw0 - yaw)`，到点后立即归零轮速）并接 `WaitForOdomStop` 彻底刹停**，轨迹笔直无摆头。

## 3. 标准开发与验证命令（先 1 秒离线快检，再托管实测）

```bash
SKILL_DIR=/qywx-bundle/agent_platform/.qywx/development/go2w/go2w-skill-development
cd /bundle

# 1) 如需闭环停稳或自定义 BT 插件：out-of-tree 编译（勿在同一 plugin_dir 放重复注册的 .so）
source /opt/ros/humble/setup.bash && source /opt/go2w-install/local_setup.bash && source /opt/go2w-release/local_setup.bash
GO2W_BUILD_QUIET=1 bash "$SKILL_DIR/scripts/build-plugin.sh" build \
  /bundle/src/go2w_odom_stop_plugin /bundle/build/go2w_odom_stop /bundle/install/bt_plugins libgo2w_odom_stop.so

# 2) 1 秒离线契约快检（自动同步 params_schema.json 与 /tmp/go2w-sim/capabilities，校验 XML 节点/端口类型冲突）
python3 -B "$SKILL_DIR/scripts/check-go2w-contract.py" <new_capability_id> --sync --plugin-dir /bundle/install/bt_plugins

# 3) 若修改了 world.sdf / prepare_world.py / in_container.sh（如 bt_plugin_dir），安全重启仿真进程组（不杀容器）
bash "$SKILL_DIR/scripts/go2w-sim-ctl.sh" restart

# 4) 实测新能力（从卧姿 go2w_sit 起测正例 + 测非法参数拒绝）与基线回归
/bundle/sim/go2w/in_container.sh task go2w_sit '{}'
/bundle/sim/go2w/in_container.sh task <new_capability_id> '<json_params>'
/bundle/sim/go2w/in_container.sh check
```

实测正例、非法输入拒绝与 `in_container.sh check` 基线回归全部通过后直接输出交付摘要收工。
