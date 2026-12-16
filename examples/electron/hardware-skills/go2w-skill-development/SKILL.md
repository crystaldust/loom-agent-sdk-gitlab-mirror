---
name: go2w-skill-development
description: 宇树 GO2-W 机器狗模组技能开发指南：提供能力清单与行为树外部插件契约、标准运控接口与整机三维外廓约束，以及1秒离线契约快检和 SITL 仿真验收入口。
---

# 宇树 GO2-W 模组技能开发轻量指南

## 1. 平台能力与控制通用契约（实机与仿真共用，禁止全盘普查）
工作区位于 `/bundle`，能力通过 `agent_executor`（`vehicle_adapter:=go2w`，服务 `/agent/<agent_id>/{list_capabilities,execute_task}`）运行，插件与控制逻辑必须调用执行器/宇树 `sport` 标准接口（严禁绕过标准接口直写 `/gazebo/*` 仿真私有话题）：
- `/bundle/src/agent_bt_manager/capabilities/`：
  1. `<capability_id>.xml`：`BTCPP_format="4"`，`main_tree_to_execute` 与 `<BehaviorTree ID="...">` 一致。已注册内置节点见 `/opt/go2w-source/src/agent_bt_manager/include/agent_bt_manager/bt_actions.hpp`（含 `StandDog`、`SitDog`、`SwitchDogGait`、`ApproachGoal`、`ApproachGoals`、`GotoWaypoint`、`GotoWaypoints`、`GeoPosesToOdom`、`PoseTranslation` 等）。
  2. `capabilities_manifest.json`：新增条目的 `platforms` 须包含 `"go2w"`。**严禁在同一参数上同时声明 `required: true` 与 `default`（投影规则禁止必填项带默认值）**：若希望无参或默认可跑，只写 `default`（不写 `required: true`）并给速度/半径/距离参数加 `"min": 0.01`；若要求调用方必传目标点（如 `pose2` 对象 `{"x":1.5,"y":0.0,"yaw":0.0}` 或 `waypoints` 数组），则设 `required: true` 且不写 `default`。
  3. `params_schema.json` 与运行期目录：每次改完 `capabilities_manifest.json` 或新增 `.xml`，直接运行下方 `check-go2w-contract.py --sync`，自动由平台 `param_rules.py` 重新生成 `params_schema.json` 并同步到运行期能力目录。
- **整机三维全外廓（`<visual>` 大于 `<collision>`）与刚体首尾余量**：`go2w.urdf` 躯干简化 `<collision>` 盒仅高出 `base_link` `+0.057 m`、半长 `0.188 m`，但真实 3D 外壳网格 `base.dae` 顶高为 **`Z_top_visual ≈ +0.10 m`**（高出碰撞盒 `4 cm`），车头 `Head_upper` 前伸 **`L_front ≈ 0.35 m`**，腿部折叠时后膝关节与后轮向后外伸达 **`L_rear ≈ 0.40～0.44 m`**，全宽约 `0.44 m`（`W_half ≈ 0.22 m`）。**空间受限机动必须按上述真实视觉与连杆全外廓预留 `≥ 5 cm` 净空（严禁只看碰撞不报错而容忍 `base.dae` 3D 网格穿模），进出受限区须分别按前端 `L_front + 0.4～0.7 m` 与尾端 `L_rear + 0.4～0.6 m` 控制变姿点与恢复点，姿态恢复采用小步斜坡平滑过渡防仰头前倾**。
- **同步姿态节点时序、闭环停稳与定航向直行**：
  - `StandDog` 与 `SitDog` 是瞬时同步节点（0ms 返回），12 个腿关节需约 `2s` 物理到位：从卧姿起步须在 `<StandDog/>` 后加固定字面量 `<Sleep msec="2500"/>`；结尾在 `<SitDog/>` 后同样加 `<Sleep msec="2500"/>` 等 `SportModeState.mode == 5` 趴稳。**严禁把 manifest 的 `integer` 黑板键绑给内置 `<Sleep msec="{...}"/>`**（内置端口 `unsigned int` 与黑板 `int` 冲突会被拒单）。
  - 切换卧姿或变姿前须闭环零速停稳（可复制本 SKILL `assets/odom-stop-plugin` 到 `/bundle/src/go2w_odom_stop_plugin` 编译 `libgo2w_odom_stop.so` 并通过 `-p bt_plugin_dir:=/bundle/install/bt_plugins` 加载 `WaitForOdomStop`）。
  - 内置单点 `ApproachGoal` 在 `< 0.5m` 近距视线角敏感易出现末端左右摆头；多点远距用 `ApproachGoals`（`align_goal_yaw="false"`），**沿当前朝向相对直行 `d` 米优先在自定义 BT 节点中锁死起始航向 `yaw0` 做定航向直线闭环推进并接闭环刹停**。

## 2. SITL 仿真验收台架护栏（Profile: go2w/gazebo）
- 当前仿真 Profile 唯一托管入口为 `/bundle/sim/go2w/in_container.sh`（`agent_id` 为 `go2w_sim`，运行目录 `/tmp/go2w-sim/capabilities`）。
- **消除 4ms 关节接触颤振/静止倒退并开启三维真值里程计**：基线 `/bundle/sim/go2w/world.sdf` 默认 `<max_step_size>0.004</max_step_size>` 在高刚度腿部位置控制下会产生接触颤振静止后退，且 `prepare_world.py` 的 `OdometryPublisher` 默认仅输出二维（`z=0`）。**涉及姿态变化、精细直行或高度检查时，须将 `world.sdf` 的 `<max_step_size>` 改为 `0.002`**，并在 `prepare_world.py` 的 `OdometryPublisher` 追加整数项 `("dimensions", 3)`（三维真值话题 `/go2w_sim/gazebo/odom`），随后用 `go2w-sim-ctl.sh restart` 安全重启（脚本已内置 `HOME=/tmp` 并等待 Nav2 激活；手动调 `gz` CLI 亦须带 `HOME=/tmp`）。

## 3. 标准构建、离线快检与仿真验收命令
将 `SKILL_DIR` 设为会话加载本平台 SKILL 时返回的 `Base directory`（勿硬编码单次容器挂载路径）：

```bash
SKILL_DIR="<加载本平台SKILL返回的Base directory>"
cd /bundle

# 1) 按需编译外部 BT 插件（空白工作区可先复制 "$SKILL_DIR/assets/odom-stop-plugin" 作为 CMake 插件骨架）
source /opt/ros/humble/setup.bash && source /opt/go2w-install/local_setup.bash && source /opt/go2w-release/local_setup.bash
GO2W_BUILD_QUIET=1 bash "$SKILL_DIR/scripts/build-plugin.sh" build \
  /bundle/src/go2w_odom_stop_plugin /bundle/build/go2w_odom_stop /bundle/install/bt_plugins libgo2w_odom_stop.so

# 2) 1 秒离线契约快检（自动同步 params_schema.json 与运行期目录；尚无自定义插件时可省略 --plugin-dir）
python3 -B "$SKILL_DIR/scripts/check-go2w-contract.py" <new_capability_id> --sync --plugin-dir /bundle/install/bt_plugins

# 3) 若修改了 world.sdf / prepare_world.py / in_container.sh（如 bt_plugin_dir），安全重启仿真台架进程组
bash "$SKILL_DIR/scripts/go2w-sim-ctl.sh" restart

# 4) 走项目原生入口实测新能力（含非法参数拒绝）与基线回归
/bundle/sim/go2w/in_container.sh task go2w_sit '{}'
/bundle/sim/go2w/in_container.sh task <new_capability_id> '<json_params>'
/bundle/sim/go2w/in_container.sh check
```

实测正例、非法输入拒绝与原生 `in_container.sh check` 基线回归全部通过后直接输出交付摘要收工。
