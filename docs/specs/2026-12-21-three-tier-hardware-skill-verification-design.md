# 硬件模组技能三层计算与视觉自愈验证设计（探索基线）

- 日期：2026-12-21
- 关联范围：`examples/electron/hardware-skills/`（元流程 SKILL、多载具/无人机/四足平台 SKILL 与验证工具链）
- 前置实证：全硬件 10 项新技能 × 6 轮（`3× meta` vs `3× layer2`）= 60 轮对照实验及桌面 GPU 实机回放复盘

## 1. 背景与实证盲区

在前期 60 轮跨平台（SimuLauncher Unity 多载具、PX4/Aerostack2/Gazebo 六自由度无人机、GO2-W Gazebo）实验中，双层 SKILL 将平均开发耗时降低 `28.0%`（`1.39×` 提速）、工具调用减少 `35.4%`，但桌面可视化回放与冷启动审计暴露出两类仅靠现有“Schema 快检 + 单轨迹轴对齐 AABB 审计”无法拦截的缺陷：

1. **纯计算验证层的几何、动力学与泛化缺口**：
   - **斜向障碍物 AABB 膨胀与帧间穿隧**：`motion-audit.py` 仅支持世界系轴对齐 `--obstacle-aabb`，在斜置窗墙（偏转 `15°~20°`）与 90° 弯道避障中，轴对齐包围盒膨胀封死通透区域，迫使业务代码手工切片或误判拒飞；离散采样对薄墙高速穿越存在帧间漏检风险。
   - **自报轨迹与超物理包线运动**：业务执行器自行落盘轨迹存在“记录设定点而非真值”隐患；`control_mode="pose"` 位姿流缺少线加速度、加加速度（Jerk）与角速度物理可行性上限门禁。
   - **单点默认参数过拟合与时序因果缺失**：如 `car-s2` 单样本在固定弯心下算出负净空（`-1.91 m`）仍继续行驶并返回成功；复合动作（如“先停稳再投救生圈”、“先对正法线再进窗框平面”）缺少跨通道时序不变量校验；高频控制循环内的阻塞调用与角度未归一化缺少离线秒级静态拦截。

2. **跨模态“控制锚点 ≠ 真实渲染/物理网格”盲区（纯遥测不可见）**：
   - **默认预制体无动力重力脱节（此前曾被误判为静态子锚点偏置）**：空白工程模板默认 `uav` `model-id=4`（`drone_UU`，`Dynamics="Unity"`）在进入 `运行模式`（`Run Mode`）后，其三维渲染机身 `UavObj` 挂载了无升力 `useGravity=true` 子刚体，会自由落体至地面 `WORLD Z≈0.05 m` 并贴地滑行撞向实体墙下部，而 ECom HTTP/UDP 位姿流与挂载于 `EntityRoot` 的 `<SensorRoot>` 机载相机仍回传 `z=4.0 m` 的完美悬停曲线（切至 `model-id=0` `drone_RJ` `Dynamics="JSBSim"` 后，三维渲染机身与原生 `可见光相机` 在 `运行模式` 下同 NWU `cartesian` 实现 1:1 零偏移空中对齐）；此外业务代码在动态生成斜置 `.glb` 障碍时若外法线/偏航符号写反且自测几何与控制器共用同一套符号公式，纯轨迹审计也会放行实际擦框故障。
   - **状态位假阳性**：SimuLauncher `ShipROS2Interface.DropLifebuoy` 在状态话题回传 `true` 后，因漏挂 `WaterObject` 浮力组件且无侧向抛速，3D 救生圈在 `0.27 s` 内垂直穿透海面沉底。

## 2. 三层验证金字塔架构

在不扩大 `@loom/agent-sdk` 核心 Runtime 边界的前提下，于受控硬件技能工具链与仿真台架建立三层递进验证与 Agent 自愈闭环：

### 第一层：底层离线静态契约与控制反模式快检（`< 0.5 s`，零仿真开销）
- 在既有清单默认值、枚举、非法参数同步拒绝校验基础上，新增 Python 控制代码 **AST 反模式扫描（`code-lint.py`）**：
  - 检测高频控制循环（含 `sleep(<=0.1)` 的 `while/for`）内部同步调用高延迟阻塞接口（全量 HTTP 实体枚举、同步雷达拉取、场景重建）；
  - 检测连续控制任务缺少 `try ... finally:` 安全收尾（速度/油门归零、高频状态订阅归零）；
  - 检测容器私有 `/tmp` 模型路径写入与硬编码仿真节点 IP。

### 第二层：中层多源计算审计（3D OBB 连续扫掠 + 动力学包线 + 时序不变量）
- 升级 `hardware-skill-development-loop/scripts/motion-audit.py`（保持既有 CLI 100% 向后兼容）：
  - **3D 有向包围盒（`--obstacle-obb cx,cy,cz,sx,sy,sz,yaw_deg[,pitch_deg,roll_deg]`）与帧间插值连续扫掠分离轴（SAT）净空计算**：直接支持任意斜向墙体、窗框、弯道立柱的精确三维最小净空与穿模深度审计；
  - **载具动力学可行性包线（`--kinodynamic-preset uav|car|boat|dog` 或显式上限）**：审计峰值线速度、线加速度、加加速度（Jerk）与偏航角速度，拦截超物理瞬移；
  - **分阶段时序不变量（`--phase-rule`）**：对轨迹内阶段顺序、保持时长、阶段内最大位置漂移/航向误差/速度阈值做声明式校验；
  - **多工况对称与不可行边界压测**：验证左右镜像偏置与物理不可通行阻断。

### 第三层：顶层 GPU 离屏视觉关键帧与几何定量自愈闭环
- **无窗口 GPU 离屏双视角采集**：在开启 NVIDIA GPU Vulkan（`DISPLAY=:99` Xvfb）的无界面仿真容器中，采集机载第一人称相机（`get_entity_rgb_state`）与第三人称观察视口关键帧（建障初态、抵近对准态、最小净空穿过态、终态停稳态），自动合成为带时间戳、位姿与十字准星网格的 **2×2 关键帧宫格图（Contact Sheet PNG）** 及像素/色块定量摘要 JSON。
- **Agent“视觉发现 → 定量反演 → 一步修准 → SKILL 沉淀”闭环**：
  - `@loom/agent-sdk` 的 `Read` 工具原生读取 2×2 关键帧宫格图，多模态模型直接判读目标物朝向、FPV 准星通透性与穿模情况；
  - 发现“遥测全绿但画面偏置/穿墙”时，结合双朝向或相机 FOV 几何定量反演出刚体/相机偏移量，一次修正控制代码并重验宫格图，最终在开荒建档/复盘时将该物理标定常数写入平台 `SKILL.md`。

## 3. 验证与探索验收标准

1. **单元测试与回归门禁**：新增 AST 静态快检（`code-lint.py`）、3D OBB SAT 连续净空与动力学/时序规则（`motion-audit.py`）、双视角关键帧与第三人称遮挡/原生 PiP 提取（`visual-audit.py` + `viewport-bridge.py`）均具备独立 Python 单元测试，且既有 `examples/electron` Node（16 项）+ Python（40 项）全部单测 100% 通过。
2. **真实盲测视觉自愈实验**：在**完全剥离** `unity-skill-development` 中无人机 `model-id` 重力脱节与视觉偏移先验知识（通过正则 `SPOILER_RE` 门禁强制核验）的盲测环境下，启动 `@loom/agent-sdk`（`deepseek-flash` 多模态会话 + 无窗口 GPU 仿真台架）从默认 `model-id=4` 空白模板开发斜向穿窗任务，验证 Agent 能否通过 `visual-audit.py` + `Read` 2×2 视觉关键帧宫格图**自主拦截穿墙/擦框假阳性、定位内置模型选项或法线偏差并修正出真正从窗洞中心穿过的实现**。

## 4. 探索实证结果与落地制品

1. **三层验证制品与单测门禁**：
   - **第一层（`< 0.1 s` 离线静态快检）**：`examples/electron/hardware-skills/hardware-skill-development-loop/scripts/code-lint.py`（集成进 `unity-skill-development/scripts/contract-check.sh` 与 `uav-skill-development/scripts/offline-check.py`），静态拦截高频控制循环内同步阻塞调用、未在 `finally` 释放的高频流订阅、容器私有 `/tmp` 模型 URI、硬编码仿真 IP 及未归一化航向角差。
   - **第二层（纯计算多维轨迹审计）**：`examples/electron/hardware-skills/hardware-skill-development-loop/scripts/motion-audit.py` 新增 15 轴 3D OBB 分离轴定理（SAT）与 `≤ 4 cm` 自适应子步连续扫掠净空（`--obstacle-obb`）、载具动力学可行性包线（`--kinodynamic-preset uav|car|boat|dog`）与声明式阶段时序不变量（`--phase-rule`），100% 兼容既有调用链。
   - **第三层（无头 GPU 双视角关键帧与定量视觉自检）**：`examples/electron/hardware-skills/hardware-skill-development-loop/scripts/visual-audit.py` 配合 `unity-skill-development/scripts/viewport-bridge.py`（`Xvfb :99` + NVIDIA Vulkan GPU，宿主机桌面零弹窗），同步采集第三人称锁定追尾视口（`:8023/viewport.png`）与机载 FPV 画面（ECom UDP `get_entity_rgb_state` 或视口原生 `可见光相机` 子窗），输出 `1280×720` 2×2 关键帧宫格图与 `crossing_3pv_center_occlusion_ratio` / `aim_aperture_offset_deg` 定量诊断 JSON。
   - **自动化测试覆盖**：新增 `examples/electron/tests/test_three_tier_verification.py`，`examples/electron` 下 Node 单测 `16/16` 与 Python 单测 `40/40` 全部通过。

2. **盲测视觉自愈闭环实证（`uav-window-blind-selfheal-r2` / `r3`）**：
   - 在 `SPOILER_RE="drone_RJ|drone_UU|JSBSim|4\\.80|UavObj"` 强制零剧透门禁与默认 `model-id=4` 空白工作区下：
     - `r2` 首版实现通过第一、二层计算验证后，被第三层 `visual-audit.py` 拦截出斜向窗框擦边与机身坠地遮挡（`ok: false`，`aim_aperture_offset_deg=(-21.86°, -10.85°)`，`crossing_3pv_center_occlusion_ratio=1.0`）；
     - `r3`（单轮 `status=completed`，总耗时 `889.3 s`、`120` 次工具调用，无需续跑）在第 4.5 分钟完成首版实现并通过第一、二层审计后，第三层 `visual-audit.py` 精准报出 `ok: false`（`crossing_3pv_center_occlusion_ratio=0.9947`）并在 2×2 宫格图上直观呈现 `model-id=4` 三维机身坠落地面从悬浮窗墙下方掠过；Agent 通过 `Read` 查看宫格图并查询 `GET :8021/api/v1/simulation/options`，**自主将 `uav_01` 切换为 `model-id=0`（`drone_RJ`）完成自愈**，重验后第一层（`0` 错误、`0` 警告）、第二层（`envelope_collision_count=0`、`min_envelope_clearance_m=0.35 m`、`peak_jerk=104.55 m/s³`、四阶段顺序通过）、第三层（`ok: true`、`fpv_occ=5%`、三维机身居中穿越窗洞空白区）及 `./sim/unity/in_container.sh check` 多载具基线回归全部一次通过。
   - 已将实证定位的 SimuLauncher `model-id=4`（`Dynamics="Unity"` `运行模式` 无升力重力坠地）与 `model-id=0`（`Dynamics="JSBSim"` 1:1 空中零偏移对齐）物理规范，以及不停顿连续曲线机动（`C²` 五次 Hermite 多项式样条约束过点切向速度矢量 + 微分平坦加速度耦合俯仰/横滚倾角、收尾归零水平）回写沉淀至 `unity-skill-development/SKILL.md`；同时在 `motion-audit.py` 中补充 `uav` 预设动态压弯倾角门限（`<= 28°`，终点仍严守 `<= 1.6°` 水平稳停）与 `--phase-rule stage=<name>:min_speed_mps=...` 连续不刹停门禁（Python 单测扩展至 `41/41` 通过）。

3. **带无头 GPU 视觉检验的两阶段 `meta` vs `layer2`（`2 形态 × 2 模式 × 3 轮 = 12 轮`）严格对照结果**：
   - **第一阶段（同口径分段对准斜向穿窗 + 三层视觉检验）**：
     - `uav-window-v3-meta`（仅元 SKILL，3 轮）：均值 `1798.17 s`（中位数 `1447.22 s`，`1427.23 ~ 2520.07 s`），均值工具调用 `230.33` 次，单轮直通率 `2/3`（`r1` 被第三层视觉门禁成功阻断假阳性交付，`r2/r3` 完成视觉自愈与首版平台 SKILL 建档）；
     - `uav-window-v3-layer2`（双层 SKILL，3 轮）：均值 **`768.68 s`**（中位数 `630.84 s`，最快 `564.10 s`），均值工具调用 **`85.67` 次**，单轮直通与视觉通过率 **`3/3`（`100%`）**——相比 `meta` **平均耗时缩短 `57.3%`（`2.34×` 提速），工具调用减少 `62.8%`**。
   - **第二阶段（升级版 `C²` 连续光滑曲线 + 微分平坦压弯姿态 + 全程不刹停 `min_speed_mps>=0.5` 丝滑穿窗 + 三层视觉检验）**：
     - `uav-window-smooth-meta`（仅元 SKILL，3 轮）：均值 `2084.40 s`（中位数 `2403.62 s`，`1329.43 ~ 2520.15 s`），均值工具调用 `263.67` 次，单轮一次完成 `1/3`（含续跑完成 `2/3`，`3/3` 均达成 `visual_ok=true`）；
     - `uav-window-smooth-layer2`（双层 SKILL，3 轮）：均值 **`714.29 s`**（中位数 `721.71 s`，最快 **`476.53 s` / 7 分 56 秒**），均值工具调用 **`78.00` 次**，单轮直通与三层+视觉通过率 **`3/3`（`100%`）**——相比 `meta` **平均耗时缩短 `65.7%`（`2.92×` 提速）、中位数缩短 `70.0%`（`3.33×` 提速），工具调用减少 `70.4%`**。
