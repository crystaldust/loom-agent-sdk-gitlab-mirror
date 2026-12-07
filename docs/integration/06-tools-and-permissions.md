# 06. 内置工具参考与权限安全模型

本章详解 `@loom/agent-sdk` 的工具白名单、默认权限策略、路径越界与平台安全防御规则，以及 8 个基础内置工具与按需受控 `Skill` 和宿主网页工具的输入输出结构。

## 1. 工具白名单与能力收口原则

为确保桌面宿主环境下的行为可控且可审计，SDK 在启动与 `thread/start` 阶段强制执行严格工具白名单：

- **固定启用的 8 个基础内置工具**：`Read`、`Glob`、`Grep`、`Edit`、`Write`、`Bash`、`AskUserQuestion`、`submit_result`。
- **按配置启用的受控 `Skill` 工具**：配置非空 `SessionOptions.skillsDirs` 后，Runtime 开放 `Skill` 工具，只读加载授权目录内的 `SKILL.md` 正文，跳过 `disable-model-invocation: true`，过滤越权 frontmatter 和内联 shell 宏。详见 § 4.9 与 [08 § 7](08-domain-knowledge.md#7-受控本地技能skillsdirs与-listskills-契约)。
- **平台临时限制**：在 **Windows (`win32-x64`)** 上，`Bash` 工具当前会被 Runtime 自动从工具池移除，直到能完全验证命令后代进程在壳退出后的可靠回收。其余工具正常可用。
- **按会话启用的宿主网页工具**：宿主显式传入 `SessionOptions.webTools`，SDK 才声明相应的 `WebSearch` 和 `WebFetch`。
- **彻底禁用的能力（fail-closed）**：
  - 子代理与团队编排工具（`Agent`、`SendMessage`、`TaskOutput`、`TaskStop`、`TodoWrite`）
  - Runtime 原有的独立联网实现、`NotebookEdit`、计划模式切换工具，以及未配置 `skillsDirs` 时的 `Skill`
  - 后台命令能力：`LOOM_DISABLE_BACKGROUND_TASKS=1` 会从 `Bash` schema 中剔除 `run_in_background` 参数，并禁用超时自动转后台
  - 用户环境配置注入：彻底忽略工作区与用户目录中的 `.loom/settings.json`、hooks、MCP 服务器、自定义插件与个人斜杠命令，**任何外部配置文件都无法给该 SDK 增加权限**；SDK 也不提供永久放行规则编辑接口，仅支持在创建会话时通过 `SessionOptions.permissionMode` 显式配置 `'default'` 或 `'bypassPermissions'`。

## 2. 默认权限决策矩阵

| 工具与目标位置 | default 模式 | bypassPermissions 模式 | 底层安全校验机制 |
|---|---|---|---|
| workspaceRoot、outputDir、domainKnowledgeDir、skillsDirs 内的 Read / Glob / Grep / Edit / Write | 自动允许 | 自动允许 | 仅授权根内访问免审，SDK 内部状态及非法路径校验优先。资料和技能目录内的越界符号链接直接拒绝 |
| 授权根之外的敏感路径写入 | 一次性审批（waiting_approval） | 仍须一次性审批 | 路径清单见第 3 节 |
| skillsDirs 内的 Skill 工具 | 自动允许加载 | 自动允许加载 | SKILL.md 按常规文件验证并使用 O_NOFOLLOW 打开 |
| 当前会话外置产物（tool-results 与 user-inputs） | 仅当前会话允许 Read，禁写与 Glob/Grep 枚举 | 同左（仅 Read，禁写与枚举） | 覆盖持久化 artifacts/{sessionId}/ 与 disabled 模式 tmp/thread-{sessionId}.artifacts/，禁符号链接与内部逃逸 |
| 其余受保护 SDK 根目录（~/.loom/agent-sdk 与 ~/.loom/projects/agent-sdk） | 所有读写与提交拒绝；Glob/Grep 静默剔除 | 同左（一律拒绝与静默剔除） | 覆盖默认空间与所有 users/{accountKey}/ 子树；在父目录（如 ~）检索时静默过滤受保护子树 |
| 允许根目录之外的文件读写与搜索 | 一次性审批（waiting_approval） | 免审放行（受保护与非法路径除外） | 包括允许根目录之外的文件访问；~/.loom 受保护状态与 Windows 非法路径仍硬拒绝 |
| Glob 的 pattern 解析目录在允许目录外 | 一次性审批（waiting_approval） | 免审放行（受保护路径除外） | 按 pattern 实际解析目录判定越界，~/.loom 受保护子树仍硬拒绝 |
| Bash（含 ls / pwd / cat 等只读命令） | 每次强制单次审批（waiting_approval） | 免审执行（命中 safetyCheck 仍审批） | 绕过内置只读命令免审批列表；Windows 下固定禁用 Bash |
| AskUserQuestion | 触发交互提问（waiting_input） | 仍触发交互提问（waiting_input） | 通过 interaction.requested 交给宿主 UI 收集答案 |
| submit_result | 自动执行并内部校验 | 自动执行并内部校验 | 校验 JSON 可序列化与文件在允许目录内存在，无磁盘写入副作用 |

> 获准的 `Bash` 在 Runtime 所在环境执行。宿主模式使用本机操作系统权限，Docker 模式使用指定容器的用户和挂载权限。按需审批时，宿主 UI 应展示完整的 `input.command`。容器的 root 降级和可信沙箱配置见 [12 Docker 工作区接入](12-docker-workspaces.md)。

### 2.1 `permissionMode`：`default` 与 `bypassPermissions` 边界说明

- **默认模式（`'default'`）**：`workspaceRoot`、`outputDir`、`domainKnowledgeDir` 和 `skillsDirs` 内的文件工具读写自动放行。其余需要授权的文件访问和所有前台 `Bash` 命令逐次审批。
- **免审批模式（`'bypassPermissions'`）**：创建会话时传入 `permissionMode: 'bypassPermissions'` 后，结构化文件工具（`Read` / `Write` / `Edit` / `Glob` / `Grep`）在工作区及目录外的常规访问，以及前台 `Bash` 命令（Windows 下 `Bash` 仍固定禁用）将跳过宿主审批直接执行。
- **免审批模式下仍保持的安全机制与边界**：
  1. 结构化文件工具继续拒绝通过 `domainKnowledgeDir` 或 `skillsDirs` 下的符号链接访问目录外目标。工具放行后的实际读写由执行用户和文件系统权限决定。
  2. 结构化文件工具 `~/.loom` 内部状态硬拒绝：`Read` / `Glob` / `Grep` / `Edit` / `Write` 继续直接拒绝（`deny`）对 `~/.loom/agent-sdk`、`~/.loom/projects/agent-sdk` 及各账户隔离存档/锁/未放行临时目录的读写，仅允许读取本会话合法的 `artifacts/tool-results` 与 `user-inputs`（`Bash` 子进程不受此路径钩子逐条拦截）。
  3. `safetyCheck` 敏感路径：`Edit` / `Write` 在授权根以外命中敏感路径时仍需审批。可静态解析的 `Bash` 写入按其命令审批规则处理。
  4. 用户提问交互：`AskUserQuestion` 继续正常挂起并推送 `interaction.requested` (`kind: 'question'`)。
  5. POSIX `root` 安全降级：当进程以 `uid === 0` 运行且未显式标记 `IS_SANDBOX=1` 时，Runtime 按 `fail-closed` 自动将该会话降级为 `'default'`，`session.getState().permissionMode` 同步反映 `'default'`，并在 `session.state` (`ready`) 之后发出一条 `diagnostic` (`level: 'warn'`) 告警。
  6. 固定边界不变：会话创建后不支持通过私有 RPC 在运行期热切换 `permissionMode`，也不支持永久放行规则编辑（`allow-always`）或自定义工具注入。

## 3. 路径安全与受保护文件明细

### 3.1 禁止自动写入的危险目录与文件

在 `workspaceRoot`、`outputDir`、`domainKnowledgeDir` 和 `skillsDirs` 之外，`Edit` / `Write` 对以下目录或文件逐次审批，匹配不区分大小写。

- **受保护目录与配置路径**：`.git`、`.vscode`、`.idea`、`.loom`（豁免外层 `.loom/worktrees` 托管工作树本身）、以及 `.claude/settings.json` 与 `.claude/settings.local.json`
- **受保护文件**：`.gitconfig`、`.gitmodules`、`.bashrc`、`.bash_profile`、`.zshrc`、`.zprofile`、`.profile`、`.ripgreprc`、`.mcp.json`、`.loom.json`

### 3.2 POSIX 与 Windows 专项防御

- **POSIX 符号链接逃逸拦截**：所有文件读写与 `submit_result` 均同时校验「未解析的字面路径」和「`realpathSync` 解析后的真实物理路径」。即使符号链接文件本身放在 `workspaceRoot/link.md`、`domainKnowledgeDir/doc.md` 或 `skillsDirs` 内，只要指向允许目录外，就会触发越界审批或直接拒绝；此外技能目录中的 `SKILL.md` 禁止为符号链接或非普通文件（如 FIFO/目录），并以 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 非阻塞打开防止 TOCTOU 阻塞，伴随文件同样校验 `realpath` 留在所属 `skillsDir` 内。
- **Windows 本地路径硬拒绝（`deny`）**：在 `win32` 环境下，文件工具直接拒绝以下高风险路径：
  - UNC 网络路径与设备命名空间路径（如 `\\server\share`、`//server/share`、`\\?\...`、`\\.\...`）
  - NTFS 备用数据流（包含非盘符冒号 `:`）与尾部带点或空格路径（含 `...` 等连续点路径段）
  - DOS 保留设备名（`CON`、`CONIN$`、`CONOUT$`、`PRN`、`AUX`、`NUL`、`COM1-9`、`LPT1-9` 及其上标/带扩展名变体）
  - 经过任何符号链接（symlink）或目录联接点（junction）的路径（逐级 `lstatSync` 检测）
- **8.3 短文件名可疑路径审批（全平台检测）**：在授权根之外，`Edit` / `Write` 对命中 Windows `8.3` 短文件名模式（`~数字`）的路径强制审批。该模式下的 `Read` / `Glob` / `Grep` 在 `default` 下可触发审批，资料与技能目录内的合法读取优先放行。

## 4. 内置工具 Schema 与可见输出边界

> 宿主通过 `tool.started.input` 或审批事件取得工具完整入参，通过 `tool.completed.outputPreview` 展示最长 1000 字符的输出预览。Bash 的 `tool.completed.execution` 可提供结构化退出信息。工具内部对象如 `Edit.structuredPatch` 和 `Write.originalFile` 仅供 Runtime 使用，前端可基于工具入参生成 diff 预览。

### 4.1 `Read` — 读取文件、图像、PDF、Word 与 Notebook

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| file_path | string | 二选一 | 按工具权限读取工作区或其他授权路径中的文件 |
| attachment_id | string | 二选一 | 读取当前会话中的 SDK 附件，可引用成功的旧轮次 |
| offset | number | 否 | 起始行号（非负整数，1-based 行号，默认 1；传入 0 等价于 1），大文件分段读取 |
| limit | number | 否 | 读取行数（> 0 的整数），配合 offset 使用 |
| pages | string | 否 | 仅对 PDF 生效的页码范围（例如 "1-5"、"3"、"10-20"） |
| pdf_mode | string | 否 | text 在本地提取文字层，image 将指定页渲染为图像，native 按已声明的模型能力发送整份 PDF |
| docx_image | number | 否 | DOCX 正文中从 1 开始的图片编号，每次读取一张，不与行号或 PDF 参数混用 |

在问题中用 `@报告.pdf` 引用本机文件，路径含空格时写成 `@"项目 报告.pdf"`。Runtime 只为已授权的路径生成引用提示。未指定模式时，读取整份 PDF 默认提取文字层。用 `pages` 与 `pdf_mode: 'text'` 选取文字所在页。`pdf_mode: 'image'` 需要 `pdftoppm` 和已启用图片输入的模型，传 `pages` 指定待渲染页。工作区路径读取保留只传 `pages` 时的页图行为。原生模式需要端点具备原生 PDF 输入能力，受单次返回预算约束。扫描件缺少文字层时，可使用页图读取。

**Word 文档**可直接调用 `Read`，也可在用户问题中写 `@"到货 验收.docx"`。可读的工作区文件在首轮只附带路径、大小和读取提示，模型调用 `Read` 后才收到正文。普通段落按顺序返回，表格每行占一个逻辑行，单元格用制表符分开。可用 `offset` 和 `limit` 选取逻辑行，例如从第 4 行开始读 2 行。也可写成 `@"到货 验收.docx"#L4-5`，让首轮引用提示带上这段范围。引号内的字符优先按完整文件名匹配。旧写法 `@"到货 验收.docx#L4-5"` 仅在不存在这个完整文件名时才解释为行范围。正文中可读取的 PNG/JPEG 按出现顺序标为 `[内嵌图片，未读取：docx_image=1]` 等。读取正文不会解压或发送图片。需要查看某张图时，模型可对同一 `file_path` 再调用 `Read`，单独传入 `docx_image: 1`，得到一张图片块。识图需要支持图片输入的模型端点。图片来自文档包内的原图。Word 的裁剪和遮挡不会删除底层像素；如需隐去敏感内容，请先将图片本身脱敏。标记表示正文中的引用位置，不能据此判断印章覆盖了页面上的哪个位置。

读取正文时按直接格式和 Word 样式继承处理隐藏属性。隐藏文字和图片会跳过，隐藏图片不占编号。

仅支持未加密的 DOCX 正文。不会读取外链图片、旧版 DOC、页眉页脚或批注。无需安装 Word 或访问 Files API。

Word 文件最大 100 MiB，正文 XML 解压后最大 8 MiB。省略 `limit` 时最多返回 2000 行，有后文时会提示下次读取的起始行。所选文字默认最多 256 KiB，最终工具结果（含行号和提示）另有 token 上限。超过文字预算时可缩小行范围，超过解压上限则需要拆分文档。

PDF 本地文字提取支持最大 100 MiB 的文件。单次提取默认有 256 KiB 的 UTF-8 文本预算，加上行号和提示后的最终文本还会按 25,000 tokens 的默认上限校验。Runtime 在页内分块提取文字，超过字节预算或收到取消时会停止读取当前页。超限时本次调用不返回部分正文，可以指定较小的 `pages` 范围重试。

- **普通文本文件的默认读取上限**为 256 KiB 和 25,000 tokens。显式传入 `limit` 分段读取时跳过整体文件大小检查，仍校验单次返回的 token 数。
- **典型 `tool.started.input`**：`{ "file_path": "/workspace/src/main.ts", "offset": 1, "limit": 120 }`
- **Runtime 内部结构（不透出事件流）**：内部区分 `text`、`image`、`notebook`、`pdf`、`parts` 与 `file_unchanged`；宿主在 `tool.completed.outputPreview` 只会收到截取的纯文本预览。

#### 上传文档后，模型何时收到内容

宿主把用户选择的文件传给 `RunInput.attachments` 后，SDK 在宿主持有快照。文档首轮仅发送文件名、格式、大小和 ID。读取发生在模型调用 `Read` 后。该流程使用本机解析及配置的模型端点。

```mermaid
flowchart TD
    U["选择 PDF 或 DOCX"] --> H["SDK 校验并保存宿主快照"]
    H --> A["首轮发送附件描述"]
    A --> R["模型按附件 ID 调用 Read"]
    R --> P["宿主核验访问并按请求解析"]
    P --> M["模型收到受限结果"]
```

### 4.2 `Glob` — 按文件名通配符检索文件

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| pattern | string | 是 | Glob 文件通配模式（如匹配 TypeScript 或 Markdown 文件的模式） |
| path | string | 否 | 搜索起始目录；省略时使用当前工作目录 workspaceRoot |

- **典型 `tool.started.input`**：`{ "pattern": "**/*.ts", "path": "/workspace/src" }`
- **返回上限**：最多返回 **100 个**匹配文件，超出时内部标记 `truncated: true`。
- **目录与权限**：搜索前先根据 `path` 与 `pattern` 推导有效目录并走只读权限检查；越界则触发审批或对行业资料逃逸链接拒绝。

### 4.3 `Grep` — 基于同级 `rg` 的正则内容检索

依赖 Runtime 同级目录下静态 `rg`，并使用 `--no-config` 隔离用户配置。一次检索含瞬时进程错误重试，共用 20 秒预算（WSL 为 60 秒）。输出缓冲区上限为 20 MB。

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
| timeout | number | 否 | 正整数毫秒，默认 120000，上限 600000。超出范围会在进入审批前拒绝 |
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
- `options`: 2 到 4 个 `{ label: string, description: string, preview?: string }`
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
| skill | string | 是 | 要加载的技能名称（须匹配 ^[a-z0-9][a-z0-9._-]{0,63}$ 且位于当前轮 available_skills 清单中；前导斜杠会被自动剥离） |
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


### 宿主网页搜索与抓取

`SessionOptions.webTools.search` 接收 `{ query, limit? }` 和取消信号，返回 `{ title, url, snippet }` 数组。查询最多 400 字符，结果默认 5 条，最多 8 条。空数组表示没有匹配项。每条 URL 须为公开 HTTPS 链接。

`SessionOptions.webTools.fetch` 与 `search` 一起配置。抓取接收 `{ url }` 和取消信号，返回 `{ url, content }`，正文最多 20,000 字符。允许抓取的 URL 来自本轮已经返回的搜索结果，跨轮和未授权链接会被拒绝。宿主回调负责向所选的公开网页服务发送请求，服务凭证留在宿主。

两项工具共享每轮 8 次调用预算，单个宿主回调最多等待 12 秒。回调可返回 `WebToolFailure`，以 `status` 区分限流、无结果或不可用。SDK 将取消传递给回调，忽略迟到返回，并使用标准工具事件记录调用。配置回调意味着该会话获准使用相应服务，默认不声明网页工具。
