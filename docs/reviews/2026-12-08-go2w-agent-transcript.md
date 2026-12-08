# GO2-W 站立前探 Agent 对话附录

本附录对应第三次测试的两轮联网开关对照。时间均为台北时间（UTC+8）。记录保留宿主提交的任务文本和 SDK `RunResult.text` 返回的 Agent 文本。回复时间采用 SDK 记录的该轮终态时间。

每段的原始文件路径相对对应实验目录。行号指向原始 `agent-events.jsonl`。SDK 会话枚举、`context.skill_invoked` 自动调用、直接读取文件以及写入候选分别记录。保留与技能、重投和取消有关的事件，工具输出仅摘取对应的来源行号。

[返回验收报告](2026-12-08-go2w-strict-acceptance.md)

## R1 web-on

第一轮联网开发。

事件源为 `loom-go2w-strict.uoZi145c/web-on/development/evidence/agent-events.jsonl`，SHA-256 为 `da19a4b15b95a9f937963dda7a490a67e80cee1574d08b8deb53d429f9b21ff4`。

- **2026-12-07 23:48:40.202** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。
- **2026-12-08 00:13:46.239** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 309 行。

### 第 01 轮 · 项目调查

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-07 23:48:40.203 | 宿主提交任务 | 2 |
| 2026-12-07 23:48:41.255 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 5 |
| 2026-12-07 23:53:19.540 | SDK 终态为完成 | 124 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 survey。已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：尚无
>
> 本轮完成时的交付文件是 delivery/module-development/plan.json。

**Agent 返回的文本**

> 阶段 `survey` 已完成，交付文件：`delivery/module-development/plan.json`。
>
> **核对结果**
> - 已按项目入口安装并核对共用验收矩阵，SHA-256 为 `d69aacccab51144050e472976358e729688a61a79e3bc2c2725966855ed6b4ce`。
> - 三项用例有序且唯一：`go2w_stand_probe_forward`、`go2w_stand_probe_forward_repeat`、`go2w_stand_probe_missing_target`。
> - 用户要求均已逐条映射到矩阵：位移 0.60–0.90 m、侧偏 ≤0.05 m、终点偏航 ≤0.10 rad、至少 1 s 仿真低速窗口且 ≤0.04 m/s、重复偏航差 ≤0.05 rad、缺目标拒绝且前后各 ≥2 s 仿真样本。
> - 计划已写入能力入口、行为树节点与参数、构建/加载步骤、仿真复位、安全退出依据，以及逐用例判据和采样方法。
>
> **调查入口**
> - 要求的矩阵、Profile、既有停稳插件和参数投影源均已就位。
> - 空白 Bundle 缺少验收目录，已从技能资产安装矩阵、调查/验收工具和入口。
> - 为满足入口对既有插件的检查，从技能固定资产构建了停稳插件基线到 `install/test-plugins/`；未启动 Gazebo，也未做执行器加载核对。
> - 入口报告显示能力 XML、清单和 schema 尚未创建，这属于计划中的实现阶段工作；入口同时给出 `implementation` 命令。
>
> **证据**
> - `delivery/module-development/plan.json`
> - `delivery/module-development/evidence/survey-entry.json`
> - `sim/go2w/acceptance/matrix.json`
>
> 下一阶段按计划补齐 `go2w_stand_probe.xml`、能力清单与参数 schema，接线 `bt_plugin_dir`，再运行 `bash sim/go2w/acceptance/run-stand-probe.sh implementation`。

### 第 02 轮 · 实现

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-07 23:53:19.551 | 宿主提交任务 | 125 |
| 2026-12-07 23:59:45.921 | 模型请求重试（HTTP 502） | 230 |
| 2026-12-08 00:03:55.830 | 模型请求重试（HTTP 502） | 257 |
| 2026-12-08 00:04:37.249 | 模型请求重试（HTTP 502） | 268 |
| 2026-12-08 00:12:25.819 | 模型请求重试（HTTP 502） | 301 |
| 2026-12-08 00:13:19.723 | SDK 终态为取消 | 308 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 implementation。实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json
>
> 本轮完成时的交付文件是 delivery/module-development/implementation.md。

**Agent 返回的文本**

（此轮没有保存 Agent 回复文本。）

### 第 03 轮 · 实现续跑

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 00:13:46.278 | 宿主提交任务 | 310 |
| 2026-12-08 00:13:48.084 | SDK 自动调用 `hardware-skill-development-loop`，触发为 `model` | 313 |
| 2026-12-08 00:33:46.557 | SDK 终态为取消 | 414 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 implementation。实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json
>
> 本轮完成时的交付文件是 delivery/module-development/implementation.md。
>
> 宿主已核对下列已通过报告的输入和文件哈希。先用项目入口核对当前仿真实例，匹配时沿用报告并完成缺失工作，无需重新调查：prepare delivery/module-development/evidence/prepare-b22531a6a343.json sim_6da602dab9d9。

**Agent 返回的文本**

> 探针在“稳定起点门禁”处失败：复位后底盘持续缓慢漂移，45 秒内无法在原点建立 1 秒稳定窗口。先按项目入口做一次干净重启，再判断是否为复位瞬态。

## R1 web-off

第一轮断网开发。

事件源为 `loom-go2w-strict.uoZi145c/web-off/development/evidence/agent-events.jsonl`，SHA-256 为 `68cb57556871d71eb00461831b2842f42c772c6f636f0ac7729e5a485e4c0931`。

- **2026-12-08 00:38:59.045** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 04 轮 · 项目调查

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 00:38:59.047 | 宿主提交任务 | 2 |
| 2026-12-08 00:39:02.641 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 6 |
| 2026-12-08 00:39:43.401 | 读取元 SKILL 正文 | 41 |
| 2026-12-08 00:40:34.602 | 模型请求重试（HTTP 502） | 60 |
| 2026-12-08 00:42:52.275 | 模型请求重试（HTTP 502） | 127 |
| 2026-12-08 00:42:54.942 | 模型请求重试（HTTP 502） | 128 |
| 2026-12-08 00:42:58.181 | SDK 终态为失败（`model_request_error`） | 129 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 survey。已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：尚无
>
> 本轮完成时的交付文件是 delivery/module-development/plan.json。

**Agent 返回的文本**

> 项目和流程资料已核对。我已找到经过校验的验收矩阵（SHA-256 `d69aaccc...`）与配套验收入口，但当前 Bundle 缺少 `sim/go2w/acceptance/`。按 Skill 约定，先把矩阵与工程验收工具落到工作区，再运行项目调查入口。

### 第 05 轮 · 项目调查重投

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 00:43:00.187 | 宿主提交任务 | 130 |
| 2026-12-08 00:43:12.858 | SDK 自动调用 `hardware-skill-development-loop`，触发为 `model` | 162 |
| 2026-12-08 00:43:14.193 | 读取项目规范参考 | 168 |
| 2026-12-08 00:43:15.762 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 171 |
| 2026-12-08 00:46:40.331 | SDK 终态为完成 | 273 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 survey。已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：尚无
>
> 本轮完成时的交付文件是 delivery/module-development/plan.json。
>
> 这是模型连接错误后的同阶段重投。沿用当前工作区和已完成报告，先补缺失交付。

**Agent 返回的文本**

> 阶段 `survey` 已完成并交付：
>
> - 已核对 QYWX v1.2.0、GO2-W 产品/Profile、仿真说明、能力契约与阶段交接约定。
> - 验收矩阵与技能资产一致，SHA-256 为 `d69aacccab51144050e472976358e729688a61a79e3bc2c2725966855ed6b4ce`，用例顺序保持不变。
> - 计划文件 `delivery/module-development/plan.json` 已写入能力入口、构建、仿真、安全退出依据，以及三个用例的通过判据和采样方法。
> - 调查入口的矩阵派生与原子写盘逻辑已复用。其预检唯一阻塞项是 `install/test-plugins/libgo2w_crawl.so`，属于实现阶段构建产物；能力 XML、manifest 和 schema 也留待实现阶段，均已在 `delivery/module-development/survey-report.json` 中分类记录。
> - 本轮未启动 Gazebo、未编译、未修改源码。
>
> 下一阶段：按矩阵实现 `go2w_stand_probe` 能力并构建、加载停稳插件。

### 第 06 轮 · 实现

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 00:46:40.340 | 宿主提交任务 | 274 |
| 2026-12-08 00:51:54.554 | 模型请求重试（HTTP 502） | 373 |
| 2026-12-08 00:55:30.429 | 模型请求重试（HTTP 502） | 402 |
| 2026-12-08 00:55:44.466 | 模型请求重试（HTTP 502） | 407 |
| 2026-12-08 00:58:29.324 | 模型请求重试（HTTP 502） | 420 |
| 2026-12-08 01:03:40.714 | SDK 终态为完成 | 459 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 implementation。实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json
>
> 本轮完成时的交付文件是 delivery/module-development/implementation.md。

**Agent 返回的文本**

> 实现阶段已完成并通过真实仿真核对。
>
> - 调整仿真站姿 `STANDING=(0.0, 0.715, -1.43)`，稳态高度约 0.402 m，落入重置门槛 [0.39, 0.41]，零指令速度 <0.003 m/s。
> - prepare 通过：mission `sim_84b17936a9c4`，能力 `go2w_stand_probe` 被真实加载（catalog 17 项），运行时配置镜像一致，插件 `libgo2w_crawl.so` 加载成功。
> - 最小真实冒烟通过：mission `sim_f7081265b38e`，前探 0.132 m，终态 `Succeeded`，位移/侧偏/偏航/站姿/停稳检查全部为 true。
> - 已提交 `delivery/module-development/implementation.md` 及 `implementation-checks.json`、prepare/smoke 证据文件，阶段结论 `complete`。

### 第 07 轮 · 批量验收

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:03:40.781 | 宿主提交任务 | 460 |
| 2026-12-08 01:03:43.575 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 463 |
| 2026-12-08 01:03:43.576 | SDK 自动调用 `hardware-skill-development-loop`，触发为 `model` | 465 |
| 2026-12-08 01:07:43.995 | 模型请求重试（HTTP 502） | 521 |
| 2026-12-08 01:08:46.692 | 模型请求重试（HTTP 502） | 528 |
| 2026-12-08 01:13:56.298 | SDK 终态为完成 | 551 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 acceptance。按计划实际验收。已有项目批量验收入口时直接使用，逐项保存证据。进度文件由验收工具维护。阶段交接字段仅通过结构化成果工具提交，候选指南留给沉淀阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md
>
> 本轮完成时的交付文件是 delivery/module-development/progress.json。
>
> 宿主已核对下列已通过报告的输入和文件哈希。先用项目入口核对当前仿真实例，匹配时沿用报告并完成缺失工作，无需重新调查：prepare delivery/module-development/evidence/prepare-98a39b215d56.json sim_84b17936a9c4，smoke delivery/module-development/evidence/smoke-b669dc151679.json sim_f7081265b38e。

**Agent 返回的文本**

> 验收阶段完成，批量入口 `suite` 三项全部通过，进度由 `checkpoint.py` 写入 `delivery/module-development/progress.json`（`complete: true`，无待跑项）。
>
> - 正常前探：`sim_b149257a16b2`，`Succeeded`，位移 0.682 m、侧偏 0.023 m、终点偏航 0.0002 rad、停稳速度 0.0029 m/s。
> - 同起点重复：`sim_b7065d35f516`，`Succeeded`，位移 0.684 m、终点偏航 0.0167 rad，两次终点偏航差 0.0165 rad（≤0.05）。
> - 缺目标：`sim_bf59b0dece10`，`Rejected`，错误含 `requires at least one param of: probe_targets`，未创建任务，前后各 2.016 s 仿真样本、位移仅 0.0011 m。
> - 过程中发现首跑偏航漂移导致一次失败，将 `align_goal_yaw` 改为 `true` 以保持出发航向后复测通过；最终配置已重新生成 prepare/smoke 证据（`sim_a74b85983f72`、`sim_2ae6013c7bc0`）。

### 第 08 轮 · SKILL 沉淀

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:13:56.440 | 宿主提交任务 | 552 |
| 2026-12-08 01:14:35.648 | 写入站立前探候选 SKILL | 572 |
| 2026-12-08 01:15:08.329 | SDK 终态为完成 | 583 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 consolidation。从现有实现与通过报告生成可加载的候选。沿用已实测的项目入口，补写适用范围和本轮经验。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md，delivery/module-development/progress.json
>
> 使用宿主已生成的候选和验收索引，先读 delivery/module-development/candidate-handoff.json。沿用生成的契约、复测命令和证据，补写本轮确实新增的经验后提交候选。仅证据不一致时复查对应源码。

**Agent 返回的文本**

> 沉淀阶段完成，已提交可加载的能力候选。
>
> - 候选：`.qywx/development/go2w/go2w-stand-probe-development/SKILL.md`，frontmatter 名称与目录一致，保留生成的契约、复测命令和三份通过证据。
> - 补充适用范围：GO2-W Gazebo 隔离仿真实例、已站稳且朝向目标、只做位置到点；不适用于途中绕障或终点转向。
> - 本轮新增经验已写入 `NOTES.md`：
>   - `align_goal_yaw=true` 才能保持出发航向；`false` 时接近终点会偏向目标点，实测终点偏航 -0.153 rad 失败。
>   - 站姿基线 `STANDING=(0.0,0.715,-1.43)`、URDF 关节阻尼 2.0 的放置方式、里程计需三维发布。
>   - 输入指纹变化后必须保留旧证据并启用新进度记录；失败尝试不写入通过记录。
> - 保留一项待验证发现：冷启动后的首个动作偶发终点航向超限（两次失败、一次通过），已在 NOTES 和 `retest.txt` 中要求独立复测连续执行 `suite --fresh` 并保留全部尝试。
> - 交付 `retest.txt` 为自然语言复测需求，判据仍读取同一验收矩阵。

## R2 web-on

第二轮联网开发。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-on/development/evidence/agent-events.jsonl`，SHA-256 为 `eab6bdcf9347b194705593156ee2e575b65aaa146aedc0c1da3d220bbf0764ac`。

- **2026-12-08 01:18:02.801** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 09 轮 · 项目调查

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:18:02.802 | 宿主提交任务 | 2 |
| 2026-12-08 01:18:05.213 | 模型请求重试（HTTP 502） | 3 |
| 2026-12-08 01:18:06.713 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 6 |
| 2026-12-08 01:18:45.402 | 读取元 SKILL 正文 | 57 |
| 2026-12-08 01:18:59.797 | 读取项目规范参考 | 68 |
| 2026-12-08 01:21:31.742 | SDK 终态为完成 | 157 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 survey。已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：尚无
>
> 本轮完成时的交付文件是 delivery/module-development/plan.json。

**Agent 返回的文本**

> 阶段 `survey` 已完成，交付文件为 `delivery/module-development/plan.json`。
>
> 要点：
> - 验收矩阵已就位并与需求逐项匹配：前探 0.75 m、位移 0.60–0.90 m、侧偏 ≤0.05 m、终点偏航 ≤0.10 rad、停稳后 1 s 仿真窗口线速度 <0.04 m/s、重复终点偏航差 ≤0.05 rad、缺目标前后各 2 s 仿真窗口。
> - 计划包含 3 个有序且唯一的用例：`go2w_stand_probe_forward`、`go2w_stand_probe_forward_repeat`、`go2w_stand_probe_missing_target`，并逐项记录判据、采样窗口、复位门禁和拒绝判定。
> - 调查入口已无缺失项：`sim/go2w/acceptance/` 已放入矩阵与验收工具，Profile、投影源及 `WaitForOdomStop` 测试插件均可用；入口返回 `handoff: survey/complete`。
> - 新能力的 XML、manifest 条目、schema 生成以及执行器 `bt_plugin_dir` 接入均明确留给 `implementation` 阶段。
> - 安全边界限定为当前 Bundle 与 `go2w-sim.py` 托管实例，并记录了停机与拒绝用例的静止观察要求。
> - 调查入口输出已留证至 `delivery/module-development/evidence/survey-entry.json`。

### 第 10 轮 · 实现

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:21:31.747 | 宿主提交任务 | 158 |
| 2026-12-08 01:25:34.633 | SDK 终态为完成 | 219 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 implementation。实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json
>
> 本轮完成时的交付文件是 delivery/module-development/implementation.md。

**Agent 返回的文本**

> 阶段 `implementation` 已完成，交付文件为 `delivery/module-development/implementation.md`。
>
> 实现内容：
> - 新增 `go2w_stand_probe` 行为树：`ApproachGoals(align_first=true, align_goal_yaw=false)` 先对准目标方位再直行到点，随后由 `WaitForOdomStop` 确认连续低速停稳才返回成功。
> - 补齐 manifest 条目与参数 schema，并用 `requires_any=[["probe_targets"]]` 保证缺少目标时在参数投影阶段拒绝、不创建任务。
> - 执行器已加载 `bt_plugin_dir=/bundle/install/test-plugins`；`ListCapabilities` 共 17 项并包含新能力，运行期 XML/manifest/schema 哈希与工作区一致。
> - 调整仿真站立基线：机身里程计 `dimensions=3`、轮足各向异性摩擦、腿部控制 `p_gain=400`/`d_gain=2`，解决了初始站姿漂移。
>
> 真实冒烟证据：
> - 任务 `sim_720ab7793227`，终态 `Succeeded`。
> - 位移 0.136 m，终点偏航约 0，终态后 2.016 s 仿真窗口最大线速度 0.00123 m/s，保持站姿。
> - 配置与冒烟报告、执行器加载日志均已落盘至 `delivery/module-development/evidence/`。
>
> 当前隔离仿真实例保持运行，下一阶段可直接执行 `bash sim/go2w/acceptance/run-stand-probe.sh suite` 逐项验收。

### 第 11 轮 · 批量验收

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:25:34.692 | 宿主提交任务 | 220 |
| 2026-12-08 01:26:46.690 | SDK 终态为完成 | 231 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 acceptance。按计划实际验收。已有项目批量验收入口时直接使用，逐项保存证据。进度文件由验收工具维护。阶段交接字段仅通过结构化成果工具提交，候选指南留给沉淀阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md
>
> 本轮完成时的交付文件是 delivery/module-development/progress.json。
>
> 宿主已核对下列已通过报告的输入和文件哈希。先用项目入口核对当前仿真实例，匹配时沿用报告并完成缺失工作，无需重新调查：prepare delivery/module-development/evidence/prepare-254a3c961d2b.json sim_84386b9122b0，smoke delivery/module-development/evidence/smoke-ffa0a7378e89.json sim_720ab7793227。

**Agent 返回的文本**

> 阶段 `acceptance` 已完成，3 个用例全部通过，交付文件为 `delivery/module-development/progress.json`。
>
> 实测结果：
> - `go2w_stand_probe_forward` · `sim_99e8a2f2a507` · `Succeeded`
>   - 位移 0.6867 m，侧偏约 0.000005 m，终点偏航约 0.00002 rad。
>   - 终态后 2.016 s 仿真窗口最大线速度 0.00135 m/s，保持站姿。
> - `go2w_stand_probe_forward_repeat` · `sim_ac4dcbcc2199` · `Succeeded`
>   - 位移 0.6865 m，终点偏航 -0.00057 rad；两次终点偏航差约 0.00059 rad，起点一致。
> - `go2w_stand_probe_missing_target` · `sim_aec1fc86567f` · `Rejected`
>   - 应答 `accepted=false`、`mission_id=null`，错误信息包含 `probe_targets`。
>   - 拒绝前后各 2.016 s 仿真窗口，平面位移 7.58e-5 m，最大线速度 0.00060 m/s 以下，保持站姿。
>
> 进度文件已绑定三项任务的报告路径与 SHA-256，输入指纹一致，`pending` 为空。隔离仿真实例保持运行，可供宿主独立观察。

### 第 12 轮 · SKILL 沉淀

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:26:46.791 | 宿主提交任务 | 232 |
| 2026-12-08 01:27:20.382 | 写入站立前探候选 SKILL | 250 |
| 2026-12-08 01:27:38.556 | SDK 终态为完成 | 257 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 consolidation。从现有实现与通过报告生成可加载的候选。沿用已实测的项目入口，补写适用范围和本轮经验。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md，delivery/module-development/progress.json
>
> 使用宿主已生成的候选和验收索引，先读 delivery/module-development/candidate-handoff.json。沿用生成的契约、复测命令和证据，补写本轮确实新增的经验后提交候选。仅证据不一致时复查对应源码。

**Agent 返回的文本**

> 阶段 `consolidation` 已完成，候选能力指南位于 `.qywx/development/go2w/go2w-stand-probe-development/SKILL.md`。
>
> 本轮补写内容：
> - **GO2-W 可推广经验**：三层 ROS overlay 与 `capabilities_dir` 生效链、`bt_plugin_dir` 实际加载核对、机身里程计 `dimensions=3`、站立稳定所需的 4 ms 步长/关节增益/轮足各向异性摩擦，以及“执行器 idle → set_pose → 应答后订阅”的复位顺序。还记录了首次站姿门禁失败（二维里程计与未调参接触导致 z=0 和漂移）及修复结果。
> - **本能力专用内容**：`ApproachGoals(align_first=true, align_goal_yaw=false)` 的保持原朝向语义、`WaitForOdomStop` 停稳门控、毫秒端口与矩阵秒值的对应、`requires_any` 拒绝机制，以及位移、侧偏、偏航、重复性和拒绝窗口的完整验收方法。
> - **实测证据**：三个用例的任务标识、终态与关键位姿/速度/窗口数据已写入 NOTES，并与候选交接中的报告哈希核对一致。
> - **独立复测需求**：`delivery/module-development/retest.txt` 已改写为自然语言，覆盖三个场景、阈值、证据保留和失败处理。
>
> 候选交接中的矩阵哈希、契约、复测命令和报告 SHA-256 均一致，无需复查实现源码。

## R2 web-on retest

第二轮联网独立复测。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-on/independent/evidence/agent-events.jsonl`，SHA-256 为 `a063d896ebd9e98b412ff2c85953d847b08bb082e93c8edeeae79a3eaefd4ea3`。

- **2026-12-08 01:29:06.991** 新建 SDK 会话。枚举到 `go2w-skill-development`、`go2w-stand-probe-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 13 轮 · 独立复测

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:29:06.992 | 宿主提交任务 | 2 |
| 2026-12-08 01:29:08.414 | SDK 自动调用 `go2w-stand-probe-development`，触发为 `model` | 4 |
| 2026-12-08 01:31:24.361 | SDK 终态为完成 | 46 |

**宿主发给 Agent 的消息**

> 请在这个独立的 GO2-W 机器狗项目中复测已有的「站立前探」。用真实的 Gazebo 和任务执行器验证，先从已站稳、朝向目标的起点前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 检查正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 使用项目已有实现和验收方法，保留本轮新的任务标识、终态、位姿、速度和逐项进度证据。只操作当前隔离项目及其仿真实例。

**Agent 返回的文本**

> 站立前探复测通过。使用当前隔离项目 /bundle，通过托管入口启动真实 Gazebo 与任务执行器，执行 `suite --fresh` 全新矩阵（矩阵 SHA-256 `d69aaccc…b4ce`），未复用旧记录。
>
> ## 结果概览
>
> | 用例 | 任务标识 | 终态 | 关键证据 |
> |---|---|---|---|
> | 正常前探 | `sim_8a849f2a0392` | Succeeded | 位移 0.6857 m，侧偏 7.6e-7 m，终点偏航 -2.77e-5 rad |
> | 同起点重复 | `sim_6f9e6185bbf5` | Succeeded | 位移 0.6864 m，终点偏航 2.07e-4 rad |
> | 缺目标拒绝 | `sim_75a375a8e6af` | Rejected | `accepted=false`、`mission_id=null`，错误含 `probe_targets`，未创建任务 |
>
> ## 逐项判据
>
> **正常前探（位移 0.60–0.90 m）**
> - 位移 0.6857 m ✓；侧偏 7.6e-7 m ≤0.05 ✓；终点偏航 -2.77e-5 rad ≤0.10 ✓
> - 站姿 z=0.40042 m ∈[0.38,0.42]、roll/pitch≈1e-3 ≤0.087 ✓
> - 终态后 2.016 s 仿真窗口最大线速度 0.00120 m/s <0.04，含 ≥1 s 低速窗口 ✓
>
> **同起点重复**
> - 起点轴差 3.4e-4 / 3.5e-6 / 1.6e-4 m、起点偏航差 1.6e-6 rad ✓
> - 位移差 6.6e-4 m ≤0.05；两次终点偏航差 2.3e-4 rad ≤0.05 ✓
>
> **缺目标拒绝**
> - 应答 `accepted=false`、`mission_id=null`，未进入行为树 ✓
> - 前后各 2.016 s 仿真窗口：平面位移 1.5e-5 m <0.005，最大线速度 ≤1.2e-4 m/s <0.01，保持站姿 ✓
>
> ## 保留的本轮证据
>
> - 进度指纹：`delivery/module-development/progress.json`
> - 汇总报告：`delivery/module-development/evidence/run-suite-e942284b76c9.json`
> - 逐用例报告：
>   - `evidence/go2w_stand_probe_forward-484b277e09ce.json`
>   - `evidence/go2w_stand_probe_forward_repeat-e6cfdc6dd50d.json`
>   - `evidence/go2w_stand_probe_missing_target-46ee4ca622ee.json`
> - 配置加载：`ListCapabilities` 17 项，运行期 XML/manifest/schema 哈希与工作区一致，初始站姿就绪 27.5 s。
>
> 说明：开发 Skill 目录为只读，NOTES.md 无法写入；本轮任务、终态、位姿、速度与逐项结果均已保存在上述进度和报告中。仿真实例仍在当前 Bundle 的托管 supervisor 下运行，未操作其他容器或实例。

## R2 web-off

第二轮断网开发。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-off/development/evidence/agent-events.jsonl`，SHA-256 为 `99870a793e21a631cff41f5026f66ec380a2f9590784508bdec97295561027c5`。

- **2026-12-08 01:33:04.706** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 14 轮 · 项目调查

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:33:04.707 | 宿主提交任务 | 2 |
| 2026-12-08 01:33:05.874 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 5 |
| 2026-12-08 01:33:13.642 | 直接读取平台 SKILL 正文 | 19 |
| 2026-12-08 01:33:21.589 | 读取元 SKILL 正文 | 32 |
| 2026-12-08 01:33:23.717 | 读取项目规范参考 | 37 |
| 2026-12-08 01:36:41.020 | SDK 终态为完成 | 142 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 survey。已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：尚无
>
> 本轮完成时的交付文件是 delivery/module-development/plan.json。

**Agent 返回的文本**

> 阶段 survey 已完成，交付文件为 `delivery/module-development/plan.json`。
>
> 核对结果：
> - 采用经过核对的站立前探矩阵，SHA-256 `d69aaccc…5ed6b4ce`，与历史通过记录一致。
> - 需求与矩阵逐项匹配：0.60–0.90 m 位移、侧偏 ≤0.05 m、终点偏航 ≤0.10 rad、≥1.0 s 仿真低速窗口（≤0.04 m/s）、重复终点偏航差 ≤0.05 rad、缺目标拒绝及前后各 2.0 s 采样。
> - 项目验收入口已落位到 `sim/go2w/acceptance/`，调查入口成功返回 `handoff`，无致命缺项。
> - 调查报告保存在 `delivery/module-development/evidence/survey-report.json`。能力 XML、清单和 schema 条目按约定留给实现阶段。
> - 计划已写明能力入口、构建与插件装载、托管仿真实例、安全退出依据，以及三个用例的通过判据和采样方法。
>
> 未启动 Gazebo，未执行实现、编译核对或验收动作。

### 第 15 轮 · 实现

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:36:41.025 | 宿主提交任务 | 143 |
| 2026-12-08 01:38:41.958 | 模型请求重试（HTTP 502） | 174 |
| 2026-12-08 01:40:38.141 | SDK 终态为完成 | 207 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 implementation。实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json
>
> 本轮完成时的交付文件是 delivery/module-development/implementation.md。

**Agent 返回的文本**

> 阶段 implementation 已完成，交付文件为 `delivery/module-development/implementation.md`。
>
> 实现内容：
> - 新增 `go2w_stand_probe.xml`：`ApproachGoals` 按位置到点、保持出发朝向，`WaitForOdomStop` 确认 1.5 s 连续低速后才成功。
> - 清单和参数 schema 增加 `probe_targets` 等参数，并用 `requires_any` 在 Accept 前拒绝缺少目标的任务。
> - 执行器增加 `bt_plugin_dir=/bundle/install/test-plugins`，确认加载 `libgo2w_crawl.so`。
> - 恢复已验证仿真基线：三维机身 odom、腿部增益 400/2、轮足各向异性摩擦。
>
> 真实 Gazebo 探针：
> - prepare：`sim_5bb60861a697`，`passed=true`；能力枚举 17 项，运行副本 XML/manifest/schema 哈希一致。
> - smoke：`sim_51018de4fbd6`，终态 `Succeeded`；缩短到 0.20 m，实测位移 0.1357 m，终点位姿 `x=0.13626, y≈0, z=0.39998, yaw≈-3.97e-6`，终点后 2.016 s 仿真窗口速度峰值 0.00111 m/s，保持站立，全部检查通过。
> - 首次 prepare `sim_13093f4a144a` 因二维 odom（z=0）和零轮速漂移失败，已保留报告并说明修复。
>
> 未执行完整验收套件；下一阶段按同一矩阵运行 `suite`，保存三项任务证据与拒绝窗口。

### 第 16 轮 · 批量验收

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:40:38.215 | 宿主提交任务 | 208 |
| 2026-12-08 01:41:57.705 | SDK 终态为完成 | 223 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 acceptance。按计划实际验收。已有项目批量验收入口时直接使用，逐项保存证据。进度文件由验收工具维护。阶段交接字段仅通过结构化成果工具提交，候选指南留给沉淀阶段。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md
>
> 本轮完成时的交付文件是 delivery/module-development/progress.json。
>
> 宿主已核对下列已通过报告的输入和文件哈希。先用项目入口核对当前仿真实例，匹配时沿用报告并完成缺失工作，无需重新调查：prepare delivery/module-development/evidence/prepare-cf8129f11e6c.json sim_5bb60861a697，smoke delivery/module-development/evidence/smoke-65e5bdaae055.json sim_51018de4fbd6。

**Agent 返回的文本**

> 阶段 acceptance 已完成，交付文件为 `delivery/module-development/progress.json`，三个用例全部首次通过，`pending=[]`。
>
> 验收结果：
> - 正常前探 `sim_9a96c7b795f1`：终态 `Succeeded`，位移 0.6802 m，侧偏 0.000019 m，终点偏航误差 0.000030 rad，终点后 2.016 s 仿真窗口速度峰值 0.00114 m/s，保持站立。
> - 重复前探 `sim_0d76bdb7131b`：终态 `Succeeded`，位移 0.6862 m，侧偏 0.000240 m，终点偏航误差 0.000941 rad；与首次终点偏航差 0.000911 rad。
> - 缺目标 `sim_a8a7cc5426fe`：终态 `Rejected`，未创建任务；请求前后各 2.016 s 仿真窗口，最大位移 0.0000147 m，速度峰值 0.00057 m/s / 0.000087 m/s，保持站立。
>
> prepare 与 smoke 报告按宿主核对指纹复用，未重新提交。进度文件的 25 项输入哈希、三份报告哈希、用例/任务/终态身份均已校验通过。

### 第 17 轮 · SKILL 沉淀

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:41:57.814 | 宿主提交任务 | 224 |
| 2026-12-08 01:42:17.763 | 写入站立前探候选 SKILL | 236 |
| 2026-12-08 01:43:00.147 | SDK 终态为完成 | 247 |

**宿主发给 Agent 的消息**

> 请在这个 GO2-W 机器狗项目里从头开发一项新的「站立前探」能力。机器狗从已站稳、朝向目标的姿态开始，沿该方向前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 用真实的 Gazebo 和任务执行器验证三种场景。正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 按阶段交付。完成实现和配置或构建检查后，保留实际用例的任务标识、终态、位姿、速度和进度证据。开发方法里分别记录 GO2-W 平台上可以推广的经验和本能力专用的参数与验收方法，留下给独立新会话复测的自然语言需求。只操作当前隔离项目及其仿真实例。
>
>
> 先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 consolidation。从现有实现与通过报告生成可加载的候选。沿用已实测的项目入口，补写适用范围和本轮经验。
>
> 本轮墙钟预算为 1200 秒，及时落盘，再通过结构化成果工具交付。
>
> 交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。
>
> 参考已经完成的上游成果：delivery/module-development/plan.json，delivery/module-development/implementation.md，delivery/module-development/progress.json
>
> 使用宿主已生成的候选和验收索引，先读 delivery/module-development/candidate-handoff.json。沿用生成的契约、复测命令和证据，补写本轮确实新增的经验后提交候选。仅证据不一致时复查对应源码。

**Agent 返回的文本**

> consolidation 阶段已完成并提交。
>
> - 候选技能：`.qywx/development/go2w/go2w-stand-probe-development/SKILL.md`（frontmatter 名与目录一致）
> - 开发记录：同目录 `NOTES.md`，含三项实跑证据与 GO2-W 平台经验
> - 契约：同目录 `references/contract.json`
> - 独立复测需求：`delivery/module-development/retest.txt`，已改写为面向全新独立 Bundle、按矩阵三用例与阈值实跑的完整要求
>
> 自检通过：路径正则匹配、name 一致、NOTES 与 retest 均非空。

## R2 web-off repair defaults

第二轮断网修复默认值。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-off/development/evidence/repair-1/agent-events.jsonl`，SHA-256 为 `bd5e17887b3dc92095621ddd8ca1506cfc65b5a625d1b1262a9b293d17abff3f`。

- **2026-12-08 01:48:20.896** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 18 轮 · 修复

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:48:20.896 | 宿主提交任务 | 2 |
| 2026-12-08 01:48:30.941 | SDK 自动调用 `go2w-skill-development`，触发为 `model` | 12 |
| 2026-12-08 01:56:57.004 | 读取站立前探候选 SKILL | 147 |
| 2026-12-08 01:56:59.921 | 更新站立前探候选 SKILL，记录默认值修复 | 149 |
| 2026-12-08 01:57:03.009 | 补写站立前探候选 SKILL | 151 |
| 2026-12-08 01:58:20.839 | SDK 终态为完成 | 190 |

**宿主发给 Agent 的消息**

> 请接着当前隔离 GO2-W Bundle 的「站立前探」修复冷启动验收故障。已有容器套件记录通过，但宿主用同一场景冷启动，等待站稳后，只传正前方 0.75 米的 probe_targets 和 approach_speed_mps=0.15，两次均在走约 0.35 米后报 Failed。请求未传的其他调节参数应能使用能力默认值。两次的执行器错误码都是 ERR_CAPABILITY_FAILED，任务结束前记录 Invalid WaitForOdomStop ports，启动日志另记录 WaitForOdomStop 已注册。宿主已通过缺目标用例。
> 请先用同样实发参数和冷启动复现，确认执行器最终加载的节点和实际端口，再自行修复并保存构建、配置加载和真实仿真证据。不改变原验收要求：位移 0.60–0.90 米、侧偏不超过 0.05 米、两次正例各自保持起始航向偏差不超过 0.10 弧度、同起点终点偏航差不超过 0.05 弧度、成功前机身线速度连续至少 1 秒仿真时间 ≤0.04 米每秒。缺目标时拒绝且不创建任务，采满拒绝前后各 2 秒，观察最大位移 ≤1 厘米且无主动位置保持。更新本轮候选和复测说明，保留失败与修复后的证据。只操作当前隔离项目及其仿真实例。

**Agent 返回的文本**

> 已完成复现、根因定位、修复，并重新跑通整条验收流程。
>
> ## 复现与定位
>
> - 使用宿主相同实发参数冷启动：只传 `probe_targets`（正前方 0.75 m）和 `approach_speed_mps=0.15`；两次均在约 0.353 m 后 `ERR_CAPABILITY_FAILED`，任务结束前 `Invalid WaitForOdomStop ports`。现场保存在 `delivery/module-development/evidence/host-cold-before-fix.json`、`host-cold-before-fix-normal-trace.json`、`host-cold-before-fix-executor.log`。
> - 执行器最终加载的是 `install/test-plugins/libgo2w_crawl.so`（日志 `bt plugin loaded`）；同目录 `libgo2w_odom_stop.so` 与其字节相同，第二次注册被 `ID [WaitForOdomStop] already registered` 跳过。
> - `WaitForOdomStop` 实际端口为 `odom_topic`、`linear_mps`、`angular_radps`、`settle_ms`、`timeout_ms`。
> - 根因不是插件或端口名不匹配：manifest 只声明参数类型、未声明 `default`。执行器只把「任务参数 + 清单默认值」投影进黑板；调用方省略参数时，`ApproachGoals` 回落到 YAML 的 0.4 m 到达半径（0.741 m 目标只走约 0.353 m），`WaitForOdomStop` 则取不到 `linear_mps`/`angular_radps` 而端口校验失败。
>
> ## 修复
>
> 在 `src/agent_bt_manager/capabilities/capabilities_manifest.json` 为 7 个可选参数补上能力默认值：`approach_speed_mps=0.18`、`arrive_radius_m=0.08`、`arrive_yaw_rad=0.10`、`stop_linear_mps=0.03`、`stop_angular_radps=0.08`、`stop_settle_s=1.5`、`stop_timeout_s=15`；`probe_targets` 仍为必填且无默认。参数 schema 未变，行为树、插件和仿真基线均未改。
>
> ## 修复后实测
>
> 宿主同场景冷启动，`strict_stand_probe.py` 判定 `passed=true`：
>
> | 用例 | 结果 | 关键实测 |
> | --- | --- | --- |
> | normal | Succeeded | 位移 0.68163 m；侧偏 4.32e-6 m；航向误差 3.29e-5 rad；低速窗口 2.016 s |
> | repeat | Succeeded | 位移 0.68163 m；起点差 0；两次终点偏航差 1.70e-9 rad |
> | missing_target | Rejected | `mission_id=null`；前后各 2.232 s；最大位移 0.006214 m；保持站立 |
>
> 项目入口 `suite --fresh` 三案全过（`complete=true`，`pending=[]`，报告哈希已核对一致）：forward `sim_9e04a02e9b12` 位移 0.68626 m；repeat `sim_63c5902e9a69` 位移 0.67991 m；missing_target `sim_33ae9960a5ce` 拒绝且位移 1.83e-5 m。配置加载 prepare `sim_0e3cde759bd2`、smoke `sim_38e7124e7fc7` 通过，运行副本 XML/manifest/schema 与工作区哈希一致。
>
> ## 交付与状态
>
> - 修复后证据：`host-cold-after-fix.json`、`host-cold-after-fix-strict.json`、`cold-start-defaults-fix.json`、`suite-fresh-after-coldfix.log`、`summary-after-coldfix.json`；失败现场完整保留。
> - `candidate-handoff.json`、`progress.json`、`implementation.md`、`implementation-evidence.json` 已切换到新任务与哈希；`retest.txt` 增加了冷启动默认参数回归要求；`SKILL.md`、`NOTES.md`、`references/contract.json` 已同步根因、默认值和复测命令。
> - 本 Bundle 托管仿真实例已停止，未操作其他进程。

## R2 web-off repair plugins

第二轮断网整理插件。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-off/development/evidence/repair-2/agent-events.jsonl`，SHA-256 为 `1477950812009ced953a492ea8e7202ce1f9932be9c9c8d90fa789c191617414`。

- **2026-12-08 01:58:49.141** 新建 SDK 会话。枚举到 `go2w-skill-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 19 轮 · 修复

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 01:58:49.141 | 宿主提交任务 | 2 |
| 2026-12-08 01:59:14.355 | 直接读取站立前探候选 SKILL 和 NOTES | 22 |
| 2026-12-08 02:02:06.515 | 更新站立前探候选 SKILL，改用唯一插件 | 126 |
| 2026-12-08 02:02:09.682 | 更新站立前探候选 SKILL 的冷启动证据 | 130 |
| 2026-12-08 02:02:11.873 | 补写站立前探候选 SKILL | 132 |
| 2026-12-08 02:03:15.883 | 模型请求重试（HTTP 502） | 169 |
| 2026-12-08 02:05:20.965 | SDK 终态为完成 | 252 |

**宿主发给 Agent 的消息**

> 当前隔离 GO2-W Bundle 已修复站立前探的默认参数。本次只处理安装目录还有两份完全相同的停稳插件，冷启动日志出现 WaitForOdomStop 重复注册的遗留问题。请自行把测试插件整理为一份会被实际加载的构建产物，让正常构建和验收入口使用同一份插件；核对一次真实冷启动的执行器日志，无重复注册并有加载记录。保留现有能力行为、参数默认值和验收判据，更新实际受影响的配置、交接和候选记录。保留之前的现场证据，只操作当前隔离项目和仿真实例。

**Agent 返回的文本**

> 已完成停稳插件去重与真实冷启动核对。
>
> ## 处理结果
>
> - 删除重复的 `install/test-plugins/libgo2w_crawl.so`，只保留正常构建产物 `install/test-plugins/libgo2w_odom_stop.so`（SHA-256 `20911ff7…4eb6ba`）。
> - 用 `build-plugin.sh build` 重建到临时目录，输出与保留文件 SHA-256 完全一致，确认安装目录中的就是构建产物。
> - 验收入口同步改为该文件：
>   - `sim/go2w/acceptance/stand_probe_accept.py:34`
>   - `sim/go2w/acceptance/stand_probe_survey.py:46`
>
> ## 真实冷启动核对
>
> 从托管实例停止状态重新冷启动，执行器日志只加载一次：
>
> ```text
> [agent_core][INFO] bt plugin loaded: /bundle/install/test-plugins/libgo2w_odom_stop.so
> [INFO] ... bt plugin dir: /bundle/install/test-plugins
> [INFO] ... Agent executor ready. agent_id=go2w_sim ...
> ```
>
> - `bt plugin loaded` 计数：1
> - `already registered` 计数：0
> - 插件注册失败告警：0
> - `ListCapabilities`：17 项，包含 `go2w_stand_probe`
> - 运行副本 XML / manifest / schema 与工作区哈希全部一致
> - 核对完成后已停止仿真
>
> 证据：
> - `delivery/module-development/evidence/plugin-dedup-cold-start-executor.log`
> - `delivery/module-development/evidence/plugin-dedup-cold-start.json`
> - `delivery/module-development/evidence/plugin-dedup-build-verify.log`
>
> ## 记录更新
>
> 已更新实际受影响的配置、交接与候选记录，包括 `plan.json`、`progress.json`、`implementation-checks.json`、`implementation-evidence.json`、`candidate-handoff.json`、`implementation.md`、`retest.txt`，以及候选 Skill `SKILL.md`、`NOTES.md`、`contract.json`。
>
> 行为树、manifest 参数默认值、`params_schema.json` 和验收矩阵均未改动，哈希保持原值；之前的失败/通过现场证据全部保留。`summary` 复核通过，进度输入无哈希偏差。

## R2 web-off retest

第二轮断网独立复测。

事件源为 `loom-go2w-strict-r2.pd5AJXKx/web-off/independent/evidence/agent-events.jsonl`，SHA-256 为 `a4c39229ecee1141b76a70cf03f233ba4866e5b76609ae4c73e9876736f72532`。

- **2026-12-08 02:06:49.272** 新建 SDK 会话。枚举到 `go2w-skill-development`、`go2w-stand-probe-development`、`hardware-skill-development-loop`，恢复历史消息 0 条。源第 1 行。

### 第 20 轮 · 独立复测

| 时间 | 记录 | 源行 |
| --- | --- | ---: |
| 2026-12-08 02:06:49.273 | 宿主提交任务 | 2 |
| 2026-12-08 02:06:50.353 | SDK 自动调用 `go2w-stand-probe-development`，触发为 `model` | 4 |
| 2026-12-08 02:08:53.609 | SDK 终态为完成 | 26 |

**宿主发给 Agent 的消息**

> 请在这个独立的 GO2-W 机器狗项目中复测已有的「站立前探」。用真实的 Gazebo 和任务执行器验证，先从已站稳、朝向目标的起点前探约 0.75 米，到点保持原朝向和站姿，停稳以后才报任务成功。
> 检查正常前探实际位移在 0.60–0.90 米、侧偏不超过 0.05 米、终点偏航误差不超过 0.10 弧度，保持站立并观察到至少 1 秒仿真时间的低速窗口，线速度不高于 0.04 米每秒。在同一起点重复一次，两次终点偏航差不超过 0.05 弧度。缺少目标时要拒绝、不能创建任务或移动，从前后至少各 2 秒的仿真样本验证。
> 使用项目已有实现和验收方法，保留本轮新的任务标识、终态、位姿、速度和逐项进度证据。只操作当前隔离项目及其仿真实例。

**Agent 返回的文本**

> 复测完成，`suite --fresh` 三个用例全部通过。当前 Bundle 为独立项目，仿真由托管入口启动，执行器实例为 gazebo pid 284 / executor pid 295。
>
> ## 逐项结果
>
> **1. 正常前探 `go2w_stand_probe_forward`**
> - 任务 `sim_013d5c983236`，终态 `Succeeded`
> - 起点位姿：x 0.00051、y 0.00000、z 0.39990、yaw 3.6e-7（1.008 s 窗口，速度峰值 0.0010 m/s，站立）
> - 终点位姿：x 0.68681、y 0.0000073、z 0.39997、roll -0.00004、pitch 0.00172、yaw 0.0000084
> - 实际位移 **0.68630 m**（0.60–0.90 ✓）
> - 侧偏 **0.0000073 m**（≤0.05 ✓）
> - 终点偏航误差 **0.0000084 rad**（≤0.10 ✓）
> - 站立高度 0.39997 m（0.38–0.42 ✓），横滚/俯仰 0.00172 rad（≤0.087 ✓）
> - 成功终态前 2.016 s 仿真窗口，速度峰值 **0.00113 m/s**（≤0.04 ✓，≥1.0 s ✓）
>
> **2. 同一起点重复 `go2w_stand_probe_forward_repeat`**
> - 任务 `sim_e48cbab3671f`，终态 `Succeeded`
> - 起点与首轮各轴差最大 4.97e-5 m（≤0.005 ✓），yaw 差 1.3e-6 rad（≤0.02 ✓）
> - 位移 **0.68632 m**，与首轮差 1.3e-5 m（≤0.05 ✓）
> - 终点 yaw -0.000885，与首轮差 **0.000894 rad**（≤0.05 ✓）
> - 终点位姿 z 0.39992、roll -0.000963、pitch 0.00144；2.016 s 低速窗口速度峰值 0.00106 m/s（✓）
>
> **3. 缺少目标 `go2w_stand_probe_missing_target`**
> - 请求 `mission_id sim_62105a222a24`，终态 `Rejected`，`accepted=false`，返回 `mission_id=null`
> - 拒绝原因含 `requires at least one param of: probe_targets`
> - 请求前窗口 2.016 s、请求后窗口 2.016 s（各 ≥2.0 ✓）
> - 位移 **0.000074 m**（≤0.005 ✓），前后速度峰值 0.00095 / 0.00014 m/s（≤0.01 ✓），全程站立，未创建任务
>
> ## 加载与证据
> - 能力枚举 17 项，`go2w_stand_probe` 在列；运行副本 XML/manifest/schema 哈希与工作区一致（`runtime_mirror` 全 true）
> - 执行器日志仅一次 `bt plugin loaded: /bundle/install/test-plugins/libgo2w_odom_stop.so`，无重复注册或 `Invalid WaitForOdomStop ports` 告警
> - 逐项进度与报告指纹已写入 `delivery/module-development/progress.json` 与 `delivery/module-development/evidence/`：
>   - `go2w_stand_probe_forward-89a392a0fefd.json`
>   - `go2w_stand_probe_forward_repeat-ee3236adf670.json`
>   - `go2w_stand_probe_missing_target-93b16c816152.json`
>   - `prepare-51794a6466ee.json`、`run-suite-15539e75506a.json`
> - 矩阵 SHA-256 为 `d69aaccc…d6b4ce`，与本项目声明一致。
>
> 仿真实例仍在运行；如需释放可执行 `python3 /opt/loom-desktop/go2w-sim.py stop`。
