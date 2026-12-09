---
name: go2w-skill-development
description: 开发或复测 QYWX GO2-W 机器狗的模组技能。开工先调用 hardware-skill-development-loop，再调用本平台 SKILL。提供行为树、插件构建、仿真预检和 Gazebo 验收方法。
---

# 开发 GO2-W 模组技能

模组技能开发必须先调用 `hardware-skill-development-loop`。若本平台 SKILL 已先被调用，下一项工具调用立即用 `Skill` 补调元 SKILL，之后再查项目。已进入模组技能开发流程且技能列表缺少元 SKILL 时，报告 `skillsDirs` 配置缺口，将开发标为待开始。

## 工作流程

1. 完成开工调用后读元 SKILL 的[理解项目规范](../hardware-skill-development-loop/references/understand-qywx-project.md)，再确认 Product、Profile 和生效链。按当前 Profile 确认工作副本、目标实例与执行器。续跑先读取进度记录，再检查记录中的插件、用例和证据。排查异常时先保留任务 ID、日志和遥测。
2. 从[项目自带示例](references/capabilities.md#按需求选择现有示例)选同类行为树和输入契约。同步 XML、能力清单及参数 schema。新增节点时沿用已验证的插件骨架，先在目标容器用当前 overlay 编译最小插件，再核对执行器实际加载的共享库和真实冒烟。
3. 用 Profile 的托管入口启停目标仿真，再跑预检。Gazebo 的 HOME 应可写，停机只操作托管仿真的进程。运动验收前测当前 RTF，确认连续低速和机身高度稳定，按[时钟及停稳预检](references/simulation.md#时钟及停稳预检)处理固定墙钟等待。动作控制先做开阔地短程探针。已有带障碍正例矩阵时，由矩阵首个正例兼做障碍探针并直接留证。
4. 同时检查执行器终态和真实动作。前探的停稳以终态前连续的原始机身线速度为准。缺目标的静止观察期间不发送主动位置保持指令。低姿态任务要看实际降低、前行、净空，以及完全出洞并停稳后恢复起始站姿。批量动作验收用低开销里程计和关节反馈，另做材质取帧和图形回放。
5. Gazebo 动作期限以有效仿真时间计算，数据新鲜度和断流后的退出以单调墙钟衡量。修改计时应覆盖时钟切换、回拨及冻结，并用实测任务确认停轮和失败终态。
6. 交付前按元 SKILL 的[回灌约定](../hardware-skill-development-loop/references/skill-iteration.md#验收后的经验回灌)写 NOTES，逐行检查能力、平台和元 SKILL。仅在当前世界验证的摆位、顶板尺寸、增益和步长放入能力证据。平台候选收录能用于其他 GO2-W 能力的排查或验收方法，并说明适用条件。首次通过的新能力交付能力 SKILL 候选和同矩阵复测入口。

站立前探 Bundle 带有 `sim/go2w/acceptance/matrix.json` 时，从同目录 README 进入。开发先运行 `bash sim/go2w/acceptance/run-stand-probe.sh implementation`，再用同入口的 `suite` 逐项验收并存进度。独立复测直接用 `suite --fresh`，执行相同矩阵并生成新证据。命令输出含 ROS 环境、就绪、复位、动作及采样计时。

站立前探先确认是否需要到点转向和主动停稳。保持原朝向的场景沿用[共用验收约定](references/stand-probe.md)里的已验证节点行为。复测恢复时先用 `summary` 核对用例、原任务和终态，按待跑项继续。世界、桥接控制或模型输入发生变化时重新收集受影响的通过证据。整理候选先读已生成的证据交接和骨架，补写经验。只有报告或输入异常时才复查源码。

项目已有匹配验收入口时，用 `survey --write-plan` 取得阶段计划。空白项目先按需求与实际入口写最小计划，旧场景的绝对起点或高度只在已验证的场景复用。遇到未解释的启动故障、接口差异或同一判据两次失败，先取得最小证据；有联网工具时按元 SKILL 的查证步骤在下一次尝试前查上游。独立复测已有实现时直接使用 `suite --fresh`，由批量入口负责启动和就绪检查。拿到路径后只读本次改动所需的接口。

开发低姿态能力时，在选关节位置或扫描增益前读[低姿就绪与零轮速漂移](references/low-posture-stability.md)。用短程探针核实三维反馈和静止基线，再组合动作与障碍。

## 在仿真容器里调用脚本

用当前 Profile 的 ROS 与执行器 overlay。这些命令以 `${LOOM_SKILL_DIR}` 指向的只读 Skill 目录运行，输出写入当前 Bundle。

- **启动后预检**。运行 `python3 "${LOOM_SKILL_DIR}/scripts/preflight.py"`。平移演示用 `--motion` 测 RTF 并核对连续低速和机身高度，已知当前 XML 的固定停稳等待时传 `--stop-wall-s`。低姿态控制加 `--require-3d --require-joints`。用 `--capability <id>` 核对能力，可重复。导航任务加 `--nav2`。按 JSON 中的失败项定位世界、话题或服务。
- **距离调整与双向验收**。复用[演示验收入口](references/simulation.md#距离调整与双向验收)做离线冒烟和 Gazebo 正反向实测，按任务 ID 保存独立帧和执行器终态。
- **构建并核实插件**。以 `GO2W_BUILD_QUIET=1` 运行 `bash "${LOOM_SKILL_DIR}/scripts/build-plugin.sh" build <源码目录> <构建目录> <插件目录> <库名.so>`，目录均在当前工作区。每次生成 `<构建目录>/receipts/<尝试>/receipt.json` 和完整日志。首次编译记录退出码 0 且本次生成的共享库。配置托管入口后，调用同一项目矩阵的 `verify-suite.py --ready` 取得就绪回执。需要切换到新世界、插件或能力配置时加 `--restart`。命令及输出见[构建和就绪入口](references/simulation.md#构建和就绪回执)。
- **提交并验证新动作**。运行 `python3 "${LOOM_SKILL_DIR}/scripts/verify-motion.py" --capability <id> --params '<JSON>' --output <报告.json>`。开阔地选短行程，带洞口时附加 `--world-sdf <实际加载的SDF> --roof <model/link/collision>`。可显式用 `--place X Y Z YAW` 摆位。读 `checks` 定位首个失败阶段，用同一配置复测。
- **批量仿真验收**。在当前 Bundle 启动仿真并加载新插件后，运行 `python3 "${LOOM_SKILL_DIR}/scripts/verify-suite.py" --workspace "$PWD" --matrix <当前项目矩阵>`。开阔地冒烟通过后直接提交矩阵，首个带顶板正例同时验证碰撞场景，后续按矩阵顺序执行。脚本记录期望、真实终态、执行器日志、双时钟和实测关节轨迹。
- **离线查看失败轨迹**。运行 `python3 "${LOOM_SKILL_DIR}/scripts/motion-summary.py" <motion.json> --executor-log <本任务日志>`。先读达标时点、稳定窗口、样本缺口和终态，再按[低姿排查](references/low-posture-stability.md#姿态到位后仍超时)定位节点。
- **保存和续跑**。运行 `python3 "${LOOM_SKILL_DIR}/scripts/resume_record.py" show` 读取 `delivery/acceptance/progress.json`。构建和其他关键证据可用 `record --stage <阶段> --next <下一步> --evidence <文件>` 补记。工作区、矩阵、世界、有效能力配置和插件哈希均相同可用 `verify-suite.py --resume`；变更后使用新的输出目录。

## 按需查阅

以 `${LOOM_SKILL_DIR}` 为基准解析参考文档路径。

- 设计行为树、清单、参数或新增节点时读[能力契约](references/capabilities.md)。
- 核对仿真命名、载入环境、矩阵和证据格式时读[仿真验收](references/simulation.md)。
- 诊断已有异常时读[故障排查](references/troubleshooting.md)。
- 维护本技能时，将复现条件、证据和回归结果记到[验证记录](references/NOTES.md)。把新的可复用判据写入本技能，在独立 Bundle 用原场景复测，直到满足验收条件。
- 站立前探工具的装载方法、仿真漂移诊断、复位和宿主采样门禁见[站立前探共用矩阵](references/stand-probe.md)。
