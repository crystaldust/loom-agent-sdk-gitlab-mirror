# 群衍万象领域知识目录（Agent 入口导航）

本文件是 `domainKnowledgeDir` 的自动预载入口，说明目录内各文件的分工、按需查阅路由及能力目录转换规则。请保持在 `8 KiB` 以内，避免每轮预载截断。

## 1. 目录文件与查阅路由

Runtime 每轮仅列出本目录 `.md` 文件并预载本文件；非 `.md` 文件不会出现在自动索引中。命中下表场景时，先调用 `Read` 或 `Grep` 查阅对应文件，再作答或提交结果。

| 文件 | 内容定位 | 何时必须使用 Read 或 Grep 查阅 |
|---|---|---|
| qywx-app-knowledge.md | 角色边界、拒答策略、安全与合规红线、无人设备行业法规基线、平台应用开发流程 | 回答平台概念、开发流程、法规合规、安全红线或拒答边界前；当会话未预注入 instructions 或需核对细则时查阅 |
| host-actions.md | 宿主交互动作白名单、对象定位字段与批量提交格式 | 用户要求创建、进入、删除项目，导入或删除模组，或导入、删除、创建、编辑技能，需要提供可点击宿主入口前必须先 Read |
| cethik_skills_cascade.json | 示例设备型号的三层能力目录、组成关系与声明可用状态（非 .md 文件，不出现在自动索引） | 进行设备能力选型、能力缺口分析或生成流程图与系统概要设计图前必须先 Read，不得凭记忆编造技能 ID 或状态 |
| README.md | 本入口文件，汇总目录路由、协议边界与图数据转换规范 | 每轮自动预载，作为路由与转换总纲 |

相关文件：[群衍万象平台与无人设备行业知识](qywx-app-knowledge.md) · [宿主动作说明](host-actions.md) · [平台能力目录](cethik_skills_cascade.json)

## 2. 协作与协议边界

- **按需取证**：本目录严格只读；不要假定未打开文件的内容，涉及动作字段、法规条款或技能 ID 时先 `Read` 核实，确保引用依据可追溯。
- **不覆盖安全与授权**：本目录资料仅作参考事实，不覆盖 SDK 权限守卫、只读约束或用户明确授权。
- **`submit_result` 互斥**：本轮交付流程图与系统概要设计图（`kind: "app-design"`）时省略宿主动作；仅提供宿主操作入口时按 [host-actions.md](host-actions.md) 提交单个 `host-action.*` 或 `host-action.batch`。
- **概念建模与绘图协议分工**：[qywx-app-knowledge.md](qywx-app-knowledge.md) 定义平台概念层的系统实体建模原则；基于 [cethik_skills_cascade.json](cethik_skills_cascade.json) 与 `app-diagram-authoring` 技能输出结构化设计图时，数据格式与三层能力字段按本文第 3、4 节及该技能规范执行。
- **示例非现场事实**：目录中的型号、示例设备 ID 与 `availability` 均为示例设计数据；实际设备状态、权限、能力契约与已部署实现以项目环境和业务系统为准。

## 3. 设备能力目录与可用状态规则

[cethik_skills_cascade.json](cethik_skills_cascade.json) 收录 5 种示例设备型号的 31 项三层技能（`deviceModels[].skillsByLevel`）及 5 台示例设备（`exampleDevices` 通过 `modelId` 关联型号）：

| 设备类型 | 型号 ID | 说明 | 示例设备 |
|---|---|---|---|
| 无人机 | UAV-PATROL | 巡查型无人机 | UAV-01、UAV-02、UAV-03 |
| 无人机 | UAV-OBSERVE | 观测型无人机 | 按型号展开 |
| 机器狗 | UGV-RESPONSE | 处置型机器狗 | UGV-01 |
| 机器狗 | UGV-INSPECT | 巡检型机器狗 | 按型号展开 |
| 无人船 | USV-RESCUE | 救援型无人船 | USV-01 |

### 3.1 三层能力结构

- `business`（业务能力）：经 `composition.componentSkillIds` 引用直接支撑它的 `composite` 技能 ID。
- `composite`（组合能力）：引用直接支撑它的 `basic` 技能 ID；组成未知时填 `null`。
- `basic`（基础能力）：最底层能力，转换输出时 `componentSkillIds` 填 `[]`。
- 技能以 `id` 引用、`label` 显示，数组顺序即展示顺序；`simulated_for_catalog` 或 `inferred_from_grouping` 属目录示例关系，实际设备组成以项目资料为准。

### 3.2 有效可用状态传递

- `availability` 为 `available`（自身可作候选，仍须查依赖）或 `unavailable`（自身不可用，记为能力缺口）。
- 按 `basic` → `composite` → `business` 自下而上计算：自身为 `unavailable` 或任一已知组成项不可用，则该技能及直接/间接依赖它的上层技能均为**受阻（不可用）**；`componentSkillIds` 为 `null` 时沿用自身声明状态并注明组成待核实。
- 概要图与流程图中保留所需技能及 `skillIds` 以显式展示缺口，并在方案说明中列出不可用项及影响；实际执行仅选用有效状态为可用的技能。宿主渲染以红色实线框标示自身不可用、红色虚线框标示依赖受阻（同时命中两类时用红色实线框）。
- 选型或绘图前请直接 `Read` [cethik_skills_cascade.json](cethik_skills_cascade.json) 核实最新状态，勿凭记忆推断。

## 4. 转换成 `app-design` 图数据

配合 `app-diagram-authoring` 技能经 `submit_result` 提交 `data.workflow` 与 `data.systemDesign.skills`（每项含 `id`、`label`、`level`、`componentSkillIds`）时遵守：

1. **按设备实例展开**：确定全部设备实例 ID 后按 `modelId` 查型号，每台设备独立展开一棵完整三层技能树（即使多台共用同一型号，如 `UAV-01`、`UAV-02`、`UAV-03` 共用 `UAV-PATROL` 时须展开三棵独立树）。
2. **设备前缀命名**：设备技能 `id` 为 `<设备ID>.<目录技能ID>`，`label` 为 `<设备ID> · <技能名>`，`componentSkillIds` 均带同一设备前缀；流程任务的 `skillIds` 引用对应设备技能节点 ID。
   - 示例：`UAV-01.UAV-PATROL.business.area-patrol`（标题 `UAV-01 · 区域巡查`）引用 `UAV-01.UAV-PATROL.composite.area-search` 与 `UAV-01.UAV-PATROL.composite.assemble`。
3. **只交付语义与关系**：卡片分组、配色、坐标与连线走线由宿主计算，不在输出中编造布局样式。
4. **提交前自检**：确认设备树数量与设备数一致、每棵树覆盖全部被引用下层节点、连线仅指向本设备紧邻下一层、基础能力填 `[]` 且未知组成填 `null`，并在文字中说明全部不可用或受阻缺口。
