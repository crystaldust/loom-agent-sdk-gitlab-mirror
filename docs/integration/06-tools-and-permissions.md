# 06. 内置工具参考与权限安全模型

本章详解 `@loom/agent-sdk` 的工具白名单、默认权限策略、路径越界与平台安全防御规则，以及 8 个基础内置工具与按需受控 `Skill` 工具的精确输入输出结构。

## 1. 工具白名单与能力收口原则

为确保桌面宿主环境下的行为可控且可审计，SDK 在启动与 `thread/start` 阶段强制执行严格工具白名单：

- **固定启用的 8 个基础内置工具**：`Read`、`Glob`、`Grep`、`Edit`、`Write`、`Bash`、`AskUserQuestion`、`submit_result`。
- **按配置启用的受控 `Skill` 工具**：仅当 `SessionOptions.skillsDirs` 配置了非空本地只读技能目录时，Runtime 额外开放受控 `Skill` 工具（只读加载授权目录内 `<skill-name>/SKILL.md` 正文，单次上限 32 KiB，跳过 `disable-model-invocation: true` 技能；严格忽略 `allowed-tools`、`hooks`、`model`、`effort`、`context`、`agent`、`shell` 等越权 frontmatter，禁止内联 `!` shell 宏展开）。未配置 `skillsDirs` 时不开放该工具。
- **平台临时限制**：在 **Windows (`win32-x64`)** 上，`Bash` 工具当前会被 Runtime 自动从工具池移除，直到能完全验证命令后代进程在壳退出后的可靠回收。其余工具正常可用。
- **彻底禁用的能力（fail-closed）**：
  - 子代理与团队编排工具（`Agent`、`SendMessage`、`TaskOutput`、`TaskStop`、`TodoWrite`）
  - 联网与外延工具（`WebFetch`、`WebSearch`、`NotebookEdit`、计划模式切换工具，以及未配置 `skillsDirs` 时的 `Skill`）
  - 后台命令能力：`LOOM_DISABLE_BACKGROUND_TASKS=1` 会从 `Bash` schema 中剔除 `run_in_background` 参数，并禁用超时自动转后台
  - 用户环境配置注入：彻底忽略工作区与用户目录中的 `.loom/settings.json`、hooks、MCP 服务器、自定义插件与个人斜杠命令，**任何外部配置文件都无法给该 SDK 增加权限**；SDK 也不提供永久放行规则编辑接口，仅支持在创建会话时通过 `SessionOptions.permissionMode` 显式配置 `'default'` 或 `'bypassPermissions'`。

## 2. 默认权限决策矩阵

| 工具与目标位置 | 默认权限行为 | 底层安全校验机制 |
|---|---|---|
| workspaceRoot 或 outputDir 内的 Read / Glob / Grep / Edit / Write | 自动允许（受保护路径除外） | 字面路径与 realpath 均须落在允许根目录内；防止经符号链接逃逸 |
| workspaceRoot 或 outputDir 内的受保护路径写入 | 触发一次性审批（waiting_approval） | 检查危险目录与危险文件列表（详见第 3 节），防止通过修改配置实现代码执行或提权 |
| domainKnowledgeDir 内的 Read / Glob / Grep | 自动只读允许（受保护 SDK 子树除外） | 字面路径与 realpath 均须位于 realpath(domainKnowledgeDir) 内；命中指向目录外的符号链接直接拒绝（deny）；若误将 domainKnowledgeDir 设为 ~/.loom 等包含 SDK 目录的父路径，SDK 受保护路径拦截优先于本规则 |
| domainKnowledgeDir 内的 Edit / Write | 直接拒绝（deny） | 严格只读守卫优先于所有规则；即使用户愿意批准也绝不触发审批弹窗，不可覆盖 |
| skillsDirs 内的 Read / Glob / Grep 与 Skill 工具 | 自动只读允许（受保护 SDK 子树除外） | 仅放行显式配置的 skillsDirs 内部只读访问与 SKILL.md 加载（O_NOFOLLOW + realpath 防逃逸）；不隐式读取 ~/.loom/skills |
| skillsDirs 内的 Edit / Write | 直接拒绝（deny） | 严格只读守卫优先于 bypassPermissions 与所有规则，禁止模型篡改技能文件 |
| 当前会话外置产物（tool-results 与 user-inputs） | 仅当前会话的对应子目录允许 Read，禁止 Edit/Write 与 Glob/Grep 枚举 | 优先级高于工作区与行业资料规则；涵盖持久化 artifacts/<sessionId>/ 与 disabled 模式 tmp/thread-<sessionId>.artifacts/；禁止子目录自身为符号链接或内部逃逸 |
| 其余受保护 SDK 根目录（~/.loom/agent-sdk 与 ~/.loom/projects/agent-sdk） | 所有读写、提交（submit_result）一律拒绝；Glob/Grep 静默剔除 | 覆盖默认空间与所有 users/<accountKey>/ 子树；若在父目录如 ~ 执行 Glob/Grep，受保护子树会被静默排除过滤（可能返回空结果） |
| 允许根目录之外的文件读取、搜索或写入 | default 下触发一次性审批（waiting_approval）；bypassPermissions 下免审放行 | 包括读取/写入 workspaceRoot、outputDir、domainKnowledgeDir、skillsDirs 之外的文件（~/.loom 内部受保护状态与 Windows 非法路径仍硬拒绝）；default 下拒绝后不执行 |
| Glob 的 pattern 解析目录在允许目录外 | default 下触发一次性审批（waiting_approval）；bypassPermissions 下免审放行 | 例如 pattern 传入允许根目录以外的绝对路径匹配时，按实际解析目录判定越界；~/.loom 受保护目录仍硬拒绝 |
| Bash（包含 ls / pwd / cat 等只读命令） | default 下每次强制单次审批（waiting_approval）；bypassPermissions 下免审直接执行（命中 safetyCheck 仍审批） | 绕过内置只读命令免审批列表；default 下每次执行均需用户单次确认；Windows 下固定禁用 Bash |
| AskUserQuestion | 触发交互提问（waiting_input） | 通过 interaction.requested 交给宿主 UI 收集答案 |
| submit_result | 自动执行并内部校验 | 校验 JSON 可序列化与文件在允许目录内存在，无磁盘写入副作用 |

> 关于 Bash 安全边界的严肃声明：
> 一旦宿主用户对某次 `Bash` 审批返回 `allow`（或会话启用了 `bypassPermissions` 免审批模式），Runtime 会在本机操作系统直接执行该 shell 命令（**不提供操作系统级容器或虚拟沙箱隔离**）。行业目录对 `Read`/`Edit`/`Write` 工具的只读守卫**不能**隔离已执行的 `Bash` 子进程自身的系统调用。因此，在 `default` 模式下宿主 UI 应醒目展示 `input.command`；**仅在宿主运行环境自身受控或处于容器隔离内时，才建议开启 `bypassPermissions`**。

### 2.1 `permissionMode`：`default` 与 `bypassPermissions` 边界说明

- **默认模式（`'default'`）**：`workspaceRoot` 与 `outputDir` 内的常规文件读写自动放行；目录外读写、受保护敏感路径以及所有前台 `Bash` 命令每次均触发 `waiting_approval` 一次性审批。
- **免审批模式（`'bypassPermissions'`）**：创建会话时传入 `permissionMode: 'bypassPermissions'` 后，结构化文件工具（`Read` / `Write` / `Edit` / `Glob` / `Grep`）在工作区及目录外的常规访问，以及前台 `Bash` 命令（Windows 下 `Bash` 仍固定禁用）将跳过宿主审批直接执行。
- **免审批模式下仍保持的安全机制与边界**：
  1. 结构化文件工具 `domainKnowledgeDir` 与 `skillsDirs` 严格只读：`Read` / `Glob` / `Grep` / `Edit` / `Write` 层面继续直接拒绝（`deny`）目录内写入与目录外符号链接逃逸；注意 `Bash` 作为操作系统子进程 shell 不受文件工具层该路径守卫拦截。
  2. 结构化文件工具 `~/.loom` 内部状态硬拒绝：`Read` / `Glob` / `Grep` / `Edit` / `Write` 继续直接拒绝（`deny`）对 `~/.loom/agent-sdk`、`~/.loom/projects/agent-sdk` 及各账户隔离存档/锁/未放行临时目录的读写，仅允许读取本会话合法的 `artifacts/tool-results` 与 `user-inputs`（`Bash` 子进程不受此路径钩子逐条拦截）。
  3. `safetyCheck` 敏感路径：`Edit` / `Write` 及可静态解析路径的常规 `Bash` 写操作在命中 `.git/`、`.vscode/`、`.idea/`、`.loom/`、`.claude/settings*.json`、`.gitconfig`、`.bashrc` 等高危路径时仍强制触发一次性审批（`bypass-immune`）；若 `Bash` 含变量展开（`$VAR`）、命令替换或 `eval` 等不可静态解析语法，免审批模式下同样跳过审批直接执行。
  4. 用户提问交互：`AskUserQuestion` 继续正常挂起并推送 `interaction.requested` (`kind: 'question'`)。
  5. POSIX `root` 安全降级：当进程以 `uid === 0` 运行且未显式标记 `IS_SANDBOX=1` 时，Runtime 按 `fail-closed` 自动将该会话降级为 `'default'`，`session.getState().permissionMode` 同步反映 `'default'`，并在 `session.state` (`ready`) 之后发出一条 `diagnostic` (`level: 'warn'`) 告警。
  6. 固定边界不变：会话创建后不支持通过私有 RPC 在运行期热切换 `permissionMode`，也不支持永久放行规则编辑（`allow-always`）或自定义工具注入。

## 3. 路径安全与受保护文件明细

### 3.1 禁止自动写入的危险目录与文件

即使目标路径位于 `workspaceRoot` 或 `outputDir` 内，一旦涉及以下目录或文件（大小写不敏感匹配），`Edit` / `Write` 不会自动放行，而是转为需要显式审批（或对 `domainKnowledgeDir` 直接拒绝）：

- **受保护目录与配置路径**：`.git`、`.vscode`、`.idea`、`.loom`（豁免外层 `.loom/worktrees` 托管工作树本身）、以及 `.claude/settings.json` 与 `.claude/settings.local.json`
- **受保护文件**：`.gitconfig`、`.gitmodules`、`.bashrc`、`.bash_profile`、`.zshrc`、`.zprofile`、`.profile`、`.ripgreprc`、`.mcp.json`、`.loom.json`

### 3.2 POSIX 与 Windows 专项防御

- **POSIX 符号链接逃逸拦截**：所有文件读写与 `submit_result` 均同时校验「未解析的字面路径」和「`realpathSync` 解析后的真实物理路径」。即使符号链接文件本身放在 `workspaceRoot/link.md`、`domainKnowledgeDir/doc.md` 或 `skillsDirs` 内，只要指向允许目录外，就会触发越界审批或直接拒绝；此外技能目录中的 `SKILL.md` 禁止为符号链接或非普通文件（如 FIFO/目录），并以 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 非阻塞打开防止 TOCTOU 阻塞，伴随文件同样校验 `realpath` 留在所属 `skillsDir` 内。
- **Windows 本地路径硬拒绝（`deny`）**：在 `win32` 环境下，文件工具直接拒绝以下高风险路径：
  - UNC 网络路径与设备命名空间路径（如 `\\server\share`、`//server/share`、`\\?\...`、`\\.\...`）
  - NTFS 备用数据流（包含非盘符冒号 `:`）与尾部带点或空格路径（含 `...` 等连续点路径段）
  - DOS 保留设备名（`CON`、`CONIN$`、`CONOUT$`、`PRN`、`AUX`、`NUL`、`COM1-9`、`LPT1-9` 及其上标/带扩展名变体）
  - 经过任何符号链接（symlink）或目录联接点（junction）的路径（逐级 `lstatSync` 检测）
- **Windows 可疑路径强制人工审批（`waiting_approval`）**：`8.3` 短文件名（匹配 `~数字`）会触发人工审批确认（与第 09 章 Q8 一致）。

## 4. 内置工具 Schema 与可见输出边界

> 关键说明：宿主在 `AgentEvent`（`tool.started.input` / `interaction.requested.interaction.input`）中能拿到工具**完整入参**，而在 `tool.completed` 中**只能拿到截断至前 1000 字符的纯文本 `outputPreview`**。各工具在 Runtime 内部使用的结构化结果对象（例如 `Edit.structuredPatch`、`Write.originalFile`、`Read` 的 `text`/`image` 对象）**不会**通过事件流透出给宿主；前端如需展示 diff 预览，应直接基于 `input.old_string` / `input.new_string` / `input.content` 自行计算。

### 4.1 `Read` — 读取文件、图像、PDF 与 Notebook

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| file_path | string | 是 | 要读取文件的绝对路径 |
| offset | number | 否 | 起始行号（1-based 正整数，默认 1；传入 0 等价于 1），大文件分段读取 |
| limit | number | 否 | 读取行数（> 0 的整数），配合 offset 使用 |
| pages | string | 否 | 仅对 PDF 生效的页码范围（例如 "1-5"、"3"、"10-20"） |

- **默认读取上限**：未传 `limit` 时整体文件大小限制为 `256 KiB`（`262,144 B`），单次返回内容限制为 `25,000` tokens；显式传入 `limit` 分段读取时跳过整体字节数检查，仅校验单次返回不超过 `25,000` tokens。
- **典型 `tool.started.input`**：`{ "file_path": "/workspace/src/main.ts", "offset": 1, "limit": 120 }`
- **Runtime 内部结构（不透出事件流）**：内部区分 `text`、`image`、`notebook`、`pdf`、`parts` 与 `file_unchanged`；宿主在 `tool.completed.outputPreview` 只会收到截取的纯文本预览。

### 4.2 `Glob` — 按文件名通配符检索文件

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| pattern | string | 是 | Glob 文件通配模式（如匹配 TypeScript 或 Markdown 文件的模式） |
| path | string | 否 | 搜索起始目录；省略时使用当前工作目录 workspaceRoot |

- **典型 `tool.started.input`**：`{ "pattern": "**/*.ts", "path": "/workspace/src" }`
- **返回上限**：最多返回 **100 个**匹配文件，超出时内部标记 `truncated: true`。
- **目录与权限**：搜索前先根据 `path` 与 `pattern` 推导有效目录并走只读权限检查；越界则触发审批或对行业资料逃逸链接拒绝。

### 4.3 `Grep` — 基于同级 `rg` 的正则内容检索

依赖 Runtime 同级目录下静态 `rg`（带 `--no-config` 隔离用户配置文件），默认单次检索超时 `20 秒`（WSL 下 `60 秒`），输出缓冲区上限 `20 MB`。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| pattern | string | 是 | 正则表达式检索模式 |
| path | string | 否 | 待搜索的文件或目录，默认 workspaceRoot |
| glob | string | 否 | 文件过滤通配模式，透传给 rg --glob 参数（见下方示例） |
| output_mode | string | 否 | 可选值：content（匹配行内容）、files_with_matches（文件路径，默认）、count（匹配计数） |
| -B | number | 否 | 匹配行前上下文行数（仅 content 模式生效） |
| -A | number | 否 | 匹配行后上下文行数（仅 content 模式生效） |
| -C | number | 否 | context 的别名，前后对称上下文行数 |
| context | number | 否 | 前后对称上下文行数（仅 content 模式生效） |
| -n | boolean | 否 | content 模式下是否显示行号，默认 true |
| -i | boolean | 否 | 忽略大小写匹配（rg -i） |
| type | string | 否 | 语言文件类型过滤（如 js、py、rust、go） |
| head_limit | number | 否 | 限制返回前 N 行或条目，默认 250；传 0 表示不限制 |
| offset | number | 否 | 跳过前 N 行或条目，默认 0 |
| multiline | boolean | 否 | 开启跨行正则匹配（rg -U --multiline-dotall），默认 false |

- **典型 `tool.started.input`**：`{ "pattern": "createAgentSession", "path": "/workspace/src", "glob": "*.ts", "output_mode": "content", "-n": true }`

### 4.4 `Edit` — 精准文本替换编辑

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| file_path | string | 是 | 待修改文件的绝对路径 |
| old_string | string | 是 | 需要被替换的原始文本片段 |
| new_string | string | 是 | 替换后的新文本（必须与 old_string 不同） |
| replace_all | boolean | 否 | 是否替换全部匹配项，默认 false |

- **文件大小限制**：单文件安全上限 `1 GiB`。
- **宿主可见输入输出**：宿主可从 `tool.started.input` 或审批 `interaction.input` 读取 `old_string` / `new_string` 渲染 diff；`structuredPatch` 仅存在于 Runtime 内部，事件流仅在 `tool.completed.outputPreview` 返回简短纯文本提示（如 `The file ... has been updated successfully.`）。

### 4.5 `Write` — 创建或覆盖写入文件

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| file_path | string | 是 | 待写入文件的绝对路径 |
| content | string | 是 | 写入文件的完整文本内容 |

- **宿主可见输入输出**：前端可通过 `input.content` 展示待写入原文；`originalFile` / `structuredPatch` 仅供 Runtime 内部使用，不随 `AgentEvent` 透出。

### 4.6 `Bash` — 前台 Shell 命令执行（仅 Linux / macOS）

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| command | string | 是 | 要执行的前台 Shell 命令 |
| timeout | number | 否 | 可选超时（毫秒）；默认 120000 ms（2 分钟），最大 600000 ms（10 分钟） |
| description | string | 否 | 简明动作描述（宿主可用于审批卡片辅助说明） |
| dangerouslyDisableSandbox | boolean | 否 | 历史参数保留（直连 SDK 本身无沙箱，default 模式下每次执行均受宿主审批守卫） |

- **参数收口**：`run_in_background` 已被彻底从工具 Schema 中移除，命令必定在前台执行并与当前 Run 的 `AbortController` 及 Linux 进程组绑定。
- **进度与取消**：执行期间标准输出（含合并后的 stderr）增量通过 `tool.progress` 推送；若用户在等待过程中调用 `cancel()` 或 `dispose()`，前台进程组会被及时终止，不残留后台子进程。

### 4.7 `AskUserQuestion` — 结构化交互提问

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| questions | Question[] | 是 | 1 到 4 个问题对象（question 与各自 options[].label 须保持唯一） |
| answers | Record | 否 | Runtime 内部填写或回传的答案映射（可选） |
| annotations | Record | 否 | 内部用于承载用户对选项预览的附加批注 |
| metadata | object | 否 | 可选追踪元数据（不直接展示给用户） |

每个问题对象在 Runtime 侧包含：
- `question`: string（完整问句）
- `header`: string（短标签/芯片文本）
- `options`: 2 到 4 个 `{ label: string, description: string }`
- `multiSelect`: boolean（是否多选，默认 `false`）

SDK 会将其归一化为公开类型 `PendingInteraction` (`kind: 'question'`) 交给宿主（生成稳定唯一的 `id`，且选项仅保留 `label` 与可选 `description`、剔除预览字段 `preview`）。**前端必须从 `interaction.requested` 渲染提问卡片，严禁使用无唯一 `id` 且含未裁剪字段的 `tool.started.input`。**详细回填规则见 [07. 人机交互：提问与审批回填](07-interactions-and-human-in-the-loop.md)。

### 4.8 `submit_result` — 结构化数据与产物登记

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| data | unknown | 否 | 任意可 JSON 序列化的业务数据 |
| files | FileRef[] | 否 | 产物文件引用数组，每项含 path（必填，绝对或相对 workspaceRoot）、name（可选）、mimeType（可选） |

详细校验流水线与自愈状态机见 [04. 输入规范、结构化输出与成果交接](04-inputs-outputs-and-results.md)。

### 4.9 `Skill` — 受控本地技能按需加载（配置 `skillsDirs` 时启用）

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| skill | string | 是 | 要加载的技能名称（须匹配 ^[a-z0-9][a-z0-9._-]{0,63}$ 且位于当前轮 <available_skills> 清单中；前导斜杠会被自动剥离） |
| args | string | 否 | 传给技能正文的可选参数文本（用于替换正文中的 $ARGUMENTS，或未出现占位符时追加在正文末尾） |

- **权限与并发**：只读、并发安全且免审批（仅在配置 `skillsDirs` 时注册到工具池；不接受未在 `skillsDirs` 中发现的技能名）。
- **正文预算与变量替换**：读取 `<skill-name>/SKILL.md` 前先拒绝符号链接与非普通文件，打开时使用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 并校验 `fstat` 普通文件及 `realpath` 未逃逸与非受保护路径；正文按 UTF-8 边界截断至最多 **32 KiB**（单次工具结果上限 `40,000` 字符）；自动将 `${LOOM_SKILL_DIR}` 替换为该技能目录绝对路径并按需展开 `$ARGUMENTS`，**禁止**任何内联 `!` shell 命令宏。
- **调用边界与追踪**：若技能 frontmatter 声明了 `disable-model-invocation: true`，模型调用 `Skill` 工具会返回错误（但宿主仍可通过 `send`/`run` 的 `input.skill` 显式触发）。调用成功后写入本轮 `RunResult.invokedSkills`（`trigger: 'model'`）。
- **典型 `tool.started.input`**：`{ "skill": "code-review", "args": "src/sessionOwner.ts" }`

## 5. 前端工具与审批卡片渲染建议

| toolName | 建议界面展示标题 | 重点提取展示的 input 字段 | 审批风险提示要点 |
|---|---|---|---|
| Read | 读取文件 | file_path、offset、limit、pages | 越界时提醒目标路径位于允许目录之外 |
| Glob | 查找文件 | pattern、path | 越界时提醒搜索目录位于允许目录之外 |
| Grep | 搜索内容 | pattern、path、glob | 越界时提醒搜索目录位于允许目录之外 |
| Edit | 编辑文件 | file_path、old_string、new_string | 建议展示前后 diff；命中受保护路径或越界时明确高亮风险 |
| Write | 写入文件 | file_path、content | 提醒将创建或覆盖文件内容；命中受保护路径或越界时明确高亮风险 |
| Bash | 执行终端命令 | command、description、timeout | default 模式下必审工具；务必完整展示 command 原文（含管道与重定向），提示命令在本机真实执行、非沙箱隔离 |
| AskUserQuestion | 请求用户输入 | 归一化后的 questions 列表 | 走提问交互卡片，而非工具审批 |
| submit_result | 提交交付结果 | data、files | 自动执行，无需审批弹窗 |
| Skill | 加载工作流技能 | skill、args | 仅在配置 skillsDirs 时启用，只读免审批 |

---

上一章：[05. 事件流、消息格式与流式协议](05-events-and-message-formats.md) | 下一章：[07. 人机交互：提问与审批回填](07-interactions-and-human-in-the-loop.md)
