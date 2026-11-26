---
name: app-diagram-authoring
description: 根据用户对应用的描述生成应用流程图和由技能层级组成的系统概要设计图
disable-model-invocation: false
---

# 应用设计图

阅读用户对当前应用的描述，并结合本会话已经确认的需求。用户提供现有流程或修改要求时，保留未要求变更的节点、分支、组成关系及其 ID。提出有依据的设计，谨慎处理未给出条件或能力的环节。

调用 `submit_result`，在同一个 `data` 对象中提交两张图。根对象包含 `kind: "app-design"`、`schemaVersion: 1`、`title`、`workflow` 和 `systemDesign`。

## 流程图

- `workflow.nodes` 包含 `id`、`kind` 和 `label`。`kind` 取 `start`、`task`、`decision` 或 `end`。任务可带 `skillIds` 来引用概要设计中的技能。只有确实依赖技能的节点需要该字段。
- `workflow.edges` 包含 `id`、`source` 和 `target`，判断节点的出边还包含 `condition`。为每个判断提供至少两条条件各异的出边。将主路径放在同节点其他分支之前。汇合或重试用真实的连边表达。
- 整张流程图必须恰好有一个 `start` 和一个 `end`。不同处置分支的最后一步用 `task` 表达，再连到同一个 `end`，可在进入 `end` 前汇合到公共收尾步骤。所有节点都要从这个 `start` 可达，并有路径通往这个 `end`。保持节点标题简短，把分支条件写在边上。在纵向布局中，`start`在布局图最上方，`end`在最下方。在横向布局中，`start`在最左侧，`end`在最右侧。

## 系统概要设计图

- `systemDesign.skills` 中每项包含 `id`、`label`、`level` 和 `componentSkillIds`。`level` 取 `business`、`composite` 或 `basic`，从高到低依次表示业务技能、组合技能和基础技能。
- 业务技能引用直接组成它的组合技能，组合技能引用直接组成它的基础技能。基础技能填写 `[]`。根据已有信息无法确定上层技能的组成时填写 `null`。
- 可复用技能保留一份定义。用户提供技能目录或说明文件时，按需读取并沿用现有技能 ID。流程中的 `skillIds` 和组成关系都使用技能 ID。节点、边和技能分别使用唯一且稳定的 ID，允许英文字母、数字、点、下划线和短横线。

只交付语义、顺序和组成关系。坐标、尺寸、React Flow Handles、连线拐点和样式由宿主计算。提交完成后可用一句话总结两张图覆盖的内容。
