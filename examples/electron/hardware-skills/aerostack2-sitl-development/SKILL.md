---
name: aerostack2-sitl-development
description: UAV X500 的 Aerostack2 + PX4 SITL + Gazebo 开发与验收共用方法。启动仿真栈、接入轨迹生成器、采集 QYWX/AS2/Gazebo 三方证据、排查起飞与悬停问题时使用。
---

# Aerostack2 SITL 平台 SKILL（候选）

适用于 `products/uav` 的 X500 本地 ENU 任务。平台入口在
`/workspace/src/uav_qywx/sim/aerostack2`，能力参数与矩阵仍归各能力 SKILL。

## 运行环境

- ROS 2 Humble，Aerostack2 1.1.3，PX4 SITL + `gz_x500` + `default.sdf`。
- 容器内必需：`AEROSTACK2_SITL_TEST=1`、`ROS_DOMAIN_ID=83`、`ROS_LOCALHOST_ONLY=1`、
  `QYWX_WORKSPACE=/workspace`；`agent_interfaces` 来自 `/workspace/install`。
- 时间源：所有 AS2 节点 `use_sim_time:=false`；验收时间以 Gazebo 真值 `stamp` 为准。
- 启动入口：`start.sh`（`--stack-only`）依次拉起 PX4/Gazebo、MAVROS、as2 平台、
  state estimator、PID 速度控制器、motion behaviors 和
  `as2_behaviors_trajectory_generation`（`generate_polynomial_trajectory_behavior_launch.py`）。
- 默认 QYWX 流程入口：`QYWX_EXIT_AFTER_MISSION=1 AEROSTACK2_MODE=qywx bash start.sh <out> qywx`。

## 轨迹生成器接入

- Action：`as2_msgs/action/GeneratePolynomialTrajectory`，服务端
  `<namespace>/TrajectoryGeneratorBehavior`。
- 请求：`stamp`、`yaw(YawMode)`、`path(PoseStampedWithID[])`、`max_speed`；
  `YawMode.PATH_FACING=1`、`FIXED_YAW=2`。
- 结果：`trajectory_generator_success`；状态 `STATUS_SUCCEEDED=4`。
- 调试证据：`<ns>/debug/traj_generated`（`nav_msgs/Path`）可稳定取得生成路径；
  `<ns>/debug/ref_traj_point`、`<ns>/traj_gen/yaw` 在本镜像/参数下可能不发布，
  验收不得只依赖它们。
- 一次连续路径优先于多段拼接；路径点需带 ID 与切线 orientation。

## 关键约束与坑

1. `TakeoffBehavior` 的 `takeoff_alt_m` 是相对起点/地面的高度，不是绝对 ENU z。
   必须在机体落地停稳（未 armed、ON_GROUND、|z|≤0.08 持续 1 s）后取原点；生成模型初始
   下落阶段取原点会造成目标偏移和 `Timed out: verified takeoff`。
2. 起飞到达校验使用绝对高度误差（≤0.12 m）并留足超时（35 s），不要只等 Action 完成。
3. 悬停稳定判定只约束位置和速度；机头由 PID 速度控制器跟踪，存在约 0.2–0.4 rad 滞后，
   不能用固定机头门限判稳。机头验收应对实测水平速度方向统计。
4. 小半径（0.8 m）低速度（0.35 m/s）时物理跟踪半径会略小于生成路径半径，属控制器内切，
   不代表轨迹生成错误；先核对 `debug/traj_generated` 再决定是否调参。
5. 动作/状态订阅使用与发布端匹配的 QoS；`agent_state` 为 TRANSIENT_LOCAL。
6. 同一端口/域只跑一套 SITL；复测必须等上一栈完全退出（`wait_stack_stopped`）。
7. 修改后先 `python3 -m py_compile`，再跑真实冒烟；日志重定向到文件后截取，避免管道掩盖退出码。

## 证据与验收

- QYWX：`invalid-requests.json`、`spiral-result.json`/`qywx-result.json`、能力清单元数据。
- AS2：`telemetry.jsonl`（位姿/速度/机头）、`control-chain.jsonl`（服务/动作/FCU 状态）、
  `flight-result.json`（动作 goal/result、生成路径与悬停窗口）。
- Gazebo 独立真值：`ground-truth.log` + `state-log/`（`/world/default/dynamic_pose/info`）。
- 集成入口：`run-spiral-acceptance.sh` 为每个用例启动独立 SITL，汇总到
  `acceptance-summary.json`；任一脚本失败返回非零。

## 复验

```bash
cd /workspace/src/uav_qywx/sim/aerostack2
bash run-spiral-acceptance.sh /workspace/delivery/spiral-acceptance
```

轨迹生成器单独核对：

```bash
ros2 action list | grep TrajectoryGeneratorBehavior
ros2 launch as2_behaviors_trajectory_generation generate_polynomial_trajectory_behavior_launch.py \
  "namespace:=/uav1" "use_sim_time:=false"
```
