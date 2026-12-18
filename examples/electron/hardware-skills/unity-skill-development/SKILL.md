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
- 闭环控制铁律：`set_entity_velocity` 须以 ≥10 Hz 持续下发（停发 0.5 s 即停）；位置控制基于 `odom`（三维位置，约 2 Hz），航向控制可结合 `lowstate` 的 IMU 偏航（约 40 Hz）；位置闭环要计入 `odom` 刷新延迟并按剩余量做比例减速，接近目标时以闭环斜坡收敛并保持零速。
- 控制循环内禁止阻塞调用：激光雷达（约 0.23 s）与实体场景查询（约 0.78 s）放到后台线程缓存，主循环保持 20 Hz；轨迹数据仅在里程计更新或阶段切换时写入，避免零阶保持重复帧。
- 整机三维外包络基准值（相对里程计参考点，已含底盘与折叠腿轮保守外伸）：`L_front=0.40 m, L_rear=0.36 m, W_half=0.22 m, Z_top_offset=0.10 m, Z_bottom_offset=0.33 m`；任何受限空间动作按该包络核算净空并至少保留 `0.05 m` 余量。
- 低层 16 电机通道（`/<entity>/lowcmd`）需以 20~25 Hz 持续发布，可实现机身高度与四轮差速；停发超过 0.5 s 自动平滑交还高层步态控制。

## 当前 Profile 仿真验收台架（Profile: simu_multi_platform/unity_ecom_sitl）

- 托管入口：`sim/unity/in_container.sh list`、`sim/unity/in_container.sh task <capability_id> '<json_params>'`、`sim/unity/in_container.sh check`；SDK 只读位于 `/opt/simu-launcher/python`，不得修改。
- 连接环境变量：`SIMU_TARGET_IP=172.29.10.10`（必须是数字 IPv4，`configure_target_ip` 使用 `AI_NUMERICHOST`）、`SIMU_LAUNCHER_URL=http://${SIMU_TARGET_IP}:8021`、`SIMU_BRIDGE_URL=http://${SIMU_TARGET_IP}:8022`。
- 场景生命周期：`POST /api/v1/simulation/scene-form`（`origin_gps` 经纬度 120/30、高度 8，载具使用 `control_mode: control` 与 `geodetic` 初始位姿），`GET /api/v1/simulation/status` 确认 `state == "ready"`；运行时 glb 实体用 `create_entity_http(..., z=0.45)` 创建并轮询 `model.state == "ready"`，用毕以 `destroy_entity_http` 清理。
- 坐标系约定：SimuLauncher HTTP `cartesian` 为 **NWU**（`x`=+北/+lat、`y`=+西/-lon、`z`=+上），而载具 `/<entity>/mavros/local_position/odom` 为 **ROS ENU**（`x`=+东、`y`=+北；载具配置 `yaw=0` 朝正北即 `odom yaw ≈ +π/2`）。两系精确换算：`x_odom = -y_cartesian, y_odom = +x_cartesian`（反之 `x_cartesian = +y_odom, y_cartesian = -x_odom`），严禁把 `cartesian (x, y)` 直接当 `odom (x, y)` 相减；且 `get_entity_http` 对 `dog` 返回静态出生点，实时位姿一律读 `odom`。
- 仿真传感器限制：机载激光雷达只返回地形地面，看不到运行时创建的 glb 实体；RGB/深度相机可能返回 None。场景内障碍探测必须结合 `get_entities_http` 的实体位置并在后台低频率缓存。
- 真值话题：`/<entity>/mavros/local_position/odom`（三维位姿，约 2 Hz）、`/<entity>/lowstate`（16 电机与 IMU，约 40 Hz）、`/lf/sportmodestate`（速度与障碍测距字段常为 0）；跨场景切换时 `ensure_platform_scene` 需保留同场景 `misc` 障碍实体，仅在目标载具缺失或存在其他载具时重建场景。
- 仿真验收前若载具未响应速度指令，先重启标准场景并确认机体已完成起身站立（机身高度约 0.33~0.41 m）再下发动作。

## 编译、离线快检与仿真验收命令

- 语法编译检查（<1 s）：`python3 -m py_compile sim/unity/executor.py sim/unity/dog_lowlevel.py`
- 离线契约快检（<1 s，不启动仿真）：`bash <平台SKILL目录>/scripts/contract-check.sh [--workspace <工作区根>] [--require-plugin]`
- 安全重启标准单载具场景：`bash <平台SKILL目录>/scripts/restart-sim.sh [uav|car|dog]`
- 任务执行与负例校验：`./sim/unity/in_container.sh task <capability_id> '<json_params>'`，非法参数应返回 `accepted: false, status: "Rejected"`。
- 轨迹离线审计：`python3 "<元SKILL目录>/scripts/motion-audit.py" <trajectory.jsonl> --expect-3d-z --curved-path --max-end-speed-mps 0.05 --body-extents 0.40,0.36,0.22,0.10,0.33 [--obstacle-aabb=...] --strict`
- 验收顺序：先离线契约快检，再正向实跑与负例校验，随后轨迹审计零告警，最后运行基线回归并清理测试用运行时实体。
- 基线能力回归：`./sim/unity/in_container.sh check`
