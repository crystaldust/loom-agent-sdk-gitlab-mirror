---
name: unity-skill-development
description: 无人机、无人车、无人船与轮足机器狗模组技能开发（SimuLauncher 平台通用契约，Profile unity_ecom_sitl 作为 SITL 仿真验收入口）
---

# 无人机、无人车与轮足机器狗模组技能开发

## 平台能力与控制通用契约（实机与仿真共用）

- 能力目录以 `capabilities_manifest.json` 为准：新增或修改能力时同步参数规格（`type`、`default`、`min`、`max`）、`sim/unity/executor.py` 的处理函数与 `HANDLERS` 注册；任何能力都必须支持空参 `{}` 按默认值直跑。
- 参数校验在调用仿真或设备前完成，越界或类型错误应返回 `accepted: false, status: "Rejected"`，不得先下发动作再报错。
- 外部扩展只写在可写工作区，不修改 `/opt/*` 或只读 Bundle；需要外部二进制插件时通过平台热加载参数挂载，离线快检在无插件工程下不报错，显式 `--require-plugin` 时才强制校验导出符号。
- 运控与状态只走平台标准接口：`interface_to_unity.set_entity_velocity`（ROS `cmd_vel` 语义，线速度向前为正、角速度左转为正）以及轮足狗的 `/<entity>/lowcmd` + `/<entity>/lowstate`；禁止直连仿真器私有进程、引擎内部接口或未声明的内部话题。
- 闭环控制铁律：`set_entity_velocity` 须以 ≥10 Hz 持续下发（停发 0.5 s 即停）；`dog` 位置基于 `odom`（约 2 Hz）与 `lowstate` IMU 偏航（约 40 Hz），`car` 无 `odom` 话题，实时真值用 `set_entity_pose_publish_rate(25)` + `get_entity_pose_state` / `get_entities_pose_state`（用毕在 `finally` 归零频率）。车辆加减速响应滞后约 1~2 s，须按剩余距离 `sqrt(2*a*rem)` 平滑减速并维持 ≥0.5 s 零速待停稳，避免急刹俯仰冲击。
- 控制循环内禁止阻塞调用：激光雷达（约 0.23 s）与 HTTP 场景查询放到后台或低频缓存，主循环保持 20 Hz；轨迹仅在位姿帧刷新或阶段切换时写入，避免零阶保持重复帧。
- 整机三维外包络基准值（`[L_front, L_rear, W_half, Z_top_offset, Z_bottom_offset]`）：轮足狗 `dog` 为 `[0.40, 0.36, 0.22, 0.10, 0.33] m`；无人车 `car`（全尺寸 `car_RU`）为 `[2.20, 2.20, 1.00, 1.60, 0.25] m`。任何受限空间动作按对应载具全外廓核算净空并至少保留 `0.05 m` 余量。
- 低层 16 电机通道（`/<entity>/lowcmd`）需以 20~25 Hz 持续发布，可实现机身高度与四轮差速；停发超过 0.5 s 自动平滑交还高层步态控制。

## 当前 Profile 仿真验收台架（Profile: simu_multi_platform/unity_ecom_sitl）

- 托管入口：`sim/unity/in_container.sh list`、`sim/unity/in_container.sh task <capability_id> '<json_params>'`、`sim/unity/in_container.sh check`；SDK 只读位于 `/opt/simu-launcher/python`，不得修改。
- 连接环境变量：`SIMU_TARGET_IP=172.29.10.10`（必须是数字 IPv4，`configure_target_ip` 使用 `AI_NUMERICHOST`）、`SIMU_LAUNCHER_URL=http://${SIMU_TARGET_IP}:8021`、`SIMU_BRIDGE_URL=http://${SIMU_TARGET_IP}:8022`。
- 场景生命周期：`POST /api/v1/simulation/scene-form`（`origin_gps` 经纬度 120/30、高度 8，载具使用 `control_mode: control` 与 `geodetic` 初始位姿），`GET /api/v1/simulation/status` 确认 `state == "ready"`；运行时 glb 实体用 `create_entity_http(..., z=0.45)` 创建并轮询 `model.state == "ready"`，用毕以 `destroy_entity_http` 清理。
- 坐标系约定：SimuLauncher `cartesian` 为 **NWU**（`x`=+北/前、`y`=+西/左、`z`=+上），而 ECom `orientation.yaw`（度）顺时针为正，换算 NWU 逆时针数学航向须取负：`heading_rad = -radians(orientation.yaw)`。`dog` 的 `/<entity>/mavros/local_position/odom` 为 **ROS ENU**（`x_odom = -y_cartesian, y_odom = +x_cartesian`），且 `get_entity_http` 对 `dog` 返回静态出生点；`car` 的 `get_entity_pose_state` / `get_entity_http` 直接返回实时动态 NWU 位姿。
- 仿真传感器限制：机载激光雷达看不到运行时 glb 实体，`car` 仅带 RGB 且无头模式下画面可能全黑；静态障碍探测统一结合 `get_entities_pose_state` / `get_entities_http` 实时扫描并过滤自身实体，且须按实测障碍坐标与载具全外廓自适应重算路径几何（严禁用固定名义拐点硬闯，预算或实测净空 `<0.05 m` 时不得返回 `Succeeded`）。
- 真值与出生落稳：`dog` 读 `odom` + `lowstate`（起身站高 0.33~0.41 m）；`car` 出生后从 0.3 m 高差落至 `z≈0`，起步前先发零速等待 `z` 与平面静止再锁定起点。`ensure_platform_scene` 需保留同场景 `misc` 障碍实体，仅在目标载具缺失或存在其他载具时重建场景。
- 仿真验收前若载具未响应速度指令，先重启标准场景并确认机体已完成起身站立（机身高度约 0.33~0.41 m）再下发动作。

## 编译、离线快检与仿真验收命令

- 语法编译检查（<1 s）：`python3 -m py_compile sim/unity/executor.py sim/unity/dog_lowlevel.py`
- 离线契约快检（<1 s，不启动仿真）：`bash <平台SKILL目录>/scripts/contract-check.sh [--workspace <工作区根>] [--require-plugin]`
- 安全重启标准单载具场景：`bash <平台SKILL目录>/scripts/restart-sim.sh [uav|car|dog]`
- 任务执行与负例校验：`./sim/unity/in_container.sh task <capability_id> '<json_params>'`，非法参数应返回 `accepted: false, status: "Rejected"`。
- 轨迹离线审计：`python3 "<元SKILL目录>/scripts/motion-audit.py" <trajectory.jsonl> --curved-path --max-end-speed-mps 0.05 --body-extents <对应载具外包络> [--expect-3d-z] [--obstacle-aabb=...] --strict`（三维高度机动加 `--expect-3d-z`，平地车辆不加）
- 验收顺序：先离线契约快检，再正向实跑与负例校验，随后轨迹审计零告警，最后运行基线回归并清理测试用运行时实体。
- 基线能力回归：`./sim/unity/in_container.sh check`
