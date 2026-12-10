---
name: aerostack2-sitl-development
description: 为 QYWX UAV 的 X500、Aerostack2、PX4 SITL 与 Gazebo 开发、调整和复测模组技能。核对现成接口，使用隔离用例脚本提交任务、回收进程和离线复算实测证据。
---

# UAV 仿真开发

## 从当前项目选择实现

先读元 SKILL 的项目规范和需求入口，再查 `products/uav` 当前 Profile。工作副本通常是 `/workspace/src/uav_qywx`。从 `sim/aerostack2` 的 `config.yaml`、`start.sh`、`qywx-executor.py`、`flight.py` 和实际能力清单追踪动作。区分包已安装、启动脚本已启用、服务在线和实测成功。保留已有三步任务入口。

- 优先复用已有控制链。单点看 GoTo，连续路径先核对现有 motion behaviors 的 FollowPath 配置、插件、动作定义和坐标系。只在现成行为无法满足明确的连续性、时序或约束时，再调查其他生成器。安装包清单不能证明节点已经启动。机头约束、路径几何和终态按需求单独决定。
- 起点使用落地、未解锁、位置稳定时的相对基准。区分相对高度与世界坐标，检查反馈新鲜度、连续窗口和目标误差。状态成功后还需核对动作效果。机体系速度与世界系位移不可直接比较。回到目标点后检查速度与连续位置再切换阶段。落地需同时核对近原点、地面状态、解除锁定和任务终态。
- 同步实现声明、实际清单与执行器。核实能力枚举包含任务所需 ID，不要求返回集合恰好等于本次用到的子集。参数检查覆盖类型、有限值、上下限、组合与未知字段。原提交器可能仅支持固定任务，测试其他任务可直接使用下述脚本。

## 开发会话内实际调用两个脚本

使用本 SKILL 加载回执给出的目录。当前标准 Bundle 的只读位置如下，若与回执不同按回执调整。每次 Bash 调用重新设置变量。两个脚本均在平台目录内，项目里不需要复制。先对工作副本改动文件做语法检查和参数反例，随后用第一个正例同时验证加载和动作。

```bash
S=/qywx-bundle/uav_qywx/.qywx/development/uav/aerostack2-sitl-development/scripts
cd /workspace/src/uav_qywx/sim/aerostack2
python3 -m py_compile flight.py qywx-executor.py
out=/workspace/delivery/case-01
bash "$S/run-sitl-case.sh" "$out" "$mission" --reject "$negative"
```

将 `mission` 与 `negative` 设为自己准备的 QYWX JSON 文件。负例使用同一 agent 和不同任务 ID，缺少合适的在线负例时省略 `--reject` 并保留离线负例。每次指定全新输出目录。仅限本机隔离 SITL Profile（network none），同一容器串行，运行前不要另起仿真。脚本加载 ROS 及工作区、核验就绪、提交任务、保存终态边界并限时回收自己的进程。每个用例只运行一个正例。执行失败读取 `qywx-result.json`、`launcher.log` 与 `flight.log`，按最早错误处理。

在同一个 shell 中紧接着实际执行离线核验。按事前规格指定位置窗口直径上限 `limit`（米）和其他检查项。帮助可单独运行 `python3 "$S/recheck-evidence.py" --help`。下面给出空中终态和原任务回归的调用形式。

```bash
python3 "$S/recheck-evidence.py" "$out" --end airborne --max-diameter-m "$limit" > "$out/recheck-01.json"
old=/workspace/delivery/regression-01
bash "$S/run-sitl-case.sh" "$old" three-step-mission.json &&
python3 "$S/recheck-evidence.py" "$old" --end landed --max-end-offset-m 0.55 &&
python3 verify-track.py "$old"
```

- 依据行为选用 `--window-s`、`--entry-xy-m`、`--entry-z-m LOW HIGH`、`--min-rise-m`、`--min-turn-deg`、`--radius-m LOW HIGH`、`--max-drop-m` 或终点范围等。检查连续转动用有符号净角，避免往返摆动增加圈数。核对中段高度、最大回落与最终位置窗口。额外约束用独立检查补足。无阈值时只汇总证据，不能宣称物理动作通过。
- 位姿来自 Gazebo 的模型真值，末段按任务终态时保存的字节边界截取，用仿真时钟计算。旧日志没有边界时标注 `legacy log end`，可能混入停栈，不能替代有边界的验收。核对 `requested.json`、`qywx-request.json`、`qywx-result.json`、`flight-result.json`、`telemetry.jsonl` 与 `ground-truth.log`。只改判定方式时在同一目录重算，另存新结果，保留原判据。
- 自测结果、实发参数、执行与清理耗时、原能力回归、未决问题写回需求与 NOTES。按元 SKILL 逐层审查，平台候选保留共用脚本，具体动作和默认值归能力层。
