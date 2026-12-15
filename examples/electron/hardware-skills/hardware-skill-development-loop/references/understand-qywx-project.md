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

1. **现场轻量断点核对与打卡（防超时重来）**：开荒进场先跑一次 `python3 "<元SKILL目录>/scripts/checkpoint.py" --workspace <SDK_ROOT> milestone status`（`<0.05s`）：若存在已落盘且输入 SHA-256 仍为 `valid` 的里程碑（如 `build_and_contract_ok`、`motion_audit_and_regression_ok`），续跑直接跳到下一个未完成或 `stale` 的环节，严禁重跑已通过的长耗时步骤。在本轮依次完成 ① 插件构建与离线契约通过（`build_and_contract_ok`）、② 冷启动正例 + 50Hz 运动体检 + 基线回归通过（`motion_audit_and_regression_ok`）、③ 首版平台 SKILL 落盘（`platform_skill_ready`）时，各执行一次 `python3 "<元SKILL目录>/scripts/checkpoint.py" --workspace <SDK_ROOT> milestone mark <节点名> --input <关键生效文件相对路径>` 留存指纹。
2. **纯外部插件扩展，严禁拷贝或重编任何只读预装包**：先区分只读预装层（如 `/opt/*`、`/qywx-bundle`）与可写工作区（如 `/bundle`、`/workspace`）。优先检查运行期执行器启动参数是否支持外部插件目录热加载（如 `-p bt_plugin_dir` / `plugin_dir`）：**只要支持外部插件 `.so` 加载，严禁拷贝或重编 `/opt/*` 下任何预装包（包括单个适配器或执行器 overlay）**——若预装抽象接口尚未封装某项厂商底层能力，直接在可写工作区新建单文件 out-of-tree CMake 插件（由插件内部创建轻量 `rclcpp::Node` 直发厂商请求话题并订阅状态反馈，几秒编出 `.so`）。相对机动类能力（如向前推进、升降、转向）须用带 `default` 的标量参数支持空参 `{}` 单步直跑，勿设无默认值的必填 `waypoints`。
3. **整机三维全外廓（`<collision> ∪ <visual>` + 连杆外伸）与首尾进出余量核算**：仿真 URDF/SDF 常使用简化小 `<collision>` 盒（真实 `.dae/.stl` 3D `<visual>` 外壳往往比碰撞盒高出 `3～5 cm`，顶部/前向传感器常无碰撞体，折叠腿肘膝关节或旋翼外缘更会大幅超出躯干盒）。**涉及空间几何约束（限高、窄道、跨障）时，必须先写几行 Python 同时解析 URDF/SDF 的 `<collision>`、`<visual>` 网格顶点极值及目标姿态下的关节连杆外伸，算出相对 `base_link` 的真实全包络 `[L_front, L_rear, W_half, Z_top_visual]`**：
   - **垂向/侧向显式净空（禁 3D 视觉穿模）**：目标受限姿态必须满足 `Z_base + Z_top_visual + 0.05m <= Z_clear`（及侧向 `W_half + 0.05m <= W_half_clear`），严禁只看物理碰撞不报错而让 3D 视觉网格与障碍物擦边或穿模重合；
   - **纵向分段抵近与首尾安全余量（禁质点近似与起点早变）**：若起点距受限区 `[x_entry, x_exit]` 较远（如 `x_entry >= 1.5 m`），动作链须具备可调的前置常规姿态抵近段（`approach`）：先以常规待命姿态推进至**前端外廓**距入口留有安全缓冲处（`x_base ≈ x_entry - L_front - 0.5m`，既不在 `x=0` 过早切受限姿态，也不贴近入口才急变），再平滑切换受限姿态直行穿越，并持续保持受限姿态直到**后端外廓（含后折腿膝/车轮/尾桨）**完全脱离出口并留足安全缓冲（`x_base >= x_exit + L_rear + 0.5m`）、闭环零速停稳后，最后以小步闭环斜坡平滑恢复常规姿态。
4. **标准启动入口冷启动闭环**：新增插件参数、传感器开关或世界配置必须写入工作区的项目标准启动入口（如 `in_container.sh` / `start.sh` / `prepare_world.py`）。重启仿真时按 `ps -eo pgid,args` 精确终止原启动入口进程组（避免 `pkill` 误杀当前 `Bash` 子 Shell），清理旧运行期临时目录并以 `setsid env HOME=/tmp nohup bash <标准启动入口>` 干净重启，**严禁仅在手工 `source` 的临时 Shell 里测通就交付**。
5. **直接调用元 SKILL 目录下的 50Hz 运动体检脚本（勿重写）并根治告警**：`motion-audit.py` 位于加载元 SKILL 时返回的 `Base directory` 下（`<元SKILL目录>/scripts/motion-audit.py`，不在工作区 `/bundle` 内，直接原地调用，严禁自行重写临时体检脚本）：`python3 "<元SKILL目录>/scripts/motion-audit.py" --odom-topic <真值里程计话题> [--expect-3d-z] --cmd "<单步任务命令>"`。若出现 `z_odom_flat_zero`（开启 `OdometryPublisher` 三维输出）、`excessive_idle_drift`（调小 `world.sdf` `<max_step_size>` 至 `0.002` 或补关节阻尼消除接触颤振）、`attitude_impulse_peak` / `residual_terminal_tilt`（改为小步闭环斜坡过渡）、`unsettled_terminal_state`（加闭环零速等待后再切姿态）或 `lateral_swerve_or_heading_drift`（锁起始航向直线闭环推进），**严禁当作“初值偏移”放过**，须定位根因并重测消除告警。
6. **自动生成首版平台 SKILL（35～55 行 + 辅助脚本 + 零业务剧透，不写 NOTES）**：在新能力正例、`motion-audit.py` 与基线回归通过后、输出最终回复前，**不写 `REQUIREMENTS.md` 与 `NOTES.md`**，直接把本轮已验证的机制落盘到可写工作区根的 `.qywx/development/<平台>/<平台>-skill-development/`（如 `/bundle/.qywx/development/...`，勿写只读挂载 `/qywx-bundle`）：
   - `SKILL.md`（正文严格控制在 **35～55 行**，YAML frontmatter 仅保留 `name` 与单行 `description`，`name` 与目录名一致，不含内联 shell 宏）：只写 ① 唯一运行期生效入口与清单/Schema 同步方法；② 本轮实测证实的 3～5 条平台共性契约、**整机真实三维外包络尺寸 `[L_front, L_rear, W_half, Z_top_visual]`** 与物理防抖铁律；③ 标准插件编译、`<1s` 离线快检、安全重启与仿真回归命令。
   - `scripts/`：沉淀本轮实测可用的 `<1s` 离线契约快检脚本与安全仿真重启脚本（赋 `0755` 权限；新脚本跑一次 `<1s` 离线快检核验即可，无需再次重跑整套长耗时仿真回归）。
   - **零剧透脱敏自检**：平台 `SKILL.md` 与脚本中**严禁写入本次具体业务能力 ID、单次测试障碍物或业务专属参数**，确保对该平台后续任意新技能通用。

规则依据为 QYWX 的版本化规范。项目启动与判定证据的读法还参考了 TB3 Navigation2 交付示例随附的 `agent-prompt.md`。[QYWX 规范](https://43.143.122.240/)、[v1.2.0 目录结构](https://43.143.122.240/spec/v1.2.0/structure/layout.html)、[v1.2.1 Bundle 与目录结构](https://43.143.122.240/spec/v1.2.1/structure/layout.html)、[Development Catalog](https://43.143.122.240/spec/v1.2.1/semantics/development-catalog.html)、[验证规则](https://43.143.122.240/spec/v1.2.1/validation/rules.html)
