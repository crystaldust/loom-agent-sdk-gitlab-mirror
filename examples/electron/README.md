# Electron 基础聊天与历史隔离示例

本目录是一个可直接构建运行的 Electron 浅色双栏桌面示例，演示在主进程接入 `@loom/agent-sdk`，通过隔离 IPC 支持流式对话、工具审批、提问交互、受控技能、历史分页、跨进程恢复、`userId` 账户隔离与退出回收。

## 目录结构导览

- `main.ts`：主进程入口，注册 IPC，通过 SDK 托管器实现会话替换、续聊和退出回收
- `preload.ts`：通过 `contextBridge` 暴露白名单 `window.agentChat` 方法
- `settings.ts`：跨平台配置读写（Windows DPAPI 加密，macOS/Linux `wx` + `0600` 原子替换）
- `index.html`：浅色双栏界面布局与右侧配置抽屉样式
- `renderer.js`：左侧账户切换与历史分页列表、只读历史预览、向上翻页、续聊与实时事件消费
- `skills/`：本地示例技能，包括显式生成应用设计图的 `app-diagram-authoring`
- `app-design.ts`、`diagram-renderer.tsx`：校验应用设计图数据，计算布局和连线路径，并用 React Flow 渲染

## 安装与刷新交付包

首次安装和每次替换 SDK 时，在示例目录显式安装配套的本地归档。该命令同时安装 Demo 依赖。

```bash
npm install --no-save --package-lock=false /path/to/loom-agent-sdk-0.4.14.tgz
```

从 SDK 仓库运行示例时，配套归档生成在仓库的 `dist/delivery/`，也可以在示例目录执行 `npm ci`。

## 运行方式

会话就绪后，点击「添加附件」，可同时选择图片、PDF 和 Word（.docx）。待发送列表中的附件可逐个移除。输入问题并发送后，主进程将本轮选择交给 SDK，历史消息展示该轮提交的附件名称。

SDK 在发送时校验附件，在宿主保留该次发送的快照。Docker 会话通过 SDK 按需读取附件，即使容器中有同名文件也能读到本次所选的内容。文档默认用 Read 在 Runtime 提取正文和表格。扫描页和内嵌图片由模型按需读取。

在「配置」中按实际端点能力设置「模型支持图片输入」和「允许发送原始 PDF」。图片输入和 PDF 页面图像需要支持视觉的端点，PDF 页面图像还需要 Poppler 的 pdftoppm。原始 PDF 仅在启用且端点支持时发送。端点能力在启动或继续会话时生效。

### 1. 内置 Mock SSE 模式（无需外部 Key）

```bash
npm run start:mock
```

### 2. 连接真实模型端点

运行 `npm start` 后点击右上角「配置」，在右侧抽屉填写 API Key 并启动会话。也可以在启动前设置环境变量：

```bash
# macOS / Linux
DEEPSEEK_API_KEY='your-key' npm start
```

```powershell
# Windows PowerShell
$env:DEEPSEEK_API_KEY = 'your-key'
npm start
```

支持通过环境变量预设以下默认值：`DEEPSEEK_API_KEY`、`DEEPSEEK_ANTHROPIC_BASE_URL`、`DEEPSEEK_MODEL`、`LOOM_WORKSPACE_ROOT`、`LOOM_DOMAIN_KNOWLEDGE_DIR`。

设置宿主环境变量 `TAVILY_API_KEY` 后，新建或恢复会话会启用网页搜索和抓取。主进程通过 [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search) 与 [Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract) 执行请求。容器可以保持断网。

默认模型为 `deepseek-flash`，已保存的模型或 `DEEPSEEK_MODEL` 可覆盖。旧配置使用官方 DeepSeek 端点且仍填有 `deepseek-chat` 时，请将模型改为 `deepseek-flash`。[DeepSeek API 文档](https://api-docs.deepseek.com/en/)

**上下文长度**默认是 1,024,000 tokens，单次输出上限默认是 384,000 tokens。可在右上角「配置」中填写「上下文长度（tokens）」，或在启动前用环境变量预设默认值：

```bash
# macOS / Linux
LOOM_MAX_CONTEXT_TOKENS=512000 npm run start
```

```powershell
# Windows PowerShell
$env:LOOM_MAX_CONTEXT_TOKENS = '512000'
npm run start
```

界面填写或已保存的值优先。清空输入框后使用环境变量预设，未设置时使用 1,024,000 tokens。点击「仅保存配置」可保留修改，真实模型模式下「启动会话」也会保存。上下文长度在下次启动或继续会话时生效，须为大于 384,000 的整数。连接真实模型时，上下文长度和单次输出上限均须符合所用端点的限制。环境变量的值无效时，启动终端会提示并使用默认值。

### 3. 自动化无头冒烟测试

```bash
npm run start:smoke
```

冒烟模式使用临时用户数据、隔离家目录和工作区。启动器在 Electron 进程退出后清理测试文件。

- 用独立的 IPC 断言验证流式增量，并等待 `run()` 返回终态。
- 窗口在文本输出和并行提问时重载，核对文本、运行中工具、全部提问卡片和已处理回执。
- 验证准入前快照、以及空快照回包前后收到新实例就绪事件时的窗口恢复。
- 用同一个 `sessionId` 替换实例，核对旧实例事件被丢弃。
- 从历史预览点击继续，核对首页消息各出现一次且没有额外历史页请求。验证游标翻页、账户隔离和释放后删除。
- 扫描技能目录并验证无效路径提示，检查首轮显式技能参数、模型调用结果和重载后恢复的技能状态。
- 验证按需审批和免审批的会话创建接线，核对工具栏显示 Runtime 生效的权限模式。
- 验证思考开关默认关闭。开启后，检查思考区默认折叠、用时每秒更新、展开后按顺序展示思考文本和行内工具步骤，以及窗口重载后的恢复。Mock 端点核对真实 Runtime 回传的签名思考块和 Read 文件结果，并检查 Read 状态与可展开的详情。
- 验证应用设计 Skill 的结构化结果、两张图的切换、纵向和横向布局，以及样例流程的无重叠和连线避让。
- 验证不同账户各自保存双图、同一账户的新会话和续聊复用双图，以及旧绘图会话的恢复。
- 验证宿主动作的空白表单、上下文预填、对象定位、示意弹窗、批量提交和历史恢复，以及忽略无效动作。
- 界面冒烟通过后，使用临时 Bundle 验证硬件项目导入、Artifact 挂载目标和构建输出目录保护。

### 4. 导入硬件项目并准备 Docker

在已运行的本机 Docker 中准备 Profile 指定的 Linux amd64 业务镜像。镜像需要包含项目使用的 ROS 发行版、Colcon 和 C++ 工具链。然后在本目录启动：

```bash
npm run start:docker
```

1. 在「开发模组技能」配置中点击「导入硬件项目 ZIP」或「导入项目目录」。已解压的项目可选择含 release-manifest.json 的 QYWX Delivery Bundle，也可选择包含该 Bundle 的外层目录。Demo 按 qywx.yaml 的完整 apiVersion 分别处理 v1.2.0 和 v1.2.1。若开发规范和示例任务位于 Bundle 旁边，请选择包含这些文件的外层目录。有多个 Profile 时，按 Product ID 和场景目录名选择，例如 go2w/dev。导入后界面显示版本、运行方式、镜像、工作区、Agent 初始目录、领域知识和只读技能目录。
2. 选择 Docker context 并点击「准备 Docker」。上次准备成功的 context 仍可用时优先选中它，否则默认选中启动 Demo 时的 context。所选 context 用于创建或复用容器、核验挂载、扫描技能和创建会话，作用范围是当前 Demo 进程。项目源码在可写工作副本中，领域知识和技能从只读 Bundle 读取，选中的 Artifact 和 SDK 二进制也只读挂载。界面分别显示基础工具、制品和业务操作的检查结果。需要构建生成的启动脚本显示为「待构建」。初始化、编译和业务启动由开发任务另行触发。
3. 点击「启动会话」，提交技能开发任务。如果导入内容包含示例用户提示，会填到输入框供编辑。构建、测试和仿真范围由本轮消息确定。会话沿用现有的模型代理、工具审批、历史和成果展示。

- Compose 镜像开发模式从单一服务读取镜像，并使用 Demo 的安全启动参数。原 Compose 的服务编排、特权、设备和额外挂载由项目平台管理，已准备的容器可按下一节接入。
- Docker Run Profile 声明 `runtime.kind: container`，直接指定镜像、容器工作区、网络、IPC、环境变量和初始命令。Demo 管理工作区、Bundle、SDK 挂载和非 root 执行用户。非空 `container.mounts` 和 Artifact 的 `copy` 模式使用项目平台准备容器。
- Demo 按 Profile 中 Artifact 的 `target` 只读挂载预制件。归档清单的 `installRoot` 用于定位归档内的安装树。Electron Demo 扩展 `workspace_target` 可将同一安装树额外挂到工作区内的绝对路径，例如 `/workspace/vendor/nav`。两个目标相同时只挂一次。默认和 Colcon 自定义构建输出目录保持可写。依赖旧版自动工作区别名的 Profile 需显式指定可用路径，并同步更新启动脚本的引用。需要通过 QYWX 平台规范校验的 Profile 使用标准 `target` 字段。
- v1.2.0 制品检查 ROS 发行版和清单声明的 setup 文件。v1.2.1 的业务环境从 Profile 或调用平台声明。两种版本都校验所选制品摘要，并保留普通文件的执行位。

项目数据存在 Electron 用户数据目录下的 hardware-projects。目录导入会复制 Bundle、开发提示和验证说明，跳过外层其他文件。重启 Demo 会恢复上次选择的项目和 Profile，选中相同 User ID 即可在准备 Docker 前查看历史并预览消息。继续对话或删除历史前，请先准备 Docker。旧版升级后首次打开时，重新导入相同内容并选择同一 Profile 即可复用原工作区和会话历史。不同 Profile 分别使用独立的工作副本。退出 Demo 后，其容器可供下次复用。要换项目，重新启动 Demo 后选择另一个 ZIP、目录或 Profile。

预检错误会显示所选 context。Apple 芯片上如果 Linux amd64 Bridge 退出且握手失败，可切换到启用了 Rosetta 的 Colima context 并重试，已解析的项目目录仍可查看。

### 5. 连接已有本机 Docker 工作区

如果项目和容器已通过其他方式准备，可以用原来的 JSON 配置入口。新配置先生成并填写容器与宿主挂载目录，已有项目沿用原配置。

```bash
npm run docker:init -- /path/to/docker-profile.json
npm run docker:check -- /path/to/docker-profile.json
npm run start:docker -- /path/to/docker-profile.json
```

启动参数由 Electron 主进程读取。使用 Docker 配置启动时，Demo 进入「开发模组技能」场景。常驻助手和项目绘图使用本机工作区。Demo 与 SDK 安装在宿主，技能编译和工具在容器内执行。会话、历史与技能扫描使用同一份配置，模型请求由宿主代理。配置可以预设容器内的领域知识与技能目录。TB3 样例已经配置 `ROS_LOG_DIR`。首次准备容器、启动仿真和可复制的任务见 [TB3 Docker 快速上手](docs/tb3-docker-quickstart.md)。

## 从对话触发宿主动作

在本目录执行 `npm run start:mock`，点击「启动会话」。发送「帮我创建一个项目。」验证空表单。项目、模组、技能以及批量入口的可复制输入和预期界面见 [宿主动作人工测试](docs/host-action-test-inputs.md)。

宿主动作约定用一次 `submit_result` 提交整组动作。Electron 主进程只消费成功轮次，严格校验 [宿主动作协议](docs/agent-host-action-protocol.md) 的版本和字段，批次中有无效动作时忽略整批。持久化会话将校验后的结果随轮次保存，点击历史入口时按当前账号重新定位。定位优先核对 ID，只有名称时精确匹配。ID 不存在或与名称冲突时提示用户核对。

Electron 启动时读取 [宿主动作手册](host-actions.md) 和 [场景提示词](scene-instructions.md)。新建或恢复会话时，主进程按场景筛选动作，用同一份筛选结果生成 Agent 指令和宿主白名单。项目内绘图只提供模组和技能动作，遇到平台项目管理请求时用正文提示回到常驻助手。修改这两份宿主资源后重启 Demo 生效。

Runtime 预载领域知识导航，平台知识、行业参考和测试硬件目录按需读取。常驻助手可在「配置」中更换参考资料目录，或通过 `LOOM_DOMAIN_KNOWLEDGE_DIR` 设置默认路径。更换目录后重开会话，宿主动作继续由主进程提供。详见 [场景知识和技能加载](docs/knowledge-loading.md)。

模型有时会在编辑技能的动作里附带 `moduleName`。示例接收时会丢弃这个附加字段，仍按协议使用 `skillId` 或 `skillTitle` 定位技能。

新建项目和进入项目用演示页面，其余动作共用示意弹窗。项目、模组和技能使用模拟数据，确认按钮仅演示操作反馈。`start:mock` 使用固定句式模拟模型提交。用 `npm start` 连接实际模型时，可以换一种说法验证意图识别和预填效果。

## 生成应用设计图并优化布局

1. 在本目录执行 `npm run start:mock`。选择左侧账户（也可使用 default），打开「配置」，把「新会话场景」设为「应用绘图」，点击「启动会话」。该场景使用示例内置的绘图 Skill 和领域参考目录。
2. 发送「我要开发一个园区报修派单应用。」，在提问卡上选择「自动派单」，Mock 会在同一轮生成预设双图。使用 `npm start` 接入实际模型后，可以描述自己的应用或提交修改要求。
3. 在生成结果中点击「查看流程图」或「查看系统概要设计」。流程图表达执行顺序，包含条件分支和回路。概要设计按业务、组合和基础能力展示技能及组成关系，`data.module` 相同的技能归入同一个有标题的框，未填写模组的节点统一放在一个无标题框内。切换「纵向布局」或「横向布局」会重新排版当前图。

同一账户的应用绘图和常驻助手共享一份正式的 `app-design.json`。常驻助手启用绘图 Skill 后，也可生成或修改这份图。主进程在每轮提供当前图的临时副本、有效目标、上一版复核和清单路径。需要调整业务目标时，Agent 通过提问卡收集选择，改图后逐项目标复核，并以 `submit_result.data` 交付双图。主进程在工具调用时返回校验错误供当轮修正，在成功终态复核版本和用户确认后才写入正式文件。绘图轮次由主进程拒绝额外工具审批，常驻助手的普通轮次继续由用户审批。

`workflow` 和 `systemDesign` 各是一份 React Flow JSON，包含 `nodes`、`edges` 和 `viewport`。打开画布时，ELK 计算所选方向的节点位置及正交连线。历史 v1 图读取时转换为 v2，旧图的多个结束节点汇入一个公共结束节点。

涉及硬件时，Agent 查阅 [设备能力目录](domainKnowledge/cethik_skills_cascade.json) 选择与业务步骤匹配的设备和技能。只使用本轮清单中列出的模组。指定模组未收录时，Agent 说明无法绘图。模组存在但所需技能缺失时，保留流程任务并记录缺失原因。相关概要节点、上层依赖和流程任务统一显示「能力缺失」，受影响的目标复核为未达成。

在同一绘图会话中可以直接发送修改要求。同一账户的两个场景打开当前图时读取最新正式稿，历史预览显示各轮快照。旧共享图和项目图保存在原处。画布用于查看和导出。其他界面若提供保存，也应将成果交给同一个项目版本入口。

在任一张图的左下角点击「导出 PNG」，选择保存位置即可导出当前排列方向的整张图。导出包含节点、连线、分支文字、模组框和技能状态，不受当前缩放和平移影响。

在图的工具栏点击「查看绘图数据」，可浏览并复制以下内容。 [应用设计 Skill](skills/app-diagram-authoring/SKILL.md)

- 「React Flow JSON」提供当前图已排版的 `nodes`、`edges` 和 `viewport`，使用 React Flow 内置节点和连线类型即可显示。
- 「Playground JSX」可复制到已安装 `@xyflow/react` 的 React 环境中作为 `App.jsx` 运行，其中包含 ELK 的原始连线路径。
- 「Mermaid」可复制到支持 Mermaid 的编辑器或 Markdown 的 `mermaid` 代码块。文本保留当前图的布局方向、分支条件、依赖连线和技能状态，由 Mermaid 计算坐标和走线。
- 「设计 JSON」提供完整的 v2 设计，包含两张图及其初始坐标。

持久化会话的设计数据和技能状态保存在 Electron 用户数据目录下，并与对应轮次一起显示在历史预览和续聊页面。

仅验证设计图链路时，可执行 `npm run start:smoke:diagram`，测试会使用内置 Mock。

## 启动与运行超时

Runtime 握手默认 30 秒。部署机器确有慢启动时，可在启动示例前设置 `LOOM_DEMO_INITIALIZE_TIMEOUT_MS=90000`。PowerShell 使用 `$env:LOOM_DEMO_INITIALIZE_TIMEOUT_MS = '90000'`。启动阶段超过 5 秒后，界面会显示当前等待的阶段，用户数据目录下的 `agent-timing.jsonl` 记录阶段耗时。

单轮交互执行预算默认 5 分钟。`docker:init` 生成的 TB3 配置通过 `runTimeoutMs` 设置为 15 分钟，通过导入硬件项目创建的 Docker 工作区使用 30 分钟。等待用户回答或审批期间暂停。预算用完时示例自动发起取消，取消无法确认时关闭当前会话。

Docker 中执行 Bash 时，工具步骤显示当前耗时，展开后可查看收到的输出。连续 30 秒未收到输出时显示提示，命令结束后根据执行结果显示成功、失败、超时或取消。

## 显示模型思考

使用支持 DeepSeek Anthropic 思考协议的端点时，在设置中勾选「启用模型思考」，再启动或继续会话。每轮思考默认折叠，箭头前的用时每秒更新，满 60 秒后显示分秒，整轮结束时定格。展开后可按顺序查看思考文本和行内工具步骤，点击步骤可查看时间、参数摘要和可用输出。审批和提问在对话中单独显示。窗口重载会恢复当前会话的思考过程、工具步骤和用时。

在 Electron 主进程中，也可以用代码开启思考。沿用 [main.ts](main.ts) 中的会话托管器 `manager` 和已经准备好的 `SessionOptions`：

```ts
const thinkingOptions = {
  ...options,
  model: {
    ...options.model,
    thinking: true,
  },
}

const session = await manager.replaceSession(thinkingOptions)
```

继续已有会话时，将同样的 `thinkingOptions` 和目标 `sessionId` 传给 `manager.resumeSession({ ...thinkingOptions, sessionId })`。开启后，通过 `options.onEvent` 接收 SDK 发布的 `thinking.delta`、`thinking.completed` 和 `thinking.discarded` 事件。

## 切换会话权限

在右侧「配置」的「权限模式」中选择「按需审批」或「免审批」。选择用于下一次启动会话或从历史继续会话，成功后选择器回到「按需审批」。工具栏显示当前会话实际生效的模式，包括 Runtime 降级后的结果。应用绘图及启用绘图 Skill 的常驻助手会话固定使用按需审批。

免审批允许在选定的执行环境直接运行常规文件操作和 Bash，请仅在受控环境中使用。Windows 的 Bash 禁用、只读目录和敏感路径边界见安装包中的权限文档 `node_modules/@loom/agent-sdk/docs/integration/06-tools-and-permissions.md`。

## 受控技能场景

用 `npm run start:mock` 启动应用即可用本地 SSE 服务复现以下两种调用。

1. 展开「配置」，点击「使用示例目录」填入随仓的 `skills/` 路径。也可以逐行填写自己的目录，每个技能按 `<目录>/<技能名>/SKILL.md` 组织。点击「扫描技能」可在启动会话前查看名称和告警。
2. 点击「启动会话」，在输入框上方选择 `demo-checklist`，填写参数「Linux x64 交付包」，发送「生成交付检查清单」。聊天中会显示检查对象及「已调用技能：demo-checklist（显式）」。
3. 选择「由模型按需选用」，发送「用 demo-outline 技能生成交付检查提纲」。Mock 模型会发出 `Skill` 工具请求，聊天中会显示提纲及「已调用技能：demo-outline（模型调用）」。

技能目录在新建或恢复会话时生效。清空目录后启动新会话即可取消挂载。普通模式可以保存目录配置，以便下次启动时加载。宿主接线详见安装包中的 `node_modules/@loom/agent-sdk/docs/integration/10-electron-ipc-and-deployment.md`。

## 历史与凭证存储特性

- **用户切换**：左上角的下拉列表默认选中 `default`，对应 SDK 未传 `userId` 的空间。用「+」添加并选中一个用户，用「−」从列表移除当前用户并切回 `default`。示例在本机保存用户列表和当前选择，移除用户会保留其历史，重新添加同一个 User ID 即可查看。
- **对话输入与复制**：输入法组合期间的 Enter 由输入法处理，普通 Enter 发送，Shift+Enter 换行。用户和助手的消息都可通过各自的「复制」按钮复制正文。
- **历史与续聊**：左侧边栏按当前 `User ID` 分页拉取历史。点击卡片可只读预览，点击卡片上的「继续对话」或预览区横幅的「继续该会话」均通过 `manager.resumeSession()` 领取恢复后首页和游标。
- **主进程凭据安全**：Windows 通过 Electron `safeStorage`（DPAPI）加密保存并自动迁移旧明文，不可用时支持内存运行或拒绝明文保存；macOS / Linux 使用 `0600` 原子替换；`bootstrap` 返回数据仅向渲染层提供脱敏掩码。
- **二次打包提示**：打包宿主应用时须将 `@loom/agent-sdk` 设为 `external` 并配置 `asarUnpack: ["node_modules/@loom/agent-sdk/bin/**"]`；若宿主随包分发只读 `skillsDirs` 或 `domainKnowledgeDir`，须通过 `extraResources` 释放为物理目录，避免打入 `app.asar`。
