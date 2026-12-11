---
name: aerostack2-sitl-development
description: QYWX UAV（X500 / Aerostack2 / PX4 SITL / Gazebo）轻量平台开发护栏与脚本入口。提供核心生效文件定位、连续轨迹防抖原则、1秒离线契约检查及隔离SITL用例运行。
---

# UAV 仿真平台轻量指南

## 1. 唯一生效入口（直接读这 3 个文件，勿改错位置）
工作副本位于 `/workspace/src/uav_qywx`。QYWX 模式由 `sim/aerostack2/start.sh <out> qywx` 拉起 `qywx-executor.py`：
- `sim/aerostack2/qywx-executor.py`：注册 `/agent/uav1/list_capabilities` 与 `/agent/uav1/execute_task`。**它读取同目录 `sim/aerostack2/capabilities_manifest.json`**（只改 `capabilities_uav/` 或在 `start.sh` 另加模式不会生效）。新增能力须加入 `CAPABILITIES` / `list_capabilities`，支持单步任务提交，同时**完整保留原三步任务（`takeoff` → `goto_waypoints` → `return`）兼容**。
- `sim/aerostack2/capabilities_manifest.json`（同步更新 `capabilities_uav/capabilities_manifest.json`）：为新能力每个参数声明合理的 `default`；**外部调用方会直接提取清单里的全部 `default` 字段组包请求 `execute_task`，因此清单声明的每个参数名都必须在 `qywx-executor.py` 参数白名单内**。对半径、高度、速度、圈数等物理量校验有限正数（`<= 0` 立即返回 `accepted: False, status: "Rejected"`）。
- `sim/aerostack2/flight.py`：封装 ROS 2 Action 调用。若新增 ActionClient（如 `FollowPath`），须在 `ready()` 检查中加入 `server_is_ready()`。

## 2. 动作流畅度与阶段切换护栏（防抢跑、防折线顿挫）
- **连续曲线用 `FollowPathBehavior`，禁逐点 `GoToWaypoint` 停顿**：`start.sh` 已默认启动 `/uav1/FollowPathBehavior`（`from as2_msgs.action import FollowPath`，`from as2_msgs.msg import PoseWithID, YawMode`，结果布尔字段为 `follow_path_success`）。圆周、螺旋、8 字等连续轨迹应按约 `0.15~0.25m` 弧长加密采样为单条 `PoseWithID` 路径一次提交（`max_speed` 取 `0.4~0.6 m/s`），起点从当前悬停位姿平滑切入，避免逐点 `fly_to` 减速停顿造成折线抖动。
- **偏航防抖**：用户未指定机头朝向时，`FollowPath.Goal.yaw.mode` 优先用 `YawMode.KEEP_YAW`，避免小半径转弯时剧烈偏航角速度与水平位置环耦合振荡。
- **低空切换、状态机衔接与末端悬停窗口**：`flight.py` 默认 `ALTITUDE_TOLERANCE_M = 0.30` 对 1 米以下预升高度过宽，会导致未升到位就提前横移；低空阶段到位判据须收紧高度误差（如 `<= 0.08m` 且水平漂移 `< 0.10m`，持续 `hold >= 0.4s`）后再发曲线轨迹。注意 `TakeoffBehavior` 刚返回成功瞬间平台状态可能仍处于 `TAKING_OFF`，须先经过上述 `hold >= 0.4s`（或确认 `/uav1/platform/info` 的 `PlatformInfo.status.state == PlatformStatus.FLYING`）再发 `GoTo`/`FollowPath`，否则会被 AS2 拒单。空中悬停结束前在末点保持稳定等待 `1.5~2.0s` 再报成功。

## 3. 标准验证三步（先 1 秒离线快检，再跑隔离 SITL）
脚本目录固定为本 SKILL 下的 `scripts/`（只读挂载路径 `/qywx-bundle/uav_qywx/.qywx/development/uav/aerostack2-sitl-development/scripts`）：

```bash
S=/qywx-bundle/uav_qywx/.qywx/development/uav/aerostack2-sitl-development/scripts
cd /workspace/src/uav_qywx/sim/aerostack2

# 第一步：1 秒离线契约快检（不启 Gazebo，拦截清单/参数白名单/负例/原三步解析错误）
python3 "$S/check-contract.py" <new_capability_id> --mission "$pos_json" --reject "$neg_json"

# 第二步：隔离运行新能力正例（附带在线负例拒绝）+ 离线 Gazebo 真值核验
out=/workspace/delivery/case-01
bash "$S/run-sitl-case.sh" "$out" "$pos_json" --reject "$neg_json"
python3 "$S/recheck-evidence.py" "$out" --end airborne --max-diameter-m 0.17

# 第三步：隔离运行原三步任务回归（须同过 recheck 与 verify-track）
reg=/workspace/delivery/regression-01
bash "$S/run-sitl-case.sh" "$reg" three-step-mission.json &&
python3 "$S/recheck-evidence.py" "$reg" --end landed --max-end-offset-m 0.55 &&
python3 verify-track.py "$reg"
```

根据具体动作可在 `recheck-evidence.py` 加 `--entry-xy-m 0.12 --entry-z-m LOW HIGH --min-rise-m X --min-turn-deg Y --radius-m R1 R2` 核验用户原话底线；一旦新能力与原三步回归均通过即直接总结交付。
