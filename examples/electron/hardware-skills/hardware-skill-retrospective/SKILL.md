---
name: hardware-skill-retrospective
description: 模组技能开发完成后的按需复盘与三层知识回灌入口。仅在用户或宿主明确要求“复盘沉淀”“写 NOTES 回灌”或“生成候选 SKILL”时调用；常规模组技能开发会话不加载本 SKILL。
---

# 模组技能按需复盘与三层知识沉淀

本 SKILL 与日常模组开发执行态解耦，仅在模组能力完成实测后、用户或宿主显式要求提炼经验或生成候选 SKILL 时使用。完整三层归属表、候选目录规范与独立新会话复测要求见 [生成与迭代约定](references/skill-iteration.md)。

## 复盘与沉淀四步

1. **核实原始证据**：读取本轮实际运行产出的任务请求、执行器终态回执、Gazebo 原始位姿真值与构建回执，区分已实测事实与未验证推测。
2. **记录事实账本（NOTES）**：在 `delivery/module-development/NOTES.md`（或工作副本既有 `NOTES.md`）记录需求原话、输入基点、首次失败根因、修复措施、实测指标与分段耗时。
3. **逐层归属判定**：按「能力 SKILL（单项动作参数与矩阵）→ 平台 SKILL（同平台跨能力共用的生效入口、离线快检与物理防抖护栏）→ 元 SKILL（跨平台通用最小闭环）」逐行填写 `生成候选 / 沿用 / 待验证` 及证据引用。**保持正式 SKILL 极简高信噪比：模型常规开发未犯过的通用常识一律不写入 SKILL，确定性校验优先下沉为 `<1s` 离线脚本**。
4. **候选落盘与 SDK 预检**：
   - 新能力候选写入 `.qywx/development/<模块>/<能力名>-development/SKILL.md`（下划线转连字符，`name` 与目录一致）；
   - 更新既有层时复制到 `delivery/module-development/candidates/<原技能名>/` 修改，不直接覆盖只读挂载基线，并在 `delivery/module-development/retest.txt` 写出不点名 SKILL 的自然语言复测输入；
   - 交付前用 SDK `listSkills` 验证候选 `warnings` 为空，标记是否已完成独立零历史新会话复测。
