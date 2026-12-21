# 理解项目规范

首次接手 QYWX 项目时，用下面的顺序形成一份与当前任务有关的项目摘要。先读宿主和 Bundle 给出的当前项目说明，并从规范入口定位文件。已有可核验的调查结果时，续跑直接复用，遇到版本、Profile 或生效路径变化再复核相关部分。

## 找到当前项目的入口

1. 从交付根的 `release-manifest.json` 读取 `qywxDir` 和可用 Artifact 索引。该字段指定的 `.qywx` 是 `QYWX_DIR`，其父目录是 `SDK_ROOT`。如果工作区只提供已明确选定的 `.qywx/qywx.yaml`，从这个入口继续，并注明交付清单未提供。
2. 读取 `qywx.yaml` 的 `apiVersion` 和 `.qywx/README.md`。用 `apiVersion` 选择规范，另记交付版本和目标环境的软件版本。根据宿主挂载、工作区声明和选定 Profile 确认可写副本、工作区根以及只读来源的位置。存在多个产品或场景时，以宿主选择和当前任务定位其中一个。

## 沿声明定位开发入口

| 需要知道什么 | 从哪里找 |
| --- | --- |
| 产品装配与运行场景 | `products/<product>/product.yaml` 与对应 Profile，先锁定 Product 装配的组件和要验证的场景 |
| 能力边界与维护归属 | `components/` 下相关组件及子组件的 `component.yaml` 和 README，沿显式 ID 查对应的 Capability、Implementation 或 BT 节点库。产品专用实现也可在产品目录下声明 |
| 可复用开发步骤 | 若提供根 `development/catalog.yaml`，沿 `catalogs[].path` 到相关领域的任务登记，按 `routesTo` 找到适用的 procedure，再读取它的 `SKILL.md` 及相关参考。记录实际使用的入口。Catalog 缺失时按已登记的技能、README 和已有脚本定位 |

沿已声明的关系只读取与当前任务相关的文件。即使平台 SKILL 尚未建立，也从选定产品和 Profile 查出硬件平台、已有模组技能、参数和实际运行方式。把用户要求的动作逐项对应到可复用的能力、组合或待补缺口，并给出入口依据。先判断扩展属于已有能力的一种实现、新能力、组件扩展还是产品级接入，然后决定产物和修改位置。

## 追到实际生效位置

1. 从选定的 `profile.yaml` 核对 runtime、构建和启动入口。Compose 场景顺着 Profile 的引用找到 service。只核对该 Profile 选择的 Artifact，以及实际使用的工作目录和 setup。再沿实际命令、launch 或业务脚本，找到参数来源、加载宿主、实现选择字段及其消费者。
2. 对已有运行环境优先使用可观察事实，例如实际挂载、执行进程、包前缀、已安装的头文件和消息接口、CMake 导出、plugin XML 或运行期参数。发现文档与运行不一致时记录两者及证据。由用户需求确定业务目标，由当前 Bundle 与宿主确定编辑和运行边界。遵守当前项目和会话对联网与依赖安装的限制，按元 SKILL 的查证规则补充外部资料。
3. 涉及插件或 ROS Overlay 时，先确认源码、构建安装目标和实际消费的路径。验收分别记录静态检查、构建安装、宿主加载、配置选择及行为结果。运行期证据尚未取得的项目留作待验证。

## 结束调查

把规范版本、工作区与编辑边界、目标 Product/Profile、相关能力和开发入口、实际生效链、待验证缺口写入现有调查成果。找到任务对应的文件、验证入口和第一项待做检查后，转入实现或验收。

## 缺少平台 SKILL 时的首次开荒与自动建档

当会话仅挂载元 SKILL、缺少目标平台 SKILL 时，除完成本次业务能力开发外，须按以下六条规程完成平台探路、全外廓安全余量核算、轻量断点打卡与自动沉淀首版平台 SKILL：

1. **现场轻量断点核对、定向摸底上限与里程碑打卡（防无界探测与超时重来）**：开荒进场先跑一次 `python3 "<元SKILL目录>/scripts/checkpoint.py" --workspace <SDK_ROOT> milestone status`（`<0.05s`）：若存在已落盘且输入 SHA-256 仍为 `valid` 的里程碑（如 `build_and_contract_ok`、`motion_audit_and_regression_ok`），续跑直接跳到下一个未完成或 `stale` 的环节，严禁重跑已通过的长耗时步骤。**首次开荒已有可运行的执行器或 SDK 源码时，直接阅读并复用其已验证的控制、场景创建与真值读取接口，改代码前定向探测不超过 5 次（5 分钟内必须进入首版能力实现），严禁反编译仿真引擎二进制（如 `.dll` / 引擎内部库）或在 `/tmp` 反复编写大量微实验脚本空耗时间**。在本轮依次完成 ① 插件/代码构建与离线契约通过（`build_and_contract_ok`）、② 冷启动正例 + 运动体检 + 基线回归通过（`motion_audit_and_regression_ok`）、③ 首版平台 SKILL 落盘（`platform_skill_ready`）时，各执行一次 `python3 "<元SKILL目录>/scripts/checkpoint.py" --workspace <SDK_ROOT> milestone mark <节点名> --input <关键生效文件相对路径>` 留存指纹。
2. **纯外部插件扩展，面向标准硬件/适配器接口（禁重编预装包、禁直捅仿真器私有话题）**：先区分只读预装层（如 `/opt/*`、`/qywx-bundle`）与可写工作区（如 `/bundle`、`/workspace`）。优先检查运行期执行器启动参数是否支持外部插件目录热加载（如 `-p bt_plugin_dir` / `plugin_dir`）：**只要支持外部插件 `.so` 加载，严禁拷贝或重编 `/opt/*` 下任何预装包（包括单个适配器或执行器 overlay）**——若预装抽象接口尚未封装某项厂商底层能力，直接在可写工作区新建单文件 out-of-tree CMake 插件（调用平台/厂商标准控制请求与状态反馈话题，**严禁绕过标准接口直写 `/gazebo/*` 等仿真器私有内部话题**，确保技能代码架构可向实机迁移）。相对机动类能力（如向前推进、升降、转向）须用带 `default` 的标量参数支持空参 `{}` 单步直跑，勿设无默认值的必填 `waypoints`。
3. **整机三维全外廓（`<collision> ∪ <visual>` + 连杆外伸）与首尾进出余量核算**：仿真 URDF/SDF 常使用简化小 `<collision>` 盒（真实 `.dae/.stl` 3D `<visual>` 外壳往往比碰撞盒高出 `3～5 cm`，顶部/前向传感器常无碰撞体，折叠腿肘膝关节或旋翼外缘更会大幅超出躯干盒）。**涉及空间几何约束（限高、窄道、跨障）时，必须先写几行 Python 同时解析 URDF/SDF 的 `<collision>`、`<visual>` 网格顶点极值及目标姿态下的关节连杆外伸，算出相对 `base_link` 的真实全包络 `[L_front, L_rear, W_half, Z_top_visual]`**：
   - **垂向/侧向显式净空（禁 3D 视觉穿模）**：目标受限姿态必须满足 `Z_base + Z_top_visual + 0.05m <= Z_clear`（及侧向 `W_half + 0.05m <= W_half_clear`），严禁只看物理碰撞不报错而让 3D 视觉网格与障碍物擦边或穿模重合；
   - **纵向分段抵近与首尾安全余量（禁质点近似与起点早变）**：若起点距受限区 `[x_entry, x_exit]` 较远（如 `x_entry >= 1.5 m`），动作链须具备可调的前置常规姿态抵近段（`approach`）：先以常规待命姿态推进至**前端外廓**距入口留有安全缓冲处（`x_base ≈ x_entry - L_front - 0.5m`，既不在 `x=0` 过早切受限姿态，也不贴近入口才急变），再平滑切换受限姿态直行穿越，并持续保持受限姿态直到**后端外廓（含后折腿膝/车轮/尾桨）**完全脱离出口并留足安全缓冲（`x_base >= x_exit + L_rear + 0.5m`）、闭环零速停稳后，最后以小步闭环斜坡平滑恢复常规姿态。
   - **跨接口坐标系双轴实测反演（禁凭原点猜测）**：当技能同时消费多个坐标接口（如仿真世界系/经纬高与载具局部 `odom`）时，严禁仅因静止出生点 `(0,0)` 重合就假设两系轴向一致（常见如 NWU 与 ROS ENU 水平轴相差 90°）；必须通过真实运动增量（前进与转向）或读取已知双轴偏移实体的世界坐标/经纬度增量，实测反演水平轴映射与正负号，再写入控制逻辑或沉淀进平台 SKILL。
4. **标准启动入口冷启动闭环**：新增插件参数、传感器开关或世界配置必须写入工作区的项目标准启动入口（如 `in_container.sh` / `start.sh` / `prepare_world.py`）。重启仿真时按 `ps -eo pgid,args` 精确终止原启动入口进程组（避免 `pkill` 误杀当前 `Bash` 子 Shell），清理旧运行期临时目录并以 `setsid env HOME=/tmp nohup bash <标准启动入口>` 干净重启，**严禁仅在手工 `source` 的临时 Shell 里测通就交付**。
5. **直接调用元 SKILL 目录下的三层验证工具（`code-lint.py`、`motion-audit.py`、`visual-audit.py`，勿重写）并根治告警**：脚本均位于加载元 SKILL 时返回的 `Base directory` 下（`<元SKILL目录>/scripts/`，不在工作区 `/bundle` 内，直接原地调用）：
   - **第一层离线控制反模式快检（`<0.1s`）**：`python3 "<元SKILL目录>/scripts/code-lint.py" <Python控制代码目录>`，清零高频循环阻塞调用、未释放流租约、容器私有 `/tmp` 模型路径与硬编码仿真 IP；
   - **第二层运动质量、3D-OBB 分离轴净空与动力学/时序审计**：ROS 2 台架传 `--odom-topic <真值话题> [--expect-3d-z] --strict --cmd "<单步任务命令>"`；非 ROS / Unity 台架传 `<trajectory.jsonl> [--min-displacement-m D] [--max-end-speed-mps V] --kinodynamic-preset uav|car|boat|dog [--phase-rule ...]`；空间几何约束追加 `--body-extents front,rear,half_width,top_offset[,bottom_offset]` 与 `--obstacle-obb cx,cy,cz,sx,sy,sz,yaw_ccw_deg`（支持任意斜置门框/墙体/弯道立柱精确 3D SAT 连续扫掠净空；轴对齐场景亦可用 `--obstacle-corridor` / `--obstacle-aabb`），确认 `envelope_collision_count == 0`；
   - **第三层无头 GPU 离屏视觉 2×2 宫格审计与跨模态自愈**：在开启 GPU 渲染的台架上执行空间穿越或载荷动作时，调用 `python3 "<元SKILL目录>/scripts/visual-audit.py" --entity <实体名> --cmd "<单步任务命令>" --out-png <交付目录>/visual-contact-sheet.png` 并用 `Read` 查看生成的 `visual-contact-sheet.png`。若遥测全绿但画面显示三维模型坠地撞墙、偏离通透区中心或碰撞翻滚，结合 `visual-audit.py` 告警与 `--probe-pose x,y,z,yaw` 排查内置模型物理模式重力脱节（查询仿真器内置模型选项切换正常模型）或刚体局部偏移，修正后复测 `Read` 直至视觉居中无碰撞，并将该模型/标定规范沉淀至首版平台 SKILL。
6. **自动生成首版平台 SKILL（锚定硬件模组、实机/仿真解耦、空白工程可移植、零业务剧透）**：在新能力正例、`motion-audit.py` 与基线回归通过后、输出最终回复前，**不写 `REQUIREMENTS.md` 与 `NOTES.md`**，直接把本轮已验证的平台机制落盘到可写工作区根的 `.qywx/development/<平台>/<平台>-skill-development/`（如 `/bundle/.qywx/development/...`，勿写只读挂载 `/qywx-bundle`）：
   - **定位锚定硬件模组本身（禁把仿真器当目标定语）**：YAML frontmatter 仅保留 `name`（与目录名 `<平台>-skill-development` 一致）与单行 `description`。**即使 `.qywx` 的 `product.yaml` 产品名带有“仿真”字样，`description` 与一级标题也必须锚定 `<硬件机型> 模组技能开发`**（仿真器仅作为“SITL 仿真验收入口”置于从属位置，严禁写成“Gazebo 仿真技能开发”把平台 SKILL 绑定成仿真目标）。
   - **正文显式解耦为三节（严格控制在 35～55 行，不含内联 shell 宏）**：
     ① **平台能力与控制通用契约（实机与仿真共用）**：能力目录与 `manifest / schema / XML` 同步规则、外部插件扩展契约（导出符号与热加载参数）、面向厂商/适配器标准运控与状态接口（禁直连 `/gazebo/*` 等仿真私有话题）、闭环控制铁律及整机真实三维外包络实测基准值 `[L_front, L_rear, W_half, Z_top_visual]`；
     ② **当前 Profile 仿真验收台架（注明适用 Profile，如 `Profile: <platform>/gazebo`）**：仅收敛属于当前仿真验收阶段的配置（来自 `.qywx` `profile.yaml` 的托管启动入口、仿真步长/关节阻尼防抖参数、仿真三维真值里程计话题）；
     ③ **编译、离线快检与仿真验收命令**：优先沿用 `.qywx` / Bundle 原生自带入口（如 `check` / `task`），仅用脚本补齐缺失的机械步骤；**引用路径一律使用会话加载 SKILL 时返回的 `<平台SKILL目录>/scripts/...` 与 `<元SKILL目录>/scripts/motion-audit.py`，严禁把单次容器只读挂载绝对路径（如 `/qywx-bundle/...`）硬编码死在 `SKILL.md` 或脚本中**。
   - **`scripts/` 与可选 `assets/`（全新空白基线工程开箱可移植）**：沉淀 `<1s` 离线契约快检脚本与安全仿真重启脚本（赋 `0755` 权限；新脚本跑一次 `<1s` 快检核验即可，无需重跑整套长耗时仿真回归）。**严禁假设下一个全新空白工作区已存在本轮新建的插件源码目录或 `.so`**：离线快检对外部插件目录须采用“存在 `.so`（或显式传 `--require-plugin`）时校验导出符号、纯内置节点拼装尚无 `.so` 时不报错”的可选校验，并优先调用平台自带规则脚本同步 Schema；若平台依赖 out-of-tree CMake 插件，须在 `assets/`（或脚本初始化模板）随附最小 `CMakeLists.txt` 骨架，不得只写一条指向本轮临时目录的裸编译命令。
   - **零剧透脱敏自检**：平台 `SKILL.md`、`scripts/` 与 `assets/` 中**严禁写入本次具体业务能力 ID、单次测试障碍物或业务专属参数**，确保对该硬件平台后续任意新模组技能开箱通用。

规则依据为 QYWX 的版本化规范。项目启动与判定证据的读法还参考了 TB3 Navigation2 交付示例随附的 `agent-prompt.md`。[QYWX 规范](https://43.143.122.240/)、[v1.2.0 目录结构](https://43.143.122.240/spec/v1.2.0/structure/layout.html)、[v1.2.1 Bundle 与目录结构](https://43.143.122.240/spec/v1.2.1/structure/layout.html)、[Development Catalog](https://43.143.122.240/spec/v1.2.1/semantics/development-catalog.html)、[验证规则](https://43.143.122.240/spec/v1.2.1/validation/rules.html)
