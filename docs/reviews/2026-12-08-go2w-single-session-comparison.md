# GO2-W 单会话模组技能开发对照

2026-12-08，台北时间。SKILL 指供模型使用的开发指南。模组技能指项目中的机器狗能力。

## 运行和耗时

| 运行 | 输入的模型 SKILL | 开发任务 | 提交至 SDK 终态 | 导入与会话启动 |
| --- | --- | --- | ---: | ---: |
| 第一轮首跑 | 元 SKILL | 站立前探 | 16 分 25.519 秒，502 失败 | 10.183 秒 |
| 第一轮从头重跑 | 元 SKILL | 站立前探，另生成新平台 SKILL | **38 分 43.172 秒** | 19.683 秒 |
| 第二轮 | 元 SKILL、新平台 SKILL | 全新站立后撤 | **8 分 54.528 秒** | 6.076 秒 |

第一轮的两次 Agent 运行累计 55 分 8.691 秒。以成功完成的两个会话比较，两轮交付时间相差 **29 分 48.644 秒**，第二轮少 **77.0%**。第一轮还包含生成平台 SKILL，第二轮开发的动作是后撤。两次耗时差包含这些任务差异。

每次都由宿主直接用 SDK 0.4.13 提交一条自然语言需求，使用一个全新 Runtime 会话。会话持久化关闭，恢复历史消息数为 0，宿主未点名触发 SKILL，未分阶段重投，也未手工修改模组技能代码。开始计时为发出请求，结束计时为收到 SDK 终态，包含模型、工具、仿真、自测及文档交付。Electron Demo 的 30 分钟预算未用于本测试。两轮共同使用 macOS 宿主上的 `colima-tb3-loom`、相同 Linux amd64 镜像、DeepSeek Flash 和 Gazebo Harmonic，容器网络为 `none`。宿主提供相同的 GitHub 公开问题搜索工具。

首跑结束于模型请求路径的 HTTP 502，额度内自动重试未恢复。重跑使用相同输入的新 Bundle，未迁移首跑的能力代码、进度或会话。重跑和第二轮都对宿主发出请求后、收到响应前的网络连接失败允许退避重试。两轮均未触发这一额外退避。成功的第一轮有一条 SDK 503 重试；第二轮没有模型重试。第一轮调用 2 次联网搜索，第二轮 0 次。

## 平台 SKILL 交接与实际复用

- 第一轮在 09:24:56 自动调用元 SKILL。09:57:43 完成最后一次三用例自测，10:00:20 首次写入新平台 SKILL 正文，10:03:36 交付。
- 第二轮在 10:05:21 自动调用元 SKILL，10:05:23 自动调用新平台 SKILL。随后读取平台接口、构建和部署、仿真验收、排障与 NOTES。10:07:38 首次写入后撤行为树，10:11:14 完成正式自测，10:14:14 交付。
- 第二轮从空白 Bundle 创建，平台 SKILL 的 13 个文件逐个校验 SHA-256，和第一轮生成的版本一致。它带有一个前探验收示例。导入时没有前探能力的行为树、能力注册、任务数据、会话或独立的第三层前探 SKILL。SDK 发现列表只有元 SKILL 和新平台 SKILL。
- 第二轮实际运行了平台 SKILL 的 `go2w_env.sh`、`preflight.py` 和 `record_odom.py`。六秒仿真数据复现最大位置偏差 0.414857 米，轮速指令为零。根据平台排障记录调整仿真腿关节后，以同一脚本复测，偏差降至 0.000131 米。
- 两轮都复用了镜像中已有的行为树节点，交付使用 XML、manifest 和参数 schema。后撤增加了方向约束，并由执行器实际运行。两轮分别将配置、原始采样和自身的通过指标落盘。第二轮另写出独立的能力级 SKILL，工作副本中的平台接口、排障资料和 NOTES 也收到回灌。

原工作树 Git 标签 `go2w-skill-baseline-2026-12-08` 的元 SKILL 与原 GO2-W 平台 SKILL 经 Git 核对无差异。Downloads 空白基线前后核对 3,459 个文件，内容差异为 0。第二轮回灌存放于该轮工作副本。（见证据索引中的「基线校验」） · （见证据索引中的「工作树状态」） · （见证据索引中的「交付版本校验」）

## Gazebo 验收

两轮均验证正常动作、同起点重复、缺目标拒绝。动作判据包括正确方向、0.60 至 0.90 米位移、侧偏不超过 0.05 米、终点偏航不超过 0.10 弧度、同起点重复的末端偏航差不超过 0.05 弧度，以及终态前逐帧连续 1 秒低速。缺参用例在站稳后确定前后各至少 2 秒的观察窗，核对位姿、轮速指令与执行器状态。宿主采样保存里程计速度及相邻位姿差分速度，并取较大值判定低速，以覆盖里程计速度未正确填充的情况。

Agent 自测第一轮为 27/27 判据，第二轮为 29/29 判据，两轮各通过三个用例。宿主另外重启两轮的原容器，从当轮留下的编译和配置状态做独立冷启动采样。宿主验收时间独立于 Agent 计时。

第一轮首次宿主采样的两次前探均通过。缺参请求正确拒绝，采样窗口的其余条件通过，但记录仍包含四帧冷启动期间的 `mode=2`。两个方向的宿主验收器共同修正了缺参用例开始条件，要求发请求前已有完整的低速站立观察窗。阈值和能力实现均未因补采而调整。（见证据索引中的「首份宿主判定」）

| 宿主实测 | 正常 | 同起点重复 | 缺目标 | 独立验收用时 |
| --- | --- | --- | --- | ---: |
| 前探，补测 | 通过，0.7140 m，成功前低速 2.880 s | 通过，0.7165 m，成功前低速 2.880 s | 通过，最大位置偏离 8.70 mm | 77 秒 |
| 后撤，同一冷启动规则 | 超时，0.1362 m，侧偏 0.1025 m | 超时，0.1341 m，侧偏 0.1010 m | 通过，最大位置偏离 7.94 mm | 189 秒 |
| 后撤，起步前额外等待至 6 s 低速站立 | 超时，0.1349 m | 超时，0.1329 m | 通过 | 204 秒 |
| 后撤，冷启动后恢复站姿并保姿态复位 | 通过，0.7211 m，成功前低速 2.880 s | 通过，0.7195 m，成功前低速 2.916 s | 通过，最大位置偏离 8.70 mm | 103 秒 |

两次后撤冷启动中，两次有效用例均收到真实任务。第二组日志记录实际下发了 −0.10 m/s 的轮速指令，机身起步仍几乎不动，随后发生偏航。单纯延长起步等待未恢复后撤。

最后一轮诊断保持原宿主测试的 `approach_speed_mps=0.15` 和所有验收阈值。对两个正常后撤用例，在冷启动后运行新平台 SKILL 自带的 `reset_pose.py`，等待重新站稳，再由宿主发送任务。两次复位前 Gazebo 世界位姿显示机身高度约 0.296 m，即使 sport mode 已经是 1。脚本执行站姿恢复，再以约 0.388 m 的机身高度做平面复位。两次目标完全一致，均完成后撤、保持航向并停稳。此次补测验证的是**恢复站姿后的后撤**。前述冷启动直接起步的两组失败仍保留。宿主诊断未修改 Agent 写的能力代码、配置或模型 SKILL。

三个本轮测试容器均已停止。生成的第二层 SKILL 原件、两轮工作副本、测试输入和原始证据保留在本报告目录内。

## 原始证据索引

原始产物位于测试宿主机的 `~/Library/Caches/loom-go2w-one-shot.6LOWifqs`。以下路径以该目录为基准。

| 证据 | 相对路径 |
| --- | --- |
| 首跑终态 | `round-1/development/evidence/result.json` |
| 第一轮计时 | `round-1-retry1/development/evidence/timing.json` |
| 第二轮计时 | `round-2/development/evidence/timing.json` |
| 第一轮请求 | `round-1-retry1/development/request.txt` |
| 第二轮请求 | `round-2/development/request.txt` |
| 新平台 SKILL 原件 | `round-1-retry1/development/projects/ca575f39a1833a44859478465cfc8c32ae143c5370352de149ec24ba500908cb/workspace/.qywx/development/go2w/go2w-platform-development-generated/SKILL.md` |
| 候选交接哈希 | `round-2/development/evidence/platform-transfer.json` |
| 第二轮 SDK 枚举 | `round-2/development/evidence/skill-discovery.json` |
| 第一轮 SDK 事件 | `round-1-retry1/development/evidence/agent-events.jsonl` |
| 第二轮 SDK 事件 | `round-2/development/evidence/agent-events.jsonl` |
| 后撤能力级 SKILL | `round-2/development/projects/624085b8c8c19d509af53f5d617aa7345ded2deeac321bc8cbb0ed56184acd8e/workspace/.qywx/development/go2w/go2w-stand-backtrack-development/SKILL.md` |
| 基线校验 | `baseline-after.json` |
| 工作树状态 | `worktree-after.txt` |
| 交付版本校验 | `verification-summary.json` |
| 首份宿主判定 | `round-1-retry1/development/evidence/host-acceptance.aFsUEafs/strict.json` |
| 前探 Agent 报告 | `round-1-retry1/development/projects/ca575f39a1833a44859478465cfc8c32ae143c5370352de149ec24ba500908cb/workspace/delivery/go2w_stand_probe/REPORT.md` |
| 后撤 Agent 报告 | `round-2/development/projects/624085b8c8c19d509af53f5d617aa7345ded2deeac321bc8cbb0ed56184acd8e/workspace/delivery/go2w_stand_backtrack/REPORT.md` |
| 前探宿主判定 | `round-1-retry1/development/evidence/host-acceptance.260ct4dW/strict.json` |
| 后撤冷启动判定 | `round-2/development/evidence/host-acceptance.qoR1XN34/strict.json` |
| 后撤延长等待判定 | `round-2/development/evidence/host-acceptance.jPgUYHLx/strict.json` |
| 保姿态复位后的宿主判定 | `round-2/development/evidence/host-acceptance.ArVXneG2/strict.json` |
| 机身高度与复位日志 | `round-2/development/evidence/host-acceptance.ArVXneG2/collector.stderr` |

后续匍匐前进测试覆盖了开工调用、逐层回灌和候选复测。 [匍匐前进逐层回灌验收](2026-12-08-go2w-crawl-skill-feedback.md)
