# GO2-W 能力契约

## 按需求选择现有示例

先查看当前工作副本的 `src/agent_bt_manager/capabilities/` 中对应文件。确认任务入口、配置和端口、构建与加载、最小冒烟后即可实现。

| 需求 | 从哪里开始 | 可复用的部分 |
| --- | --- | --- |
| 组合动作并注册能力 | `go2w_cross_bridge.xml`，以及 `capabilities_manifest.json` 和 `params_schema.json` 里的同名条目 | 按节点顺序分阶段，核对黑板键、参数默认值和运行时投影。选择满足本任务的已注册节点。 |
| 起身或卧下 | `go2w_stand_up.xml`、`go2w_sit.xml` 及 `src/agent_executor/tasks/` 下的对应任务 | 复用 `StandDog` 或 `SitDog` 请求和单能力任务格式。按当前 Profile 填执行器参数，再用机身和关节反馈确认动作就绪。 |
| 新增节点或等待停稳 | [停稳插件源码](../assets/odom-stop-plugin/wait_for_odom_stop.cpp)、[CMake 示例](../assets/odom-stop-plugin/CMakeLists.txt)和[插件构建脚本](../scripts/build-plugin.sh) | 复用注册、端口、订阅和清理写法。先用目标 overlay 构建最小插件，再核对共享库加载和节点真实返回，随后扩展任务特有的动作和判据。 |

## 找到实际执行的能力

- 现有 GO2-W Bundle 把能力定义放在工作区的 `src/agent_bt_manager/capabilities/`。文件名 `<capability_id>.xml`、任务 `capability_id` 和 `capabilities_manifest.json` 的对应 `id` 保持一致。XML 的 `main_tree_to_execute` 指向内部树 ID。
- 从现有 GO2-W 条目和已注册节点核对 `params`、`required_inputs`、`platforms` 及互斥字段。若项目维护参数 schema、QYWX 实现描述或构建产物，沿用它的生成或同步流程。
- 可选参数在实际加载的清单条目中声明默认值，并核对执行器的合并逻辑。至少跑一次只给必填项的真实任务，覆盖黑板参数和节点端口默认值。若测试矩阵显式提供全部参数，另保留最小请求的证据。
- 从当前仿真入口确认能力副本的生成方式和执行器的 `capabilities_dir`。用执行器的 `list_capabilities` 核实能力已发现，并以目标任务或运行时产物核实实际生效的版本。
- 复合端口以 `{blackboard_key}` 引用黑板键。例如 `<GotoWaypoint waypoint="{forward_waypoint}"/>`。键和类型同时与清单保持一致。`<include>` 引用的文件和 `SubTree` 的参数也要随能力核对。

## 新增仿真动作节点

- 从目标镜像中读取 BehaviorTree.CPP 已安装头文件和现有插件的注册代码。核对 `getInput<T>()` 的返回类型、带默认值的 `InputPort` 重载和复合端口的类型转换。以当前执行器的黑板契约为准，按编译日志的第一条错误逐项修正。
- 如果已有节点只能请求站姿或卧姿，先找出当前仿真适配器拥有姿态和轮速的入口。新低姿态应有可观测的就绪条件，低姿态行驶期间只允许所属控制链驱动轮子。超时、数据中断或失去姿态时停止，低顶障碍内保持机身低位。
- 用清单发布行为树实际读取的参数。构建后核对注册名、执行器共享库加载日志和能力枚举。一个注册 ID 由一份共享库提供，发布目录避免将原文件和兼容别名同时放入扫描路径。发现重复注册时用活动启动日志核对载入顺序及实际使用的节点。

## 单点到位后卧下

以 `go2w_forward_sit` 的输入契约为例。`forward_waypoint` 对应清单 `type: pose3d` 和同名黑板键。需要停稳后卧下时，行为顺序是 `StandDog` → `GotoWaypoint` → 等待停稳 → `SitDog`。导航开始前也要确认站立已就绪。推荐输入形状如下。

```json
{"forward_waypoint":{"x":2.0,"y":0.0,"yaw":0.0}}
```

`x`、`y` 是 `odom` 平面绝对坐标，单位米，`yaw` 用弧度。单点入口要求对象，传数字数组会报 `bare number array not allowed`。遇到「向前走 `d` 米」的相对指令，从实时里程计读 `x0`、`y0`、`yaw0`，用 `(x0 + d*cos(yaw0), y0 + d*sin(yaw0))` 求目标，再按任务要求填目标朝向。

### 停稳后再执行动作

从当前执行器的节点注册和插件配置确认是否有停稳节点。用新鲜的机身平面速度和偏航角速度做判断，低于阈值的连续样本达到要求时才继续。速度超限或采样中断时重新累计，等待超时后让该分支失败。固定 `Sleep` 只适用于需要定时停留的步骤。

支持 `bt_plugin_dir` 的 Gazebo 测试 Bundle 可加载 [WaitForOdomStop 示例源码](../assets/odom-stop-plugin/wait_for_odom_stop.cpp)，用 Gazebo 机身里程计桥接话题取样。以下阈值和时长属于直线路径回归示例，采用前核对当前 Profile、速度噪声和任务要求。

```xml
<WaitForOdomStop odom_topic="/go2w_sim/gazebo/odom" linear_mps="0.02"
                 angular_radps="0.05" settle_ms="500" timeout_ms="8000"/>
```

## 多点巡逻与停车要求

`go2w_patrol` 使用 `GotoWaypoints`，清单 `waypoints` 声明 `type: array`、`items: pose3d` 和 `min_items: 1`。需要 GPS 航点时核对当前项目的 `gps_waypoints` 契约和坐标转换前提。以下是 odom 航点形状示例，使用前核对出发位姿和场地。

```json
{"waypoints":[{"x":1.5,"y":0.0,"yaw":0.0},{"x":3.5,"y":0.0,"yaw":0.0}]}
```

- `GotoWaypoints` 支持 `cruise_speed_mps`，实际轮速还受平台包络和平滑器限制。为单点节点设置速度前，先检查已安装的 `GotoWaypoint` 端口声明。
- 分别读取 Nav2 goal checker 和执行器的到点容差，确认相邻航点足以区分，并核对路线和 costmap。
- `SimpleGoalChecker` 用位置和朝向判到达。若用户要求逐点停稳或停留，按现有配置或行为树接口实现等待，用实际机身速度和停留时间验收。
