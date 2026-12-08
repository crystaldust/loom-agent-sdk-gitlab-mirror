# GO2-W 匍匐前进模组技能与逐层回灌验收

2026 年 12 月 8 日，台北时间。开发与复测使用 `colima-tb3-loom`、Loom Agent SDK 0.4.13 和 DeepSeek Flash。每轮使用独立 Bundle、全新容器和零恢复消息的会话，只接收一条自然语言需求。Gazebo 任务和能力实现由容器 Agent 执行。

## 元 SKILL 为什么上一轮调用得晚

SDK 在本轮首条模型请求中提供技能索引，正文由模型通过 `Skill` 工具选中后加载。上一版平台 SKILL 的触发描述直接匹配匍匐开发，其开工指引只要求读取元 SKILL 的项目规范。旧事件记录显示模型在开工先调用平台 SKILL，之后读取项目规范，在验收之后才调用元 SKILL。因此把实际调用提前，需要先改技能索引的触发信号，再把两个入口的顺序写清楚。

| 会话 | 元 SKILL 自动调用 | 平台 SKILL 自动调用 | 首次调查 |
| --- | ---: | ---: | ---: |
| 上轮归档 6c19c07 | 发需求后约 27 分 54 秒 | 约 1.7 秒 | 先于元 SKILL |
| 完整开发 ec83623 | 1.796 秒 | 3.546 秒 | 4.992 秒 |
| 必需入口 c34bdaf | 6.207 秒 | 7.958 秒 | 9.393 秒 |

`c34bdaf` 将元 SKILL 设为模组技能开发、调参、排障和复测的开工必需入口。模型应首调元 SKILL，平台先被匹配时立即补调。开工检查在全新空白 Bundle 做只读调查，SDK 记录前两个工具调用依次为两层 SKILL。该检查的 SDK 总用时为 4 分 36.045 秒。

缺失对照只配置平台 SKILL。Agent 检查目录和配置，调用元 SKILL 得到未知技能，随后报告缺失并将进度保持为 `not started`。能力和仿真源码哈希保持一致，未产生任何 Gazebo 任务。

## 空白 Bundle 开发与逐层回灌

开发 `ec83623` 从发需求到原矩阵四项通过为 **65 分 40.654 秒**，到交付为 **71 分 43.175 秒**。与上轮的换算可直接比较调用顺序和验收判据。开发 Agent 独立设计了不同的仿真实现，耗时差包含实现和物理调校差异。

| 阶段 | 台北时间 | 自发需求 |
| --- | --- | ---: |
| 收到任务 | 13:53:17.201 | 0 分 0.000 秒 |
| 编译使用的 C++ 插件开始写入 | 14:11:03.296 | 17 分 46.095 秒 |
| 首次全部通过的单项探针 | 14:57:01.855 | 63 分 44.654 秒 |
| 同矩阵 4/4 通过 | 14:58:57.855 | 65 分 40.654 秒 |
| SDK 完成交付 | 15:05:00.365 | 71 分 43.164 秒 |

首次探针完成动作，独立验收发现起身后航向偏差超阈。第二次在洞外低姿停稳阶段超时，另一次因降姿未稳定而在净空门提前拒绝。Agent 测得轮速为零时机身仍会平移和转向，在这组模型与控制参数下把步长从 4 ms 调到 2 ms，并把净空检查移到姿态稳定之后。时间主要用在这些对照与返工，事件流中未发现 502 或网络传输重试。

| 层级 | Agent 决定 | 结果 |
| --- | --- | --- |
| 能力 | 生成候选 | 保存匍匐动作契约、运行入口和同矩阵复测方法 |
| 平台 | 生成候选 | 保存低姿稳定性探针、净空检查时机及步长对照的适用条件 |
| 元 | 沿用 | NOTES 引用三层职责和既有回灌规则，并把新发现归入能力和平台 |

用旧轮数据做负向对照时，宿主检查认出四项物理验收通过，同时拦下旧轮的元 SKILL 晚调用、缺少逐层决定和候选。

## 同矩阵验收和候选独立复测

两个候选均通过真实 SDK 预检，原样装入新 Bundle，使用 Agent 自己写的自然语言复测要求。复测固定 ec83623 的元 SKILL，模型先调用能力候选，接着调用平台候选和元 SKILL，随后才调查。从发需求到矩阵完成用时 **3 分 49.997 秒**，完整交付用时 **5 分 4.809 秒**。复测 NOTES 也逐层给出沿用决定与理由。

| 用例 | 开发任务及结果 | 独立复测任务及结果 |
| --- | --- | --- |
| normal_1 | `sim_skill_759da2762461`，成功，净空 6.64 cm，起身前低速 1.258 仿真秒 | `sim_skill_013b8ca61c4d`，成功，净空 6.65 cm，起身前低速 1.258 仿真秒 |
| normal_2 | `sim_skill_12ff92dca398`，成功，净空 6.65 cm，起身前低速 1.258 仿真秒 | `sim_skill_b4e3033b1f63`，成功，净空 6.65 cm，起身前低速 1.258 仿真秒 |
| entry_too_near | `sim_skill_0e2f92192203`，按预期失败并停轮，最大前移 0.32 mm | `sim_skill_af2a431231c1`，按预期失败并停轮，最大前移 0.38 mm |
| roof_clearance_insufficient | `sim_skill_6a15a9881cc7`，按预期失败并停轮，最大前移 3.56 mm | `sim_skill_477434cb30b8`，按预期失败并停轮，最大前移 3.12 mm |

矩阵 SHA-256 为 `8f106c1b6711b60b60d2293fdb35679a7a98b105358384580bfe17a0444ad8df`。本轮顶板仍为 x=2.60–3.90 m、底面 z=0.37 m，新实现将碰撞宽度设为 1.80 m，旧实现宽 1.50 m。开发与独立复测之间核对了最终矩阵、实际世界、能力配置和插件指纹。

## 原始证据索引

原始产物位于测试宿主机的 `~/Library/Caches/loom-go2w-crawl-feedback.kYMv6JHA`。以下路径以该目录为基准。

| 证据 | 相对路径 |
| --- | --- |
| 开发录入的 NOTES | `crawl-test/development/projects/c6e3dc60731052801e542f957d07fe9db07a69c1b3a434f53d95d6d49d68fa55/workspace/delivery/module-development/NOTES.md` |
| 开发闭环和宿主审计结果 | `crawl-test/development/evidence/feedback-gate.json` |
| 开发 SDK 计时和技能调用 | `crawl-test/development/evidence/timing.json` |
| 元 SKILL 首调实测 | `entry-check/development/evidence/entry-gate.json` |
| 候选 SKILL 加载预检 | `candidate-retest/development/sdk-candidate-preflight.json` |
| 独立复测和宿主审计 | `candidate-retest/development/evidence/feedback-gate.json` |
| 复测 NOTES | `candidate-retest/development/projects/e8a67d13e89317654a0321a52c0aee0f371763a69d36cf2094d103c2a337b5b0/workspace/delivery/acceptance-crawl-20261208-1512/NOTES.md` |
| 复测 SDK 计时和技能调用 | `candidate-retest/development/evidence/timing.json` |
| go2w-crawl-development 候选 | `candidate-retest/development/test-bundle/agent_platform/.qywx/development/go2w/go2w-crawl-development/SKILL.md` |
| go2w-skill-development 候选 | `candidate-retest/development/test-bundle/agent_platform/.qywx/development/go2w/go2w-skill-development/SKILL.md` |
| 元 SKILL 缺失对照 | `entry-missing-meta/development/evidence/entry-missing-gate.json` |

首轮匍匐开发与前探、后撤的单会话对照另有归档。 [匍匐前进首轮验收](2026-12-08-go2w-crawl-acceptance.md) · [前探与后撤单会话对照](2026-12-08-go2w-single-session-comparison.md)
