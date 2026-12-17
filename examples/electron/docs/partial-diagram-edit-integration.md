# 双图编排与局部改图优化接入指南（面向下游接入 Agent）

本文档面向接入 `@loom/agent-sdk` 的客户端开发 Agent（如维护 Electron / Node.js 桌面宿主的编码 Agent），说明如何在宿主层完整接入「业务流程图 + 系统概要图」的局部改图优化能力，涵盖**防重复追问协议、目标变更提案安全绑定、必经路径图论演进校验、双场景权限收口、ELK 自动布局美化、以及提问卡跨会话恢复与多账号（`userId`）隔离**。

> 参考实现基准：本仓库 `examples/electron/` 目录及 `tests/unit/electron*.test.ts`。下游 Agent 迁移或改造真实客户端时，应直接对照下表模块契约实现，不要用正则猜测模型自然语言或放宽宿主信任边界。

---

## 1. 解决的核心问题与推荐模型配置

### 1.1 解决的六类工程问题

1. **局部改图反复追问 / 同一问题问多遍**：模型在无损改图时误改 `goals` 字面触发拦截、先调用 `AskUserQuestion` 后写提案文件导致未绑定、位置消歧与目标确认拆成多张连续提问卡。
2. **模糊匹配越权隐患与残留提案串绑**：提问卡短标签与提案文件对齐时，若粗暴剥离括号或做跨分句字符子序列匹配，可能将极性相反或隐瞒连带删除的选项误判为已授权。
3. **局部改图破坏拓扑或卡死必经复核**：合并相邻步骤、删除单路并行分支或增加重试回路时，残留「两路结果合并」废节点、误删开始/结束节点、或因边 ID 变化导致 `mustVisit` 校验死锁。
4. **物理作业域越界与伪造人工技能**：把「地面无人狗空中飞行」当普通缺口写入概要图，或在 `systemDesign` 编造 `human-*` / `值班员复核` 等伪技能节点。
5. **流程图布局首尾错位与正交连线微折角**：带循环回边时开始/结束节点未独占极值层，相邻对齐节点因多端口偏移产生微小 Z 字折线，渐变底色在导出 React Flow 数据时变透明。
6. **提问卡答后即毁与跨会话/切号丢失**：提问卡选项缺少内联说明，点击后直接从消息流移除，或刷新窗口、预览历史、跨重启续聊、切换 `userId` 时丢失与串号。

### 1.2 模型与思考模式建议

- 推荐模型：`deepseek-flash`（Anthropic Messages 兼容端点 `https://api.deepseek.com/anthropic`）。
- **强烈建议在绘图场景默认开启 `model.thinking: true`**：
  - 在 6 大维度 20 个黄金场景（27 轮真实对话、47 项硬断言）实测中，`thinking: true` 通过率为 **20/20（100%）**，累计校验重试仅 4 次，平均单轮耗时约 `14.5s`（仅比 `thinking: false` 多约 `2.8s/轮`），能稳定在发卡前完成多候选消歧与目标变更的「一卡合并」。
  - 开启 `thinking: true` 时，在会话 `instructions` 中追加：
    `请用简体中文输出每轮的思考过程和最终回答。调用 Read 等工具前后的分析也用简体中文。代码、文件路径和工具名保留原文。`
- 同时必须保证 `thinking: false` 下的宿主兜底稳健性（当前参考实现在 `thinking: false` 下达 **18/20 通过、0 丢图故障**）。

---

## 2. 模块职责与参考文件映射

下游 Agent 接入时，按以下模块边界建立对应实现，保持单一状态持有者：

| 职责域 | 参考实现文件 | 关键导出接口 / 函数 | 接入要求 |
| --- | --- | --- | --- |
| 会话级与轮次级绘图工作区 | `examples/electron/drawing-run.ts` | `DrawingSessionWorkspace`, `DrawingRun` | 会话固定一个 `contextPath` 入口，**每轮**新建独立 `.loom-drawing-*` 临时目录投放基线快照与本轮 `proposalPath`，轮次结束立即清理 |
| 正式双图持久化与图论复核 | `examples/electron/project-design.ts` | `ProjectDesignStore`, `goalProposalSchema` | 正式图存放于工具授权目录之外（如 `~/.loom/.../accounts/<sha256(userId)>/app-design.json`），校验 `assertProjectDesignIsolation` 不重叠 |
| 提交期实时校验与绘图态激活 | `examples/electron/drawing-result.ts` | `activatesDrawingRequest`, `validateDrawingSubmission`, `completeDrawingResult` | 接入 `SessionOptions.validateSubmittedResult`，工具调用期拦截错误并返回可执行自愈提示，终态原子落盘 |
| 模组目录校验与伪人工过滤 | `examples/electron/diagram-availability.ts`, `examples/electron/app-design.ts` | `readDiagramCatalog`, `validateCatalogDesign`, `parseAppDesign`, `orderWorkflowNodeIds` | 提交期校验真实模组技能、直接依赖、`gap.*` 叶子约束与伪人工技能拦截；读取期 `parseAppDesign` 保持历史图向后兼容 |
| ELK 双图布局与样式导出 | `examples/electron/diagram-renderer.tsx`, `examples/electron/diagram.css` | `layoutGraph`, `straightenWorkflowMicroJogs`, `portableReactFlow` | 首尾层独占、BFS+Kahn 环入口消歧、动态端口间距、主干微折角拉直、模组框分区、实色+渐变双背景提取 |
| 提问卡持久化与 `userId` 隔离 | `examples/electron/result-history.ts`, `examples/electron/question-tracker.ts`, `examples/electron/main.ts`, `examples/electron/renderer.js` | `ResultHistory`, `PendingQuestionTracker`, `ResolvedQuestionRecord`, `resolveQuestionCard` | 首个在途提交独占答案快照，同时写入活跃会话 `liveChat.history` 与按 `accountDirectoryName(userId)` 隔离的 `ResultHistory` 侧车文件 |
| 双场景提示词与绘图技能 | `examples/electron/scene-instructions.md`, `examples/electron/skills/app-diagram-authoring/` | `## assistant`, `## drawing`, `SKILL.md`, `references/authoring.md` | 保持 `assistant` 与 `drawing` 护栏对等，约束工具白名单、起止节点保护、物理作业域边界及「三不问、一合并」 |

---

## 3. 核心协议与信任边界实现规范

### 3.1 每轮独立绘图上下文（防跨轮路径与旧版本号复用）

1. 会话初始化时创建 `DrawingSessionWorkspace`，向 `SessionOptions.instructions` 注入固定入口：
   ```xml
   <host_drawing_context>
   {"contextPath":"/tmp/.../.loom-drawing-session-xxx/drawing-context.json"}
   </host_drawing_context>
   ```
   - `drawing` 场景：`workspaceRoot` 设为 `drawingWorkspace.directory`。
   - `assistant` 场景：`workspaceRoot` 为用户工作区，`outputDir` 设为 `drawingWorkspace.directory`。
2. **每一轮（Run）开始前**调用 `drawingWorkspace.start(projectDesign, catalog, previousSaveError)`，生成全新的轮次子目录 `.loom-drawing-<rand>/` 并覆写 `drawing-context.json`：
   ```json
   {
     "currentDesignPath": ".../.loom-drawing-abc/current-design.json",
     "proposalPath": ".../.loom-drawing-abc/goal-proposal.json",
     "baseRevision": "1",
     "catalogPath": ".../.loom-drawing-abc/cethik_skills_cascade.json",
     "authoringPath": ".../.loom-drawing-abc/authoring.md",
     "previousSaveError": undefined
   }
   ```
3. 提示词与宿主校验共同强制 Agent **每轮第一步先 `Read(contextPath)` 获取本轮最新路径与 `baseRevision`**。

### 3.2 目标变更提案（`goal-proposal.json`）单次消费与防极性反转对齐

宿主绝不信任模型聊天正文或 `submit_result` 自称的“用户已同意”，**只有通过 SDK `interaction.requested` -> 用户点击 -> `interaction.resolved ('responded')` 完成闭环的绑定选项**才能修改或删除既有 `goals`。

1. **时序与防 TOCTOU 单次消费**：
   - Agent 必须在调用 `AskUserQuestion` **之前**先将提案 `Write` 到本轮 `proposalPath`。
   - 宿主收到 `interaction.requested (kind: 'question')` 时，在 `captureQuestion` 内**立即读取并 `rmSync` 删除 `proposalPath`**。此后工作区即使再被写入同名文件，也绝不影响已展示给用户的 `BoundQuestion` 授权映射。
   - 若本轮 `proposalPath` 未找到，宿主可扫描同一 `.loom-drawing-session-*` 下的残留 `.loom-drawing-*` 目录并全部清理，但**严禁将上一轮残留目录中的 `goal-proposal.json`（即使 `baseRevision` 与本轮相同）跨轮代绑为本轮确认**；一旦发现残留提议文件，清理后必须在诊断中明确提示重新写入本轮 `proposalPath`。

2. **选项标签对齐算法的安全底线（严禁放宽）**：
   模型传入 `AskUserQuestion` 的按钮 `label` 有时比 `goal-proposal.json` 略短，或把括号说明拆进了 `description`。宿主 `alignProposalOptions` 必须严格遵守以下五条边界（参见 `examples/electron/drawing-run.ts`）：
   - **拒绝重复选项 `label`**：由于交互回执按 `label` 传递用户选中项，提问卡选项与提议选项的 `label`（含剥离纯 UI 尾注后的归一化标签）均必须互不相同；若出现同名按钮仅靠 `description` 区分，必须直接拒绝绑定并写入诊断，防止 `Map` 后项覆盖前项导致串绑。
   - **仅剥离纯 UI 尾注白名单**：只允许剥离末尾 `/\s*\((?:推荐|默认|选填|可选|建议|首选|recommended|default|optional)\)\s*$/i`，**严禁无条件剥离任意括号文本**（防止将 `改用 tb3（删除拍照目标）` 与 `改用 tb3（保留拍照目标）` 误判为同主干匹配）。
   - **支持 `label + description` 对称折叠**：允许 `proposal.label` 等于 `${asked.label}(${asked.description})`（或反向对称），因为 `description` 在前端内联可见。
   - **保留完整有序极性词序列**：缩写匹配前，按原文顺序提取全部极性词 `/不保留|保留|跳过|取消|移除|删除|去掉|省略|不|免|无|非|未/g` 并比对完整序列字符串（**严禁用 `Set` 去重**，防止将 `删除异常分支并删除归档目标` 的双 `"删除"` 坍缩为单 `"删除"` 后匹配 `删除异常分支`，隐瞒第二删除目标）。
   - **等量分句内连续子串匹配**：按标点与括号切分分句后，要求两侧分句数量相等，且每一分句满足**连续子串包含（`longer.includes(shorter)`）及长度比 `>= 0.5`**，加上双向唯一匹配校验，**严禁跨分句字符跳跃子序列匹配**（防止将 `删除人工复核，保留归档目标` 错拼匹配到 `删除归档目标`）。

3. **免重复提问的自愈错误提示（`describeGoalMismatch`）**：
   当 `submit_result` 触发 `需求目标 <id> 与本轮用户确认不一致` 时：
   - **情况 A（用户已通过提问卡确认过该目标，但模型拷贝 `after` 时有字面微差）**：错误提示直接附上已确认的精确 JSON（或提示直接删除该 `goalId`），明确声明 **“用户已确认该目标变更，请勿重复提问，直接采用已确认对象重新调用 submit_result”**。
   - **情况 B（尚未获得授权 / 先发卡后写文件）**：在错误原因中输出 `proposalDiagnostics`（例如指出 `goal-proposal.json` 在 `AskUserQuestion` 之后才写入），并给出二选一修复路径：
     1. 若本次局部改图（合并步骤、重命名、加回路等）仍满足原业务验收语义，**不要向用户发卡**，直接把 `goals` 中该条目恢复为基线原值并仅更新 `review`；
     2. 若用户确实要求删改既有目标，先写本轮 `proposalPath` 再调用 1 次单选 `AskUserQuestion`。

### 3.3 常驻助手（`assistant`）绘图态自动激活与权限/提交收口

在 `assistant` 场景下，模型在续轮局部改图或简单绘制时往往直接读取 `contextPath` 而不显式调用 `Skill(app-diagram-authoring)`。若仅靠 `context.skill_invoked` 置位 `drawingRequested`，会导致越界工具审批拦截失效与残缺提交静默丢图。

宿主必须在主进程事件流中通过 `activatesDrawingRequest` 统一置位（参见 `examples/electron/drawing-result.ts` 与 `main.ts`）：
1. 当收到 `context.skill_invoked (skill.name === 'app-diagram-authoring')`，**或**收到 `tool.started`（`Read` / `Write` / `Edit` 的 `input.file_path` 经 `resolve` + `realpathSync` 命中当前 `DrawingSessionWorkspace.directory`）时，立即将当前轮次 `drawingRequested = true` 置位（轮次结束时重置）。
2. `drawing` 场景或 `drawingRequested === true` 时：
   - **自动拒绝越界工具审批**：任何 `interaction.requested (kind: 'approval')`（如 `Bash` 或写正式目录）直接由主进程自动回复 `deny`，不弹窗打扰用户。
   - **严格校验 `submit_result`**：拦截空对象 `{}`、`filesCount > 0` 或 `data.kind !== 'app-design-result'`，返回完整格式示范供模型当轮自愈。
3. `assistant` 场景且 `drawingRequested === false`（普通非绘图问答轮次）时：
   - 显式携带非绘图 `data.kind`（如 `{ kind: 'inspection-report', workflow: 'daily' }`）或普通非绘图对象正常放行；
   - 仅当外层漏填 `kind` 但内部包含明确双图特征（如含 `baseRevision`、`workflow` + `systemDesign`、`goals` + `review` 或 `design.kind === 'app-design'`）时拦截提示补全 `kind: 'app-design-result'`。

---

## 4. 必经路径复核（`checkReviewEvidence`）与目录边界校验

### 4.1 分路等效必经（`mustVisit.nodeIds`）与边回溯演进

在 `project-design.ts` 中，`review[].mustVisit` 支持以下结构与演进规则：

```ts
type MustVisitRule = {
  nodeId?: string          // 单一必经任务节点（与 nodeIds 二选一或归并去重）
  nodeIds?: string[]       // 多分支等效必经任务集合，例如 ["archive", "review-and-archive"]
  afterEdgeIds?: string[]  // 适用分支出口 ID；传空数组 [] 时自动归一化为 undefined（全路径必经）
}
```

校验逻辑必须同时保证**局部重构不卡死**与**绕过路径不漏检**：
1. **仅限任务节点**：`visitIds` 中所有节点 `kind` 必须为 `'task'`。若模型误填 `'decision'` 节点，报错必须明确提示：“删除该目标 `review` 中的 `mustVisit` 字段，改用 `workflowNodeIds` 与 `workflowEdgeIds` 记录证据”。
2. **全路径支配免锁旧边**：若 `!canReachEndBypassing([start], targetSet)` 为真（从 `start` 到 `end` 的所有路径均已必经 `targetSet`，如多路删减为单路后），无需再强制锁死上一版已被删改的局部分支边 ID。
3. **节点删除与就地合并的有效入口回溯及落盘归一化**：
   - 当上一版 `previous.mustVisit.afterEdgeIds` 中的某条旧边源节点在当前版被删除（`!byNode.has(cursor)`），**或该源节点原本不在上一版必经集合中、本轮因步骤就地合并而新并入 `targetSet`（`targetSet.has(cursor) && !prevTargets.has(cursor)`）** 时，需沿上一版 `priorIncoming` 向上回溯该任务集合的全部有效上游分支入口边（`resolveEffectiveUpstreamEdges`）。
   - 若本轮 `afterEdgeIds` 改填上游分支出口，须覆盖全部回溯出的有效上游出口；若本轮 `afterEdgeIds` 仍保留了合并后节点自身的出边（`mergedInPlace` 为真），**可达性起点 `from` 绝不能从已在 `targetSet` 内的 `edge.source` 起算**（否则 `canReachEndBypassing` 会因起点已在 `blocked` 集中立即结束而漏检），必须从回溯出的全部原适用上游分支入口（`up.target`）起算，且无法确认原上游入口时直接报错拦截。
   - **先归一化适用范围再核对排除冲突与落盘**：回溯合并节点上游入口时，跳过上一版已明确列在 `previous.outsideScopeEdgeIds` 中的非适用分支（防止两条分支共用归档任务时将已排除的「参考材料」分支误写入 `afterEdgeIds`）；随后对归一化后的最终 `finalAfterEdgeIds` 再次核对 `outsideScopeEdgeIds` 互斥性、原适用范围连续性与可达必经性，最后将 `finalAfterEdgeIds` 去重落盘（若已全路径支配且无适用上游边则省略 `afterEdgeIds`），确保绝不保存自相矛盾的规则；对磁盘上已存在合并出边的旧存档（`prevTargets.has(old.source)` 且 `old.target` 在上一版可不经 `prevTargets` 直达终点），同样按历史合并出边回溯其非 `prevTargets` 上游入口。
4. **重试回路与自出边防逃逸**：
   - 首稿或原必经节点自身的重试出边一律取 `edge.target` 起算，防止 `attempt --(fail)--> check --(giveup)--> end` 逃逸路径被漏检。

### 4.2 起止节点保护、物理作业域边界与伪人工技能过滤

1. **开始与结束节点不可删除**：
   - `parseAppDesign` 强制校验业务流程图恰好包含 1 个 `start` 节点和 1 个 `end` 节点。
   - 提示词明确禁止在用户要求“删除开始/结束节点”时发提问卡询问“是否与相邻任务合并或用新节点替代”，也禁止改名伪装；必须 `0` 提问卡、`0` 改图直接用自然语言说明流程图必须保留起止节点。
2. **载具物理作业域越界 vs 软件/传感器技能缺失**：
   - 违背载具物理形态或清单 `module.description` 作业域的需求（如地面无人狗 `ugv`/`tb3` 空中飞行、无人机 `uav` 水下潜航）：**不建 `gap.*`、不发提问卡、不调 `submit_result`**，直接正文说明物理限制并建议清单内合适的载具模组。
   - 符合载具物理作业域但清单缺少软件或传感器技能（如 `tb3` 现场拍照、`uav` 红外测温）：保留流程任务并在 `systemDesign` 建立 `gap.<模组ID>.<短ID>` 节点（强制 `level: "basic"`、必填 `module` 与 `capabilityGap`、**严禁连出任何依赖出边**、`label` 不重复追加「（能力缺失）」后缀），关联目标复核为 `unmet`，不发卡反问“标缺失还是改人工”。
3. **伪人工技能精准过滤（`isFabricatedManualSkill`）**：
   - 在提交期 `validateCatalogDesign`（而非读取期 `parseAppDesign`，以兼容历史图查看）检查无 `module` 的 `systemDesign` 节点，严格区分**主动作的执行主体**与**被处理宾语中的人工动作/产出**：
     - 拦截 `id` 以 `human`/`manual` 开头、主语为人工/角色（如 `值班员人工复核`、`人工同步数据`）、被动主谓语为人工（如 `归档由值班员执行`、`巡检报告由值班员签发`）或串接独立人工后续步骤（含该人工动作自身的宾语带有 `的`，如 `自动推送告警后由值班员核对收到的通知`、`自动生成工单后由值班员签发处置报告`、`自动派单后人工复核结果`）的节点；
     - 当 `label` 以系统自动化主动作（如 `自动...`、`同步/推送/通知/查询/读取/汇总/归档/上传/导出...`）开头且宾语不是以连词直接后接人工执行者（防止将 `自动同步后勤台账`、`自动同步转运工单` 首字的 `后`、`转` 误判为连接词）时，不对定语内的动作枚举封闭动词表（确保 `自动同步由值班员补录的台账`、`自动归档由巡检员撰写的报告` 等开放定语动词均可通过），仅在能确定人工承担独立主动作或前一个自动动宾短语已完成后的后续步骤（如 `自动推送告警后由值班员核对收到的通知`、`归档由值班员执行`）时硬拒绝。

---

## 5. ELK 双图自动布局与导出样式规范

在前端渲染层（参见 `examples/electron/diagram-renderer.tsx`、`diagram.css`、`app-design.ts`）接入以下布局策略：

1. **首尾层极值独占与环入口同层排序**：
   - 业务流程图中为 `start` 节点设置 `'elk.layered.layering.layerConstraint': 'FIRST_SEPARATE'`，为 `end` 节点设置 `'LAST_SEPARATE'`，确保纵向图中开始恒在最顶层、结束恒在最底层，横向图中开始恒在最左层、结束恒在最右层。
   - 启用 `'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER'` 与 `'NODES_AND_EDGES'`，并通过 `orderWorkflowNodeIds` 预先排序节点：先计算从 `start` 出发的最短 BFS 距离，再用 Kahn 拓扑剥离无入度节点（使并行分支保持同层并排）；遇到循环无 `0` 入度节点时，取最小 BFS 距离候选集 `minDistSet`，**优先仅剥离在 `minDistSet` 内部入度为 `0` 的环入口节点**，`end` 节点固定排在末尾。
2. **动态端口间距与正交微折角拉直**：
   - 每个流程节点按每条入边/出边建立独立 `NORTH`/`SOUTH`（或 `WEST`/`EAST`）`FIXED_SIDE` 端口，根据节点宽度和单侧端口数动态收敛 `elk.spacing.portPort`，防止多分支汇合箭头重叠。
   - ELK 布局完成后对业务流程图执行 `straightenWorkflowMicroJogs`：当相邻节点在副轴偏差不超过阈值（纵向 `<= 34px`、横向 `<= 20px`）且存在双折点微小 Z 字横跳时，在保证两端节点圆角安全边距、同侧兄弟端口最小间距、无中间节点包围盒阻挡、无平行边走廊冲突的前提下，拉直为单一直线并同步居中边标签。
3. **系统概要图模组分组与三层分区**：
   - 按 `node.module ?? ''` 聚合为复合父节点（未绑定模组的软件技能归入同一个无标题虚线框），框内激活 `'elk.partitioning.activate': 'true'`，按 `skillLevels.indexOf(level)`（`business: 0`, `composite: 1`, `basic: 2`）严格分层。
4. **导出数据的渐变与实色背景保留**：
   - `diagram.css` 中对 `start`、`end`、`decision`、`business`、`composite` 及 `[data-status="missing"]` 节点必须**分开声明实色 `background-color` 与 `background-image: linear-gradient(...)`**（不要用 `background:` 简写重置 `background-color` 为透明），并在 `measureGraph` 中同时读取 `getComputedStyle(el)` 的 `backgroundColor` 与非 `'none'` 的 `backgroundImage` 写入导出 `nodeStyles`。

---

## 6. 提问卡 UI 留痕、会话恢复与 `userId` 多账号隔离

客户端不能在用户点击 `AskUserQuestion` 后直接 `card.remove()`，也不能只做当前 DOM 留痕而忽略会话重载与多用户切换。完整闭环需同时打通以下四处：

1. **内联描述与零 XSS 的 `.card-resolved` DOM 留痕（`renderer.js`）**：
   - 待答态：当任意选项含不同于 `label` 的 `description` 时，使用纵向列表在按钮旁内联渲染 `.question-option-desc`（同时保留 `goalChangeDetails` 折叠详情框）。
   - 已答态：收到 `respond` 成功回执或 `interaction.resolved ('responded')` 时，通过 `resolveQuestionCard` 用 `document.createElement` + `textContent`（选择器经 `CSS.escape`）原地替换为只读 `.card.card-resolved`，高亮 `✓` 已选项并灰显未选项与说明；`finishRespond` 在 `await respond()` 返回后必须先检查 `if (!card.isConnected) return`，防止跨会话迟到回执向新界面追加系统提示。
   - 结构化多选答案持久化、部分元数据补齐与 SDK `string[]` 兼容：提交提问卡回答时，既支持通过宿主 IPC 侧通道一并上报可选的 `selectedLabels: Record<string, string[]>` 与 `customAnswers: Record<string, string>`，也兼容调用方只传 `selectedLabels` 未传 `customAnswers` 或直接按 SDK `InteractionResponse` 契约传入 `string[]` 数组答案的场景（`PendingQuestionTracker` 与 `renderer.js` 均只移除已确认的选项前/后缀、原样保留剩余自定义文本内部的逗号与空格，避免把 `1,000` 改写为 `1, 000`）；恢复时优先使用结构化字段精确高亮已选按钮与自定义文本。
2. **活跃会话内存恢复、首个在途提交独占与在途重载防丢卡（`question-tracker.ts` & `main.ts`）**：
   - 主进程通过 `PendingQuestionTracker` 在 `interaction.requested` 缓存展示态问题（含绑定后的 `goalChangeDetails`）；在 `agent:respond` 中**由首个在途提交独占持有待保存的 `answers`、`selectedLabels` 与 `customAnswers`**（仅当该在途提交自身返回非 `applied` 状态或抛错时释放，防止在途重载后二次提交返回 `duplicate` 却覆盖了模型实际收到的首次答案）；渲染层收到 `receipt.status === 'duplicate'` 时同样不得将后一次未生效的 `payload.answers` 写入卡片，而是同步主进程权威 `resolvedQuestion`。
   - 待 `interaction.resolved ('responded')` 到达时向 `liveChat.history` 写入 `resolvedQuestion` 记录，**并随 `interaction.resolved` 事件将 `resolvedQuestion` 一并广播给渲染层**（确保提交答案期间重载窗口、新窗口尚无本地 `submittedAnswers` 时仍能将待答卡原地转为 `.card-resolved` 而不被误删）。
   - 渲染层 `restoreLiveSession` 遍历 `history` 时渲染 `item.resolvedQuestion`，保证**窗口刷新、预览其他历史会话后点“回到当前会话”、或切到其他 `userId` 后再切回**时，已答提问卡原位保留。
3. **跨重启磁盘持久化与 `userId` SHA-256 隔离（`result-history.ts`）**：
   - 在宿主侧车存储 `ResultHistory`（路径结构：`<root>/<userId === undefined ? 'default' : sha256(userId)>/<sha256(sessionId)>/<sha256(runId)>.json`，磁盘绝不出现明文 `userId`）中扩展 `resolvedQuestions: ResolvedQuestionRecord[]` 字段。
   - **同轮增量合并**：`ResultHistory.save` 先读取同 `runId` 已有侧车文件，按 `interactionId` 幂等合并 `resolvedQuestions`，与同轮结束时保存的平铺 `StoredDiagram` 或 `{ hostActions }` 共存，互不覆盖，且兼容读取历史旧格式单图文件。
   - **取消轮次回读**：`ResultHistory.withResults` 对 `turn.status !== 'completed'`（如用户点“取消本次变更”或中断运行）的轮次仍挂载 `resolvedQuestions`，但仅对 `completed` 轮次挂载 `diagram` / `hostActions`。
   - **时间序穿插与同步删除**：在 `historyRecords`（续聊恢复）与 `createTurnElements`（历史预览 / 向前分页加载）中，按 `resolvedQuestion.timestamp` 将问答卡插在 `user` 消息与答后 `assistant` 回复/双图卡之间；调用 `deletePersistedSession({ sessionId, userId })` 时同步调用 `resultHistory.delete(sessionId, userId)`。
4. **切换 `userId` 即时清理（`renderer.js` `selectAccount`）**：
   - 切换账户下拉框时，必须在渲染空状态前调用 `clearMessages()`，立即清空上一账户的 `pendingQuestionRecords`、`messageNodes`、`toolCards` 及思考耗时定时器。

---

## 7. 下游 Agent 接入自检与验证门禁（Verification Checklist）

下游 Agent 完成代码移植后，必须逐项通过以下验证方可声明接入完成：

- [ ] **提案极性、同名选项与跨轮隔离测试**：构造括号极性相反（`（删除拍照目标）` vs `（保留拍照目标）`）、跨分句隐瞒第二删除项（`删除异常分支并删除归档目标` vs `删除异常分支`）、跨分句错拼（`删除人工复核，保留归档目标` vs `删除归档目标`）、同名选项仅靠 `description` 区分、以及写到上一轮失效路径的同 `baseRevision` 提案五组输入，断言 `captureQuestion` 均拒绝绑定 `goalChangeDetails`（参照 `tests/unit/electronProjectDesign.test.ts`）。
- [ ] **必经路径演进与防绕过测试**：验证 `mustVisit.nodeIds` 分路等效必经、删除中间节点与就地合并节点的有效入口回溯（含保留合并节点自身出边时将原适用分支直连 `end` 仍被拦截）、多入边合并分支防漏检，以及重试回路 `attempt -> check -> end` 逃逸路径仍被拦截。
- [ ] **常驻助手免 `Skill` 绘图收口测试**：断言 `assistant` 场景仅调用 `Read(contextPath)` 未调 `Skill` 时即自动置位 `drawingRequested = true`，拦截 `{}` 与 `files` 提交并自动拒绝额外审批；未触碰绘图目录时正常放行带显式非绘图 `kind` 的 `submit_result`。
- [ ] **伪人工技能与平台软件技能边界测试**：断言无 `module` 的 `human-record`、`值班员人工复核`、`人工同步数据`、`自动派单后人工复核结果` 被拒绝，而 `自动同步人工复核结果`、`查询人工巡检记录`、`推送告警给值班员`、`自动派单至值守员` 及纯软件双图正常通过（参照 `tests/unit/electronDiagramCatalog.test.ts`）。
- [ ] **提问卡同轮并存、在途重载与结构化多选恢复测试**：断言同一 `runId` 先存 `resolvedQuestion` 后存 `StoredDiagram` 两者并存、多选 `selectedLabels`/`customAnswers` 在存在同名组合项（`短信, 邮件`）时精确高亮、提交期间重载窗口收到 `interaction.resolved` 不丢卡、不同 `userId` 与 `default` 空间互不可见且磁盘无明文 `userId`（参照 `tests/unit/electronResultHistory.test.ts` 与 `diagram-smoke.ts`）。
- [ ] **真机几何、导出底色与跨重启恢复冒烟**：运行客户端无头/离屏 Electron 冒烟（参照 `npm --prefix examples/electron run start:smoke:diagram` 与 `npm --prefix examples/electron run start:smoke`），确认循环图 `start`/`end` 极值位置、主干无微折角、导出 React Flow 节点 `backgroundColor`/`backgroundImage` 非透明、以及重载/切号/续聊后 `.card-resolved` 完整还原。
