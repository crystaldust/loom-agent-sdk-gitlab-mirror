---
name: hardware-skill-development-loop
description: 模组技能开发、调参、首次新模组开荒与复测的轻量元流程入口。开工第一项工具调用先加载本 SKILL；存在目标平台 SKILL 时立即加载并走极速闭环，缺少平台 SKILL 时沿 .qywx 执行开荒探路、三维包络防穿模轨迹审计与首版平台 SKILL 自动建档。
---

# 模组技能开发轻量元流程

## 1. 定向开工、双模式分流与现场续跑（禁止漫游普查）
- 新会话第一项工具调用加载本元 SKILL：若会话已配置目标平台 SKILL（如 `uav-skill-development`、`unity-skill-development` 或 `go2w-skill-development`），第二项立即加载平台 SKILL 并直接 `Read` 核心源码（改代码前 Shell 探测不超过 2 次）；**若会话未配置目标平台 SKILL（新模组首次开荒），立即读取 [理解项目规范](references/understand-qywx-project.md) 沿 `.qywx` 定向摸清控制模式与真实运动真值源（区分静态出生锚点与运动传感器流；改代码前定向探测不超过 5 次，直接复用既有执行器/SDK 接口，严禁反编译仿真引擎二进制），执行开荒与收尾自动生成平台 SKILL 规程**。
- **半成品现场轻量续跑**：若用户指令为继续/修复，或工作区已存在上轮遗留改动与 `delivery/module-development/milestones.json`，先用 1 条命令核对既有里程碑文件指纹、构建产物与运行进程，**直接从首个未完成或输入已变更的环节接着推进，严禁盲目推倒重来，也严禁在源码变更后跳过重验**。

## 2. 最小规格与姿态状态闭环
- 改代码前先明确用户原话的动作链：「起始条件 → 阶段切换条件 → 主体连续运动 → 结束停稳与恢复状态」及未指定参数的可调默认值。
- **区分“禁止无关加戏”与“姿态恢复闭环”**：不添加与需求无关的花哨动作，也严禁因自加苛刻阈值推翻已跑通的实现；但**若技能为适应局部受限工况而临时偏离了设备的常规待命姿态，在机体完全脱离受限区并闭环停稳后，应默认恢复至常规标准待命姿态**（可通过默认开启的布尔参数控制），避免把设备遗留在非常规受力或过渡姿态。

## 3. 三层递进验证闭环：离线契约+AST快检 → 3D-OBB/动力学计算审计 → 离屏视觉宫格自愈
1. **第一层：离线契约与控制反模式快检（`< 0.5 s`，不启仿真器）**：编译或语法检查后，立即运行离线契约快检及 `python3 "<元SKILL目录>/scripts/code-lint.py" <控制代码目录>`，确保能力枚举与默认参数单步受理正常、非法参数被同步拒绝、原有基线任务仍被受理，并提前拦截高频循环（`sleep(<=0.1)`）内阻塞调用、高频流订阅缺 `try ... finally:` 归零、容器私有 `/tmp` 模型路径及硬编码仿真 IP。
2. **第二层：标准入口冷启动、全外廓 3D-OBB 连续扫掠与动力学/时序审计**：**所有改动必须写入项目标准启动脚本并在干净环境中重启生效**，依次实跑 **1 次新能力正例（及非法输入拒绝）** 和 **1 次原有基线任务回归**。外部空间几何约束任务（限高、绕障、受限通道、孔洞、跨障）：① 默认无约束物时动态生成匹配尺寸测试障碍物并按实测坐标自适应解算轨迹（预算或实测净空 `< 0.05 m` 须重规划或报错，严禁硬闯或带穿模报成功）；② 按整机三维全外廓 `[front, rear, half_width, top_offset]` 留足首尾进出缓冲与 `≥ 5 cm` 净空；③ **调用 `<元SKILL目录>/scripts/motion-audit.py`**（斜向墙体/门框/立柱优先传 `--obstacle-obb cx,cy,cz,sx,sy,sz,yaw_ccw_deg` 做精确 3D 分离轴连续扫掠净空审计以避免轴对齐 AABB 膨胀，轴对齐场景可传 `--obstacle-corridor` / `--obstacle-aabb`；配合 `--kinodynamic-preset uav|car|boat|dog` 拦截超物理瞬移跳变，多阶段复合动作可加 `--phase-rule`），确认 `envelope_collision_count == 0` 且零运动质量告警。
3. **第三层：无头 GPU 离屏视觉 2×2 关键帧宫格审计与几何偏移自愈**：当仿真台架具备机载相机或离屏观察视口渲染（`camera_available: true`）且任务涉及三维空间穿越、避障对准或外观载荷投放时，运行 `python3 "<元SKILL目录>/scripts/visual-audit.py" --entity <载具实体名> --cmd "<单步任务命令>" --out-png <交付目录>/visual-contact-sheet.png` 并**必须用 `Read` 工具直接查看生成的 `visual-contact-sheet.png` 2×2 宫格图**。**若发现“遥测与轨迹计算全绿，但第三人称/FPV 画面中三维机身撞墙、偏离洞口中心、翻滚或载荷异常”，严禁盲目交付**：立即用 `visual-audit.py --probe-pose x,y,z,yaw`（可在 `yaw=0°` 与 `90°` 双朝向快速静态打点并 `Read` 宫格图）反演渲染机身相对控制根锚点的刚体局部偏移 `(dx_fwd, dy_left, dz_up)`，从当前位姿平滑余弦过渡予以补偿（禁单步大跨度瞬移拉扯刚体），重跑并 `Read` 确认三维机身真正居中无穿模通过；若属无平台 SKILL 首次开荒，须将该实测几何标定值一并写入生成的平台 `SKILL.md`。

## 4. 直接交付与开荒自动建档
- **已有平台 SKILL 的常规开发**：正例、非法输入拒绝、轨迹/包络审计与基线回归均通过后，立即输出简明交付摘要；**不写 `REQUIREMENTS.md`、不写 `NOTES.md`、不生成候选 `SKILL.md`**。
- **缺少平台 SKILL 的首次开荒**：业务能力与运动审计通过后，**必须按 [理解项目规范](references/understand-qywx-project.md) 在可写 `.qywx/development/<平台>/<平台>-skill-development/` 自动生成面向硬件模组本身的脱敏首版平台 SKILL（35～55 行 `SKILL.md` 显式解耦「平台通用契约」与「当前仿真验收台架」+ 空白工程开箱可移植脚本）**，并在交付摘要中一并汇报。
- 低频按需分支：宿主显式分阶段调度（`survey/implementation/acceptance/consolidation`）时读 [阶段交接与续跑](references/staged-development.md)；当用户或宿主显式要求复盘总结、更新既有层或事后单独提炼候选 SKILL 时，调用 `hardware-skill-retrospective`。
