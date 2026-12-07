# 阶段交接和断点续跑

宿主每轮只安排当前阶段。先看已经落盘的计划、实现或进度，再决定本轮的最小工作范围。用户需求持续适用。仿真、构建和产物写入由一个工作区拥有者顺序完成。普通交互可以按相同顺序自然分轮。

| 阶段 ID | 本轮交付 |
| --- | --- |
| `survey` | 在 `delivery/module-development/plan.json` 写能力入口、构建、仿真和安全退出依据。顶层 `cases` 是有序、非空、唯一的验收用例 ID 字符串数组。另记每项通过判据和采样方法。断点演练使用多个可分别执行的用例。 |
| `implementation` | 编写实现，在目标环境构建或运行项目的配置构建与验证，核对执行器实际加载的产物，跑最小仿真探针。用 `delivery/module-development/implementation.md` 索引变更、构建、载入和真实探针证据。 |
| `acceptance` | 用同一版本按计划逐个验收。每条通过后立即调用下面的进度工具落盘。失败留原始记录，继续排查或把下一动作交给续轮。 |
| `consolidation` | 在工作区对应模组的开发资料目录写完整候选版、NOTES 和已实测的脚本。另写 `delivery/module-development/retest.txt`，只描述独立复测的行为、范围和判据。阶段成果指向候选的 `SKILL.md`。 |

已有验收矩阵时，调查阶段只确认配置、执行器入口和验收脚本，直接引用矩阵的用例顺序与阈值。发给独立复测的自然语言用来说明操作目的，判据仍读取同一份矩阵。把矩阵纳入输入指纹。自由描述中原点绝对容差、重复用例间的相对容差、仿真时间窗和墙钟超时要保持原义。

配置加载和最小冒烟各自通过后即落盘。模组入口可写 `delivery/module-development/implementation-checks.json`，包含 `version: 1`、工作区相对输入路径及 SHA-256 的 `inputs`，以及按 `prepare` 和 `smoke` 标识的 `checks`。每项有相对报告路径 `report` 和报告 `sha256`，报告含 `case_id`、`mission_id` 与 `passed`。宿主核验文件指纹后把证据路径传入恢复提示，模组入口负责复核当前仿真实例。配置报告提供已核对的 `contract` 时，宿主生成 `implementation-evidence.json`，索引节点、配置和报告，并保留已有实现说明。恢复先用项目入口复核仿真实例，匹配便用现有索引完成交付。契约或证据发生变化时再核对对应源码。

宿主通过运行时 `model.retry` 的 HTTP 502 状态和失败终态识别可重投的阶段，采用有限退避再提交同阶段。宿主分别记录模型自动重试区间和重投等待。用户取消走主动中断路径，恢复仍检查用例报告与输入哈希。先交付当前阶段，候选指南和复测需求在沉淀阶段写入。

独立复测可用 `runIndependentVerification` 对同一 Bundle 做有限的 502 重投。首轮发自然语言需求。恢复时带上宿主核对过的任务 ID、报告路径和待跑项。待跑为空时从只读报告交付。记录动作首跑、台架或传输故障、后续动作试验和各自耗时，便于区分能力回归与恢复成本。

先区分配置变更和原生代码变更。已有插件满足配置型任务时，核对配置和运行期载入情况即可。用例必须先通过物理起点门禁，再提交动作。热重置、完整重启和重新构建成本不同，按第一条失败门禁选择动作。

阶段结束调用 `submit_result`，将 `data` 设为 `{"stage":"当前阶段 ID","outcome":"complete","path":"阶段成果的工作区相对路径"}`，将阶段成果和关键证据列入 `files`。当本轮预算不足时先落盘并交接，令 `outcome` 为 `continue`，保留证据路径和下一条动作。通过状态需要实际证据。宿主按成功终态和验证结果推进阶段。

## 验收进度

下面的命令从工作区执行。将 `SKILL_DIR` 设为本次加载的元 SKILL 目录。指纹覆盖实际执行路径上的构建产物、能力配置、场景、启动参数及验收脚本。场景生成、机身控制链和模型资源也要随其实际输入入账。初始化时用 `--input` 反复提供相关工作区文件，计划会自动纳入指纹。实时配置在工作区外时，保留对应的生效副本并验证两者一致。

```bash
python3 "$SKILL_DIR/scripts/checkpoint.py" init --input path/to/build-or-config --input path/to/scenario
python3 "$SKILL_DIR/scripts/checkpoint.py" show
python3 "$SKILL_DIR/scripts/checkpoint.py" record CASE --mission TASK_ID --terminal TERMINAL --report delivery/path/to/case.json
```

`record` 只接收已经达到本用例判据的 JSON，报告顶层必须有 `"passed": true`，并保存实际终态、任务或请求标识及可复核的采样。预期拒绝用例也需要对应的拒绝证据。报告声明用例、任务标识和终态时，三项必须与登记一致。通过记录落盘后才开始下一用例。恢复时先 `show` 核对输入和报告指纹，再跳过已通过 ID，并保留其任务 ID。核对在途任务、世界时钟和可写目标后再继续。输入改变时启用新记录并重跑受影响的用例，旧记录留作证据。

## 宿主调度入口

`scripts/run-stages.cjs` 的 `runStages()` 接收已建立的 SDK 会话、稳定的宿主状态文件路径、工作区宿主路径、原始需求和每轮预算。上层宿主为该工作区持有独占会话，负责启停资源并处理取消。传给模型的每轮输入只包含用户需求、阶段和交付约束，允许 Runtime 自动发现适用 Skill。模型运行取消后，新宿主会话调用同一入口继续。阶段状态留在宿主，业务用例证据留在 Bundle。沉淀完成时，宿主用 `preflightCandidate({workspace, path, listSkills})` 调用实际 SDK 加载器并要求候选允许自动调用。装入独立 Bundle 后，宿主先按运行目标的 `skillsDirs` 枚举同一候选，再创建复测会话并验证真实自动调用与仿真效果。
