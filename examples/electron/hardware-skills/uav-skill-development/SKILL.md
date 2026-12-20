---
name: uav-skill-development
description: UAV（PX4/Aerostack2）模组技能开发的能力契约、标准运控接口与 SITL 仿真验收入口
---

# UAV 模组技能开发

## 平台能力与控制通用契约（实机与仿真共用）

- 规范入口：`.qywx/qywx.yaml`（apiVersion `qywx/v1.2.1`）、`products/uav/product.yaml` 与选定 Profile；能力声明位于 `capabilities_uav/capabilities_manifest.json` 与 `capabilities_uav/<capability_id>.xml`，两者按 capability ID 同步；每个参数须有 `type`、`default`、单位与取值范围说明。
- 执行链同步：仿真适配层 `sim/aerostack2/capabilities_manifest.json`、`sim/aerostack2/qywx-executor.py` 的能力枚举和参数校验须与能力清单一致；非法参数在受理阶段同步拒绝；原有任务序列（`three-step-mission.json`）保持受理并执行成功；单步能力在空参数 `{}` 时按清单 `default` 执行。
- 参数约定：数值必须有限，命名带单位后缀（`_m`、`_mps`、`_s` 等），取值范围在清单 description 与校验器中保持一致；步骤 ID 在单次任务内唯一。
- 行为树与实现：`capabilities_uav/<capability_id>.xml` 与 `components/core` 中的 capability/implementation 声明按 capability ID 一一对应，新增或调整能力时同步维护。
- 标准运控与状态接口：仅使用 `as2_msgs` Action（`TakeoffBehavior`、`GoToBehavior`、`LandBehavior`）、MAVROS `set_arming_state`/`set_offboard_mode`、`/uav1/self_localization/pose` 与 `/uav1/mavros/state`；禁止直写 `/gazebo/*` 等仿真私有话题，保证技能可迁移到实机。
- 闭环控制铁律：起飞前确认地面静止、未解锁且动作服务就绪；每个动作后以位姿反馈校验到达，悬停前等待位置收敛并做终态漂移检查；超时或状态异常必须失败退出，不得仅凭动作返回成功判定完成。
- 事件语义：任务事件按 `TASK_STARTED` → 各步 `STEP_COMPLETED` → `TASK_COMPLETED` 或 `TASK_FAILED` 发布，状态以 `AgentState` 终态为准。
- 整机三维全外廓（相对 `base_link`，含碰撞盒、可视网格与桨叶）：`[L_front, L_rear, W_half, Z_top_visual] ≈ [0.43, 0.43, 0.43, 0.08] m`，底部约 `-0.23 m`；空间几何约束任务须按该外廓留 `≥0.05 m` 净空并做三维包络校验。
- 扩展位置：PC 侧执行器与清单属于可写工作区文件，无需重编 `/opt` 预装包；不得修改只读 Bundle 挂载。

## 当前 Profile 仿真验收台架（Profile: uav/default）

- 运行时：容器已含 ROS 2 Humble、Aerostack2、PX4 SITL 与 Gazebo；环境设置 `AEROSTACK2_SITL_TEST=1`、`ROS_DOMAIN_ID=83`、`ROS_LOCALHOST_ONLY=1`，并加载 `/opt/ros/humble/setup.bash` 与 `$WORKSPACE_INSTALL/setup.bash`。
- 托管启动入口：`sim/aerostack2/start.sh <输出目录> qywx` 拉起无界面 Gazebo、PX4 SITL、MAVROS、Aerostack2 平台/估计器/控制器/行为与 `qywx-executor.py`；地面站夹具写入 `prearm.json`，执行器服务为 `/agent/uav1/execute_task`、`/agent/uav1/list_capabilities`。
- 遥测与结果：执行器将 `/uav1/self_localization/pose` 写入 `<输出目录>/telemetry.jsonl`，执行结果写入 `flight-result.json` 与 `qywx-result.json`；单架次实例只能完成一次任务，复测前必须重启台架。
- 独立交叉证据：Gazebo 录制位于 `<输出目录>/state-log` 与 `ground-truth.log`，PX4 日志位于 `px4-logs`，可用于核对执行器上报之外的模型真实位姿。
- 首次任务：执行器在起飞前等待 `prearm.json` 就绪、FCU 连接与位姿刷新，并检查初始为地面未解锁状态；不满足时拒绝启动任务。
- 任务格式：JSON 含 `mission_id`、`agent_id: uav1` 与 `steps`（`step_id`、`capability_id`、`params`）；执行状态与步骤事件通过 `AgentState`、`TaskEvent` 观察。

## 编译、离线快检与仿真验收命令

- 离线契约快检（<1s；无插件 `.so` 的平台自动跳过符号校验）：`bash <平台SKILL目录>/scripts/offline-check.sh <SDK_ROOT>`；输出 `passed/checks/skipped` JSON，失败项含 detail。
- 安全重启台架：`bash <平台SKILL目录>/scripts/restart-sitl.sh <输出目录>`（先按进程组优雅停止旧实例，避免残留执行器占用 ROS 域，再启动并等待执行器服务就绪；`--stop` 只停止）。
- 提交任务与基线回归：`python3 sim/aerostack2/submit-qywx.py <输出目录> [mission.json]`；不传任务文件时运行基线 `three-step-mission.json`，脚本内置非法任务同步拒绝与能力枚举核对。
- 运动审计：将 `telemetry.jsonl` 转为 `{"t","x","y","z"}` JSONL 后运行 `python3 <元SKILL目录>/scripts/motion-audit.py <trace.jsonl> --expect-3d-z`；曲线轨迹加 `--curved-path`，并按轨迹几何设置 `--max-reverse-drift-m`，同时截取直段确认起步无反向颤振。
- 证据留存：每次验收使用独立输出目录保存请求、telemetry、flight-result、motion-audit 报告与 launch 日志，便于复盘与回归对比。
- 验收顺序：离线契约 → 新能力正例与非法输入拒绝 → 运动审计 → 基线三步任务回归；全部通过后再交付。
