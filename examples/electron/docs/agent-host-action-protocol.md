# Agent ↔ 宿主动作协议（给 Agent / 技能开发者）

本文约定：Agent 通过 **结构化结果** 向宿主提出「可点击的宿主动作」；宿主校验通过后，在对话区展示按钮（或打开对应流程）。**不要**指望模型在自然语言里塞链接，宿主也不会解析普通 Markdown 按钮。

> 状态说明  
> - **已接入**：`app-design`  
> - **协议已定义、前端待接**：下文全部 `host-action.*`（含创建 / 进入 / 导入 / 编辑 / 删除）

---

## 0. 能力结论（你列的这些能不能做）

| 用户能力 | 协议 `kind` | 能否支持 | 宿主现有落点 | 注意 |
| --- | --- | --- | --- | --- |
| 创建项目 | `host-action.create-project` | **能** | `CreateProjectModal` → `createLocalProject` | 预填后由用户确认再落库 |
| 删除项目 | `host-action.delete-project` | **能** | `deleteLocalProject` + 删盘 | **破坏性**：必须二次确认 |
| 进入项目 | `host-action.enter-project` | **能** | `navigate(/projects/:id/analysis)` | 需能解析到本地项目 |
| 导入模组 | `host-action.import-module` | **能** | `ImportModuleModal` | 只能弹选择器，不能代选路径 |
| 删除模组 | `host-action.delete-module` | **能** | `deleteLocalModule`（同包 product 可能一并删） | **破坏性**：二次确认；说明连带影响 |
| 导入技能 | `host-action.import-skill` | **能** | 首页「导入技能」/ `importSkillIntoModule` | 必须先有目标模组且具备 `folderPath` |
| 删除技能 | `host-action.delete-skill` | **能** | 本地库技能软删 + outbox | **破坏性**：二次确认；优先 `skillId` |
| 创建技能 | `host-action.create-skill` | **能** | `CreateSkillModal` → `/skills/new/edit` | `device` 用模组展示名 |
| 编辑技能 | `host-action.edit-skill` | **能** | `/skills/:skillId/edit` | 技能须已存在 |

共性规则：

1. Agent **只提交意图与预填/定位字段**，不直接改本地库、不直接删盘。  
2. **创建 / 导入 / 进入 / 编辑**：点按钮后进入现有 UI。  
3. **删除类**：点按钮后先出确认框（展示将删对象与后果），用户确认后才调用现有删除 API。  
4. 定位对象优先用稳定 **id**；仅有名称时宿主做精确匹配，重名则提示用户选择，禁止静默猜一个。

---

## 1. 传输方式

| 项 | 约定 |
| --- | --- |
| 通道 | Loom SDK `submit_result` 的 `data`（经 `run.completed.result.data` 到渲染进程） |
| 形态 | **单个 JSON 对象**；不要用数组顶层，不要把 JSON 再包进字符串 |
| 识别键 | 必有 `kind` + `schemaVersion` |
| 文本 | 可在正文说明原因；**动作只认 `data`** |
| 校验 | 严格 schema；失败则忽略该动作（可打日志） |

```text
Agent → submit_result({ data }) → run.completed
  → 前端解析 kind
  → 对话区动作卡 / 按钮
  → 用户点击 → 现有 Modal / 确认框 / 路由
```

---

## 2. 通用信封

```ts
type HostResultEnvelope = {
  kind: string
  schemaVersion: number
  title?: string
  summary?: string
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` | 是 | 见登记表；大小写敏感 |
| `schemaVersion` | 是 | 从 `1` 起 |
| `title` | 建议 | 动作卡标题 |
| `summary` | 否 | 副文案 |

破坏性动作建议在 `summary` 写清风险（如「将删除本地项目目录与图缓存」）。

---

## 3. 已登记能力一览

| `kind` | ver | 默认按钮 | 接入 |
| --- | --- | --- | --- |
| `app-design` | 2 | 查看流程图、查看系统概要设计 | **已接入** |
| `host-action.create-project` | 1 | 创建项目 | 待接 |
| `host-action.delete-project` | 1 | 删除项目 | 待接 |
| `host-action.enter-project` | 1 | 进入项目 | 待接 |
| `host-action.import-module` | 1 | 导入模组 | 待接 |
| `host-action.delete-module` | 1 | 删除模组 | 待接 |
| `host-action.import-skill` | 1 | 导入技能 | 待接 |
| `host-action.delete-skill` | 1 | 删除技能 | 待接 |
| `host-action.create-skill` | 1 | 创建技能 | 待接 |
| `host-action.edit-skill` | 1 | 编辑技能 | 待接 |
| `host-action.batch` | 1 | （多按钮） | 待接 |

约定：图类用短 `kind`；按钮类统一 `host-action.` 前缀。

---

## 4. 各 kind 定义

### 4.1 `app-design`（已接入）

项目文件模式将两张图写入宿主指定的 `app-design.json`，回读成功后以 `submit_result.files` 交付。每张图是一个 React Flow 对象，含 `nodes`、`edges` 和 `viewport`。流程节点通过 `data.skillIds` 引用概要图节点，组成关系由概要图的连线表达。两张图的节点可在 `data.module` 填入已核实的模组 ID 或名称。历史 v1 图读取时会转换成 v2。 [应用设计 Skill](../skills/app-diagram-authoring/SKILL.md)

```json
{
  "kind": "app-design",
  "schemaVersion": 2,
  "title": "巡检应用",
  "workflow": {
    "nodes": [
      { "id": "start", "position": { "x": 0, "y": 0 }, "data": { "label": "开始", "kind": "start" } },
      { "id": "inspect", "position": { "x": 0, "y": 110 }, "data": { "label": "巡检记录", "kind": "task", "skillIds": ["record"], "module": "module-inspection" } },
      { "id": "end", "position": { "x": 0, "y": 220 }, "data": { "label": "结束", "kind": "end" } }
    ],
    "edges": [
      { "id": "begin", "source": "start", "target": "inspect" },
      { "id": "finish", "source": "inspect", "target": "end" }
    ],
    "viewport": { "x": 0, "y": 0, "zoom": 1 }
  },
  "systemDesign": {
    "nodes": [
      { "id": "record", "position": { "x": 0, "y": 0 }, "data": { "label": "记录巡检数据", "level": "basic", "module": "module-inspection" } }
    ],
    "edges": [],
    "viewport": { "x": 0, "y": 0, "zoom": 1 }
  }
}
```

---

### 4.2 `host-action.create-project`

```json
{
  "kind": "host-action.create-project",
  "schemaVersion": 1,
  "title": "创建巡检协作项目",
  "summary": "已根据对话整理项目名称与说明，确认后即可创建。",
  "payload": {
    "name": "湖区巡检",
    "description": "多机协同巡检与复核",
    "type": "collaborative",
    "owner": "张三",
    "appName": "lake-patrol"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 是 | 项目名称。用户仅要求创建且未提供项目信息时传空字符串，由用户在表单中填写；已有明确名称时使用原名，信息充分时可拟名供用户确认 |
| `description` | 否 | 描述 |
| `type` | 否 | `"local"` \| `"collaborative"`，默认 `local` |
| `owner` | 否 | 负责人；协作项目建议填 |
| `appName` | 否 | 仿真应用名 |

**前端：** 「创建项目」→ `CreateProjectModal` 预填 → 用户确认 → `createLocalProject`（可再进入分析页）。

---

### 4.3 `host-action.delete-project`

```json
{
  "kind": "host-action.delete-project",
  "schemaVersion": 1,
  "title": "删除项目「湖区巡检」",
  "summary": "删除后本地项目目录与分析缓存不可恢复（以宿主确认为准）。",
  "payload": {
    "projectId": "local-project-xxx",
    "projectName": "湖区巡检"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `projectId` | 二选一* | 本地项目 id |
| `projectName` | 二选一* | 精确按名称解析 |

**前端：** 「删除项目」→ 确认框列出项目名 → 确认后 `deleteLocalProject`（及项目目录清理）。未解析到唯一项目则提示，不执行。

---

### 4.4 `host-action.enter-project`

即「进入项目 / 打开需求分析」。

```json
{
  "kind": "host-action.enter-project",
  "schemaVersion": 1,
  "title": "进入湖区巡检",
  "payload": {
    "projectId": "local-project-xxx",
    "projectName": "湖区巡检"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `projectId` | 二选一* | 优先 |
| `projectName` | 二选一* | 精确匹配 |

**前端：** 「进入项目」→ `navigate(/projects/:id/analysis)`。

---

### 4.5 `host-action.import-module`

```json
{
  "kind": "host-action.import-module",
  "schemaVersion": 1,
  "title": "导入无人机模组",
  "summary": "请选择智图包文件夹或 ZIP。",
  "payload": {
    "hint": "需要包含 .qywx/products 的智图包",
    "preferredProductId": "UAV-PATROL"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `hint` | 否 | 导入弹窗提示 |
| `preferredProductId` | 否 | 期望型号 / product id，仅提示 |

**前端：** 「导入模组」→ `ImportModuleModal`。宿主不能代用户选磁盘路径。

---

### 4.6 `host-action.delete-module`

```json
{
  "kind": "host-action.delete-module",
  "schemaVersion": 1,
  "title": "删除模组「星枢XS-X01」",
  "summary": "将删除该模组及其技能；若同智图包还有其他 product，可能一并删除。",
  "payload": {
    "moduleId": "mod-xxx",
    "moduleName": "星枢XS-X01"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `moduleId` | 二选一* | 本地模组 id |
| `moduleName` | 二选一* | 展示名精确匹配 |

**前端：** 「删除模组」→ 确认框（可提示同包连带）→ `deleteLocalModule`；若有 `folderPath` 再按现网策略删盘。

---

### 4.7 `host-action.import-skill`

把能力组件导入到**已有本地模组工作区**。

```json
{
  "kind": "host-action.import-skill",
  "schemaVersion": 1,
  "title": "向「星枢XS-X01」导入技能",
  "summary": "请选择技能目录或 ZIP；目标模组需已有本地工作区。",
  "payload": {
    "moduleId": "mod-xxx",
    "moduleName": "星枢XS-X01",
    "hint": "导入后将写入该模组包内 components"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `moduleId` / `moduleName` | 二选一* | 目标模组 |
| `hint` | 否 | 弹窗提示 |

**前端：** 「导入技能」→ 校验模组存在且有 `folderPath` → 打开导入技能选择器（与首页一致）。无工作区时提示先下载/导入模组。

---

### 4.8 `host-action.delete-skill`

```json
{
  "kind": "host-action.delete-skill",
  "schemaVersion": 1,
  "title": "删除技能「返航」",
  "summary": "删除后本地技能记录将移除；已同步云端的会进入删除队列。",
  "payload": {
    "skillId": "skill-xxx",
    "skillTitle": "返航",
    "moduleName": "星枢XS-X01"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `skillId` | 强烈建议 | 本地技能 id |
| `skillTitle` | 否 | 辅助展示 / 弱匹配 |
| `moduleName` | 与 title 联用时建议 | 缩小同名技能范围 |

**前端：** 「删除技能」→ 确认框 → 调用本地技能删除（软删 + outbox，与模组删技能逻辑一致）。仅 `skillTitle` 且多条命中时必须让用户选。

---

### 4.9 `host-action.create-skill`

```json
{
  "kind": "host-action.create-skill",
  "schemaVersion": 1,
  "title": "创建返航技能",
  "payload": {
    "title": "返航",
    "description": "任务结束后按安全策略返回起飞点",
    "device": "星枢XS-X01"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `title` | 是 | 技能名 |
| `description` | 否 | 简述 |
| `device` | 是 | 所属模组**展示名** |

**前端：** 「创建技能」→ `CreateSkillModal` 预填 → `/skills/new/edit`。

---

### 4.10 `host-action.edit-skill`

```json
{
  "kind": "host-action.edit-skill",
  "schemaVersion": 1,
  "title": "编辑技能「返航」",
  "payload": {
    "skillId": "skill-xxx",
    "skillTitle": "返航"
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `skillId` | 二选一* | 优先 |
| `skillTitle` | 二选一* | 精确/弱匹配 |

**前端：** 「编辑技能」→ `/skills/:skillId/edit`。

---

## 5. 一次回复多个动作

```json
{
  "kind": "host-action.batch",
  "schemaVersion": 1,
  "title": "建议的下一步",
  "actions": [
    {
      "kind": "host-action.create-project",
      "schemaVersion": 1,
      "title": "创建项目",
      "payload": { "name": "湖区巡检", "type": "local" }
    },
    {
      "kind": "host-action.import-module",
      "schemaVersion": 1,
      "title": "导入模组",
      "payload": { "preferredProductId": "UAV-PATROL" }
    }
  ]
}
```

- `actions` 最多 **5** 项；每项须为已登记的单个 `host-action.*`（禁止嵌套 `batch`）。  
- 不建议把「创建」与「删除同一对象」放在同一 batch。

---

## 6. 前端识别流程

```text
result.data
  → kind / schemaVersion
  → app-design → 画布落盘
  → host-action.* / batch → 动作卡
  → 点击：
       创建/导入/进入/编辑 → Modal 或 navigate
       删除 → Confirm → 现有 delete API
```

| kind | 默认按钮 |
| --- | --- |
| `create-project` | 创建项目 |
| `delete-project` | 删除项目 |
| `enter-project` | 进入项目 |
| `import-module` | 导入模组 |
| `delete-module` | 删除模组 |
| `import-skill` | 导入技能 |
| `delete-skill` | 删除技能 |
| `create-skill` | 创建技能 |
| `edit-skill` | 编辑技能 |

---

## 7. Agent 撰写要求

1. 关键 id/名称不明时先问清，再 `submit_result`。  
2. 正文讲「为什么」；`data` 只放机器字段。  
3. 创建 / 导入预填 ≠ 落库；删除必须等用户确认。  
4. 键名用本文英文；不要中文键。  
5. 破坏性变更升 `schemaVersion`。  
6. 首页助手适合创建/导入/进入/删除入口；项目分析页优先 `app-design`；技能编辑页不要提交删项目。

---

## 8. 示例：创建项目

**用户：** 我想建一个湖区多机巡检项目，偏本地。

**`data`：**

```json
{
  "kind": "host-action.create-project",
  "schemaVersion": 1,
  "title": "创建湖区巡检项目",
  "summary": "本地项目，便于先在本机做需求分析。",
  "payload": {
    "name": "湖区巡检",
    "description": "多机协同巡检与复核",
    "type": "local"
  }
}
```

---

## 9. 示例：删除模组（破坏性）

```json
{
  "kind": "host-action.delete-module",
  "schemaVersion": 1,
  "title": "删除模组「星枢XS-X01」",
  "summary": "确认后将删除该模组及下属技能；同包其他 product 也可能被移除。",
  "payload": {
    "moduleName": "星枢XS-X01"
  }
}
```

---

## 10. 变更记录

| 日期 | 说明 |
| --- | --- |
| 2026-11-24 | 初稿：`app-design` + 部分 host-action |
| 2026-11-24 | 补齐：删除项目/模组/技能、进入项目、导入技能、编辑技能；增加能力结论表 |

新增 kind：先改本文 → 再改前端解析与按钮 → 最后改 Agent 提示词 / 技能说明。
