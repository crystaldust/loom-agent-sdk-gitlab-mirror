---
name: unity-skill-development
description: 无人机、无人车、无人船与轮足机器狗模组技能开发（SimuLauncher 平台通用契约，Profile unity_ecom_sitl 作为 SITL 仿真验收入口）
---

# 无人机、无人车与轮足机器狗模组技能开发

## 平台能力与控制通用契约（实机与仿真共用）

- 能力目录以 `capabilities_manifest.json` 为准：新增或修改能力时同步参数规格（`type`、`default`、`min`、`max`）、`sim/unity/executor.py` 的处理函数与 `HANDLERS` 注册；任何能力都必须支持空参 `{}` 按默认值直跑。
- 参数校验在调用仿真或设备前完成，越界或类型错误应返回 `accepted: false, status: "Rejected"`，不得先下发动作再报错。
- 外部扩展只写在可写工作区，不修改 `/opt/*` 或只读 Bundle；需要外部二进制插件时通过平台热加载参数挂载，离线快检在无插件工程下不报错，显式 `--require-plugin` 时才强制校验导出符号。
- 运控与状态只走平台标准接口：无人机 `uav`（`control_mode="pose"`，三维空中悬停与视觉对齐优先选 `model-id=0` `drone_RJ`；注意模板默认 `model-id=4` `drone_UU` 在 `运行模式` 下带无动力 `useGravity` 子刚体会坠地至 `WORLD Z=0 m`）以 20~25 Hz 流式下发 `set_entity_cartesian_position` 与 `set_entity_orientation`（点到点用余弦加减速；不停顿连续曲线机动用 `C²` 五次 Hermite 多项式样条约束中间过点位置与切向速度矢量，并按微分平坦加速度 `a(t)` 平滑耦合 `pitch/roll` 压弯倾角、末端悬停归零水平）；车/狗用 `set_entity_velocity`（线速度前正、角速度左正）及狗 `/<dog>/lowcmd`；无人船用 `set_entity_mavros_arming_http(True)` + `set_entity_mavros_mode_http("MANUAL")` + `set_entity_manual_control(entity, y, z)`（`y∈[-1000,1000]` 左正，`z∈[0,1000]` 油门、`500` 零速中立）；RUP1 设备控制统一 `POST :8022/api/v1/ros_udp/publish`（`{"device","topic","type","msg"}`，可用话题查 `:8022/api/v1/ros_udp/topics`）。
- 闭环控制铁律：控制指令须 ≥10 Hz 持续下发（停发 0.5 s 即停）；`dog` 与 `boat` 读 `/<entity>/mavros/local_position/odom`（ROS ENU），`uav` 与 `car` 无 `odom`，用 `set_entity_pose_publish_rate(25)` + `get_entity_pose_state` 读取实时 NWU 位姿（`finally` 归零频率）。车/船有 1~2 s 惯性，`uav` 位姿流禁单步跳变，末端均须平滑减速并保持零速待稳。
- 控制循环内禁止阻塞调用：激光雷达（约 0.23 s）与 HTTP 场景查询放到后台或低频缓存，主循环保持 20 Hz；轨迹仅在位姿帧刷新或阶段切换时写入，避免零阶保持重复帧。
- 整机三维外包络基准值（`[L_front, L_rear, W_half, Z_top_offset, Z_bottom_offset]`）：无人机 `uav` `[0.45, 0.45, 0.45, 0.20, 0.25] m`；轮足狗 `dog` `[0.40, 0.36, 0.22, 0.10, 0.33] m`；无人车 `car` `[2.20, 2.20, 1.00, 1.60, 0.25] m`；无人船 `boat` `[1.50, 1.50, 0.60, 0.80, 0.30] m`。受限空间动作按对应全外廓核算净空并至少保留 `0.05 m` 余量。
- 低层 16 电机通道（`/<entity>/lowcmd`）需以 20~25 Hz 持续发布，可实现机身高度与四轮差速；停发超过 0.5 s 自动平滑交还高层步态控制。

## 当前 Profile 仿真验收台架（Profile: simu_multi_platform/unity_ecom_sitl）

- 托管入口：`sim/unity/in_container.sh list`、`sim/unity/in_container.sh task <capability_id> '<json_params>'`、`sim/unity/in_container.sh check`；SDK 只读位于 `/opt/simu-launcher/python`，不得修改。
- 连接环境变量：`SIMU_TARGET_IP=172.29.10.10`（必须是数字 IPv4，`configure_target_ip` 使用 `AI_NUMERICHOST`）、`SIMU_LAUNCHER_URL=http://${SIMU_TARGET_IP}:8021`、`SIMU_BRIDGE_URL=http://${SIMU_TARGET_IP}:8022`。
- 场景生命周期：`POST /api/v1/simulation/scene-form`（车/狗/机默认 `origin_gps` 120.0/30.0/8.0，`uav` `model-id=0` 初始用 `geodetic` `120.0/30.0/12.0` 对应 `cartesian (0,0,4) m`，内置可选 `model-id` 可查 `GET :8021/api/v1/simulation/options`；**无人船 `boat` 空场景无水面，须传 `source={"type":"b3dm","uri":"/home/zll/Work/zll/MapData/zjsys/Data/tileset.json"}`、`origin_gps` `119.90418234/30.27205044/3.2`，船 `model-id=1`、`control_mode="control"` 以 `geodetic` `altitude_m=82.0` 生成落水静置至水面 `cartesian z≈0.05 m` / `altitude_m≈78.35 m`，水面 `misc` 静态物同样放 `z≈0.25 m` 或 `geodetic altitude_m≈78.35 m`**），`GET /api/v1/simulation/status` 确认 `state == "ready"`；工作区工程目录 `/workspace/src/...` 下生成的自定义二进制 glTF 2.0 `.glb`（禁写容器私有 `/tmp` 或可能被外部重定向的 `SIMU_DELIVERY_DIR`；glTF 局部 `+Y` 对应 NWU `+z` 上、`+Z` 对应 `yaw=0` 时 NWU `+x` 前、`+X` 对应 NWU `+y` 左）可通过 `scene-form`（`misc` `cartesian`）或 `create_entity_http(name, "/workspace/.../*.glb", x=..., y=..., z=..., yaw=...)` 加载，异步创建后轮询 `get_entity_http(name)["model"]["state"] == "ready"` 再起飞，测试用临时实体按需以 `destroy_entity_http` 清理。
- 坐标系约定：SimuLauncher `cartesian` 为 **NWU**（`x`=+北/前、`y`=+西/左、`z`=+上），ECom `orientation.yaw`（度）顺时针为正（NWU 航向 `heading_rad = -radians(yaw)`）。`uav` 选 `model-id=0`（`drone_RJ`）时三维渲染机身与原生 `可见光相机` 同 NWU `cartesian` 1:1 零偏移对齐（若误用 `model-id=4` `drone_UU`，`运行模式` 下 HTTP/UDP 根坐标仍显示 `z>0` 但三维渲染机身会因 `Dynamics="Unity"` 重力坠落地面导致穿墙假阳性）。`dog` 与 `boat` 的 `/<entity>/mavros/local_position/odom` 为 **ROS ENU**（`x`=+东、`y`=+北，`yaw_odom ≈ 90° - yaw_entity`；相对出生位移换算 `dx_odom = -dy_cartesian, dy_odom = +dx_cartesian`）；`car` 的 `get_entity_pose_state` / `get_entity_http` 直接返回实时 NWU 位姿。
- 仿真传感器限制：机载激光雷达看不到运行时 glb 实体，`car` 仅带 RGB 且无头模式下画面可能全黑；静态障碍探测统一结合 `get_entities_pose_state` / `get_entities_http` 实时扫描并过滤自身实体，且须按实测障碍坐标与载具全外廓自适应重算路径几何（严禁用固定名义拐点硬闯，预算或实测净空 `<0.05 m` 时不得返回 `Succeeded`）。
- 真值与出生落稳：`dog` 读 `odom` + `lowstate`（起身站高 0.33~0.41 m）；`car` 出生后从 0.3 m 高差落至 `z≈0`，起步前先发零速等待 `z` 与平面静止再锁定起点。`ensure_platform_scene` 需保留同场景 `misc` 障碍实体，仅在目标载具缺失或存在其他载具时重建场景。
- 仿真验收前若载具未响应速度指令，先重启标准场景并确认机体已完成起身站立（机身高度约 0.33~0.41 m）再下发动作。

## 编译、离线快检与仿真验收命令

- 语法编译检查（<1 s）：`python3 -m py_compile sim/unity/executor.py sim/unity/dog_lowlevel.py`
- 离线契约与 AST 反模式快检（<1 s，不启动仿真，内置 `code-lint.py` 校验）：`bash <平台SKILL目录>/scripts/contract-check.sh [--workspace <工作区根>] [--require-plugin]`
- 安全重启标准单载具场景：`bash <平台SKILL目录>/scripts/restart-sim.sh [uav|car|dog|boat]`
- 任务执行与负例校验：`./sim/unity/in_container.sh task <capability_id> '<json_params>'`，非法参数应返回 `accepted: false, status: "Rejected"`。
- 轨迹 3D-OBB 与动力学离线审计：`python3 "<元SKILL目录>/scripts/motion-audit.py" <trajectory.jsonl> --curved-path --max-end-speed-mps 0.05 --kinodynamic-preset <uav|car|boat|dog> --body-extents <对应载具外包络> [--expect-3d-z] [--obstacle-obb=cx,cy,cz,sx,sy,sz,yaw_ccw_deg] [--phase-rule=...] --strict`（注意 `--obstacle-obb` 的 `yaw_ccw_deg = -yaw_ecom_deg`；三维高度机动加 `--expect-3d-z`）
- 无头 GPU 离屏双视角关键帧宫格审计（空间穿越/绕障/载荷任务）：`python3 "<元SKILL目录>/scripts/visual-audit.py" --entity <uav_01|car_01|dog_01|boat_01> --cmd "./sim/unity/in_container.sh task <capability_id> '<json_params>'" --out-png /workspace/delivery/visual-contact-sheet.png`；若 `camera_available: true`，须用 `Read` 查看 `visual-contact-sheet.png` 确认第三人称追尾视角与机载 FPV 子画面的三维渲染机身同通透区/障碍对准无坠地穿模（发现三维渲染机身与根坐标脱节或偏置时，检查 `GET :8021/api/v1/simulation/options` 内置模型选项或用 `--probe-pose x,y,z,yaw_ecom_deg` 静态标定）。
- 验收顺序：先离线契约+AST快检，再正向实跑与负例校验，随后 `motion-audit.py` 零告警与（GPU 可用时）`visual-audit.py` + `Read` 视觉宫格确认，最后运行基线回归并清理测试用运行时实体。
- 基线能力回归：`./sim/unity/in_container.sh check`
