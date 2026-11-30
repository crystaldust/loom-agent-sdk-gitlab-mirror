# Loom Agent SDK 受控 Skill 能力设计说明

- 日期：2026-11-19
- 状态：已实现（已通过本机全量单测、Runtime Bun 事件校验测试、真实二进制 E2E 及 0.3.0 三平台交付构建验证）
- 基线版本：`@loom/agent-sdk` v0.2.0（`main` `8df0a7a`）

## 1. 目标与边界

本文记录首版受控技能设计。当前文件工具在宿主配置的技能目录内免审批读写，技能加载规则见[工具权限矩阵](../integration/06-tools-and-permissions.md#2-默认权限决策矩阵)。

为 `@loom/agent-sdk` 增加精简、可控、fail-closed 的本地 Skill 能力，满足 Electron 桌面端与 Node.js 宿主的典型需求：

1. 宿主通过 `SessionOptions.skillsDirs` 显式挂载一个或多个本地只读 Skill 目录（例如业务自定义技能目录 + 应用内置技能目录）。
2. 采用「轻量索引 + 按需加载正文（Progressive Disclosure）」机制：每轮仅将技能摘要索引注入系统提示词，命中后由受控 `Skill` 工具按需读取 `SKILL.md` 正文，避免把全部技能全文堆入首轮上下文。
3. 同时支持**模型按需触发**与**宿主/用户显式触发**（`send` / `run` 携带 `skill`），并导出免 Runtime 的只读枚举接口 `listSkills({ skillsDirs })` 供宿主 UI 展示技能列表或 `/` 补全菜单。
4. 与既有 `domainKnowledgeDir` 完全正交：行业资料承载「领域事实与规范字典」，Skill 承载「可复用工作流与任务规程」，二者可独立或组合启用。

非目标与保持不变项：

- 不隐式扫描 `~/.loom/skills`、`~/.claude/skills`、`~/.agents/skills`、工作区向上父目录或内置 CLI bundled skills。
- 不支持 MCP 远端技能、在线市场拉取、插件系统或自定义 JS 工具注入。
- 不支持 `SKILL.md` 内联 `!` shell 宏展开、`hooks`、`allowed-tools` 自动提权、`model`/`effort` 覆写及 `context: fork` 子代理派生；技能附带脚本如需运行，模型仍须显式通过受控 `Bash` 工具执行并遵守会话 `permissionMode` 审批（Windows 下 `Bash` 保持禁用）。
- 未配置 `skillsDirs` 时，工具白名单维持原有 8 工具、事件流与协议行为保持 100% 向后兼容。

## 2. 架构选型

对比两条实现路径：

| 方案 | 实现方式 | 边界与维护成本 | 结论 |
|---|---|---|---|
| 方案 A：复用原生 SkillTool 并黑名单裁剪 | 放开原生 Skill 工具并在 SkillTool、loadSkillsDir、processSlashCommand 中逐处拦截 | 原生路径耦合全局 memoize 缓存、内联 shell 执行、alwaysAllowRules 提权、fork 子代理、插件与遥测，存在 fail-open 漏拦风险 | 不采用 |
| 方案 B：Direct-Provider 专用受控 Skill 子系统 | 共享单一安全扫描与白名单 frontmatter 解析器，配独立 SdkSkillTool 与只读权限守卫 | 天然 fail-closed，与 domainKnowledge 同构，状态严格归属单会话线程，零全局缓存污染且满足品牌洁净门禁 | 采用 |

## 3. 整体架构与执行流

```mermaid
flowchart TB
  subgraph Host["宿主主进程 (Electron Main / Node.js)"]
    UI["宿主 IPC / UI 技能菜单"]
    ListAPI["listSkills({ skillsDirs }) 免 Runtime 只读枚举"]
    Owner["SessionOwner (配置校验 / 事件归一化 / RunResult)"]
    UI -->|"拉取可用技能"| ListAPI
    UI <-->|"SessionOptions.skillsDirs + send/run({ text, skill? })"| Owner
  end

  subgraph Runtime["独占子进程 (loom-runtime)"]
    RPC["directProviderRpc (双层校验与 realpath 钉扎)"]
    Scanner["共享安全扫描器 (每轮重扫 + 预算截断 + O_NOFOLLOW 读盘)"]
    SkillTool["受控 SdkSkillTool (name='Skill', 只读免审批)"]
    FSGuard["filesystem.ts (skillsDirs 只读放行 / 写操作拒绝)"]
    Loop["模型工具循环 (Anthropic Messages HTTP/SSE)"]
    RPC --> Scanner
    Scanner -->|"appendSystemPrompt 注入轻量索引 + 显式技能注入当轮上下文"| Loop
    Loop <-->|"调用 Skill(skill, args?)"| SkillTool
    SkillTool --> Scanner
    Loop <-->|"按需 Read / Glob / Grep 查阅 references"| FSGuard
  end

  ListAPI -.->|"同一份扫描与校验逻辑"| Disk["本地 skillsDirs (只读)"]
  Owner <-->|"NDJSON JSON-RPC v1"| RPC
  Scanner -.->|"O_RDONLY | O_NOFOLLOW + realpath 守卫"| Disk
  FSGuard -.->|"允许 Read/Glob/Grep，拒绝 Edit/Write"| Disk
```

## 4. 公开 API 与契约

### 4.1 技能目录与 `SKILL.md` 规范

目录结构采用 `<skillsDir>/<skill-name>/SKILL.md`，同级可附带只读 `references/`、`assets/`、`scripts/` 子目录。

Frontmatter 采用严格白名单解析：

| 字段 | 类型与约束 | 行为 |
|---|---|---|
| name | 可选字符串，匹配小写标识正则 | 缺省取目录名；格式非法时跳过该技能并记 invalid_skill 告警 |
| description | 推荐字符串 | 用于索引展示与模型匹配；缺省提取正文首段非空文本，仍为空则跳过并记 invalid_skill |
| when_to_use / whenToUse | 可选字符串 | 追加到索引描述提高模型触发准确度 |
| argument-hint / argumentHint | 可选字符串 | 透出到 SkillSummary 供宿主 UI 提示参数格式 |
| version | 可选字符串 | 纯展示元数据，透出到 SkillSummary |
| disable-model-invocation / disableModelInvocation | 可选布尔（默认 false） | 为 true 时不进入模型自动索引且拒绝模型主动调用 Skill 工具，仅允许宿主显式触发 |
| user-invocable / userInvocable | 可选布尔（默认 true） | 供宿主 UI 决定是否展示在用户斜杠菜单中 |
| allowed-tools / hooks / model / effort / context / agent / shell | 禁止生效 | 显式忽略并记录 unsupported_frontmatter 告警，绝不提权、切换模型或执行命令 |

正文占位符仅做纯文本替换：`${LOOM_SKILL_DIR}`（替换为该技能目录绝对路径，Windows 规范化为 `/`）与 `$ARGUMENTS`（传入参数替换；若未出现 `$ARGUMENTS` 且传入了 `args`，在正文末尾追加 `Arguments: <args>`）。检测到 `!` 内联 shell 语法时绝不执行，仅保留原文并记录 `inline_shell_disabled` 告警。

多目录优先级：`skillsDirs` 按传入数组顺序扫描，**先声明优先**；被覆盖的同名技能记录 `duplicate_skill` 告警。

### 4.2 公共 TypeScript 接口

- `AgentErrorCode` 新增 `'skills_unavailable'`。
- `SessionOptions` 新增可选 `skillsDirs?: string[]`（创建期固定，不可运行期热改；若显式传入空数组或非法项，抛出 `invalid_config`；目录不存在、非目录、不可读或命中 Windows 非法链接时抛出 `skills_unavailable`）。
- `send` 与 `run` 入参升级为向后兼容的 `RunInput`：
  ```ts
  export interface SkillInvocationInput {
    name: string
    args?: string
  }

  export interface RunInput {
    text: string
    skill?: string | SkillInvocationInput
  }
  ```
- 新增导出类型 `SkillWarning`、`SkillSummary`、`SkillsStatus`、`InvokedSkillRef`。
- 根入口新增免 Runtime 枚举函数 `listSkills(options: { skillsDirs: string[] }): Promise<SkillsStatus>`，与 Runtime 共用同一份 `src/skillsStore.ts` 扫描与校验逻辑。
- 新增 `AgentEvent` 变体 `context.skills`（每轮模型请求前发出）；`SessionState` 新增 `skills?: SkillsStatus`，`SessionState.activeRun` 与 `RunResult` 均新增 `invokedSkills: InvokedSkillRef[]`。

### 4.3 显式触发与持久化洁净性

- 宿主调用 `send({ text, skill })` 或 `run({ text, skill })`：
  - 未配置 `skillsDirs` 或 `skill` 名称非法时，在入口同步拒绝并抛出 `AgentSdkError('invalid_config', ...)`。
  - 配置了 `skillsDirs` 但本轮重扫未找到目标技能时，Runtime 发出 `context.skills` 后不请求模型，直接以 `skills_unavailable` 失败结束本轮（fail-closed，不静默降级为普通对话）。
  - 命中时，Runtime 在 `beginTurnPersistence`（落盘干净用户 `text`）之后读取目标 `SKILL.md` 并作为当轮上下文前缀注入模型请求，同时记录 `invokedSkills`（`trigger: 'explicit'`），确保持久化历史 `getSessionMessages()` 不混入内部技能 XML 包装。
- 轻量技能索引 `<available_skills>` 写入本轮 `appendSystemPrompt`，避免跨多轮在用户消息里重复堆叠，并在上下文压缩后自动保留。

## 5. 协议、权限与预算边界

1. **协议约束**：
   - `KNOWN_SERVER_CAPABILITIES` 与 `src/protocol/v1.ts` 新增能力位 `sdk-skills-v1`；当配置 `skillsDirs` 时 SDK 强制校验 Runtime 支持该能力。
   - `ThreadStartParamsSchema` 新增 `skillsDirs?: string[]`，`superRefine` 校验 `'Skill'` 仅在配置了非空 `skillsDirs` 时出现在 `allowedTools` 中。
   - `TurnSendParamsSchema` 新增可选 `skill?: string` 与 `skillArgs?: string`（`skillArgs` 仅允许与 `skill` 同传）。
   - 新增内部服务端通知帧 `skills_status` 与 `skill_invoked`，纳入 `appServerEventValidation.ts` 必填字段守护。
2. **权限与安全底线**：
   - `filesystem.ts` 新增 `checkSkillsAccess(path, pathsToCheck, write)`：对所有 `skillsDirs` 放行 `Read` / `Glob` / `Grep`（校验字面路径与 `realpath` 均在目录内且未落入受保护 `~/.loom` 根路径），对 `Edit` / `Write` 强制返回 `deny`。
   - 扫描和打开 `SKILL.md` 使用 `lstatSync` + `realpathSync` + `openSync(..., O_RDONLY | O_NOFOLLOW)` + `fstatSync`，跳过外部符号链接（Windows 跳过全部符号链接）与受保护 `~/.loom` 路径。
   - 运行期重扫若任一已配置的 `skillsDir` 根目录失效、不可读或 `realpath` 漂移，立即发出 `context.skills(error)` 并以 `skills_unavailable` 中止本轮。
   - 受控 `SdkSkillTool`（`name: 'Skill'`）标记为只读免审批，调用时重新通过 `O_NOFOLLOW` 安全读盘，仅允许调用当前索引中未设置 `disableModelInvocation: true` 的技能。
3. **资源预算**：
   - 最多配置 16 个 `skillsDirs`；最多收录 200 个有效技能（单目录最多遍历 500 项）；单条索引描述上限 250 字符；注入系统提示词的索引总大小上限 8 KiB（UTF-8 边界安全截断）；单次加载 `SKILL.md` 正文上限 32 KiB（超限安全截断并提示模型用 `Read` 分段阅读）。

## 6. 实施切片与验收标准

实施顺序：
1. 共享扫描与解析模块 `src/skillsStore.ts`（含 YAML frontmatter 白名单解析、安全扫描、预算截断、安全读盘与纯文本占位符替换）。
2. SDK 公共类型、错误映射与协议：`src/types.ts`、`src/errors.ts`、`src/protocol/v1.ts`、`runtime/packages/loom-host-protocol`。
3. Runtime 接线：`directProviderRpc.ts`、`directProviderState.ts`、`filesystem.ts`、`SdkSkillTool.ts`、`appServerEventValidation.ts`、`appServerTurnRunner.ts`、`appServerDaemon.ts`。
4. SDK 会话层与公开导出：`src/appServerClient.ts`、`src/sessionOwner.ts`、`src/index.ts`。
5. 单元测试、真实 Runtime + 可控 HTTP/SSE E2E 集成测试、接入文档更新（含交付门禁）与 `0.3.0` 交付打包验证。

验收标准：
- `npm run typecheck` 通过。
- 单元测试覆盖 frontmatter 白名单、高危字段拦截、`!cmd` 禁执行、多目录覆盖顺序、预算截断、符号链接越界与 `~/.loom` 保护、`listSkills`、Windows 路径守卫及 `RunInput` 校验。
- 真实 Runtime + 可控 HTTP/SSE 集成测试覆盖：未配置 `skillsDirs` 保持 8 工具零回归；模型自动调用 `Skill` 工具并记录 `RunResult.invokedSkills`；显式 `send({ text, skill })` 触发与缺失技能 fail-closed；`disableModelInvocation: true` 仅允许显式触发；技能附带 `references/` 只读 `Read` 放行且 `Write`/`Edit` 被拒绝；运行期删除 `skillsDir` 触发 `skills_unavailable`。
- `npm run pack:delivery -- --bump minor`（升级至 `0.3.0`）及全量 `npm test` 通过。
