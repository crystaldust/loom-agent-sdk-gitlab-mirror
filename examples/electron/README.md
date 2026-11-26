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
npm install --no-save --package-lock=false /path/to/loom-agent-sdk-0.4.9.tgz
```

从 SDK 仓库运行示例时，配套归档生成在仓库的 `dist/delivery/`，也可以在示例目录执行 `npm ci`。

## 运行方式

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
- 验证应用设计 Skill 的结构化结果、两张图的切换、纵向和横向布局，以及样例流程的无重叠和连线避让。
- 验证宿主动作的空白表单、上下文预填、对象定位、示意弹窗、批量提交和历史恢复，以及忽略无效动作。

### 4. 连接本机 Docker 工作区

新项目先生成配置并填写容器与宿主挂载目录，已有项目沿用原配置。

```bash
npm run docker:init -- /path/to/docker-profile.json
npm run docker:check -- /path/to/docker-profile.json
npm run start:docker -- /path/to/docker-profile.json
```

启动参数由 Electron 主进程读取。Demo 与 SDK 安装在宿主，技能编译和工具在容器内执行。会话、历史与技能扫描使用同一份配置，模型请求由宿主代理。配置可以预设容器内的领域知识与技能目录。TB3 样例已经配置 `ROS_LOG_DIR`。首次准备容器、启动仿真和可复制的任务见 [TB3 Docker 快速上手](docs/tb3-docker-quickstart.md)。

## 从对话触发宿主动作

在本目录执行 `npm run start:mock`，点击「启动会话」。发送「帮我创建一个项目。」验证空表单。项目、模组、技能以及批量入口的可复制输入和预期界面见 [宿主动作人工测试](docs/host-action-test-inputs.md)。

宿主动作约定用一次 `submit_result` 提交整组动作。Electron 主进程只消费成功轮次，严格校验 [宿主动作协议](docs/agent-host-action-protocol.md) 的版本和字段，批次中有无效动作时忽略整批。持久化会话将校验后的结果随轮次保存，点击历史入口时按当前账号重新定位。定位优先核对 ID，只有名称时精确匹配。ID 不存在或与名称冲突时提示用户核对。

宿主动作规则单独放在 [domainKnowledge/host-actions.md](domainKnowledge/host-actions.md)，涉及项目、模组或技能操作时由 Agent 按需读取。示例默认使用随包的 `domainKnowledge/`，可在「配置」中换目录，或通过 `LOOM_DOMAIN_KNOWLEDGE_DIR` 设置默认路径。使用自定义目录时，可将动作说明放进该目录，并从其 `README.md` 链接。修改文件后，Agent 可在后续轮次读取新内容。换目录时重新启动或恢复会话。

新建或恢复会话时，主进程会读取当前领域知识目录中的 [qywx-app-knowledge.md](domainKnowledge/qywx-app-knowledge.md)，通过 `SessionOptions.instructions` 在 Runtime 启动时注入群衍万象的平台与业务知识。编辑这份文件后，重新启动或恢复会话即可加载新版。自定义目录可以提供同名文件。

模型有时会在编辑技能的动作里附带 `moduleName`。示例接收时会丢弃这个附加字段，仍按协议使用 `skillId` 或 `skillTitle` 定位技能。

新建项目和进入项目用演示页面，其余动作共用示意弹窗。项目、模组和技能使用模拟数据，确认按钮仅演示操作反馈。`start:mock` 使用固定句式模拟模型提交。用 `npm start` 连接实际模型时，可以换一种说法验证意图识别和预填效果。

## 生成应用设计图并优化布局

1. 在本目录执行 `npm run start:mock`。打开「配置」，点击「使用示例目录」，再点击「启动会话」。
2. 在输入框上方选择 `app-diagram-authoring`，发送「设计一个报修派单应用。信息不全时退回补充，信息齐全后派单并通知申请人」。Mock 会返回这套预设设计。使用 `npm start` 接入实际模型后，可以描述自己的应用或提交修改要求。
3. 在生成结果中点击「查看流程图」或「查看系统概要设计」。流程图表达执行顺序，包含条件分支和回路。概要设计按业务、组合和基础能力展示技能及组成关系。切换「纵向布局」或「横向布局」会重新排版当前图。

Agent 用 `submit_result` 提交流程和技能的结构化数据。流程图有一个开始节点和一个公共结束节点，所有分支最终汇入同一个结束节点。示例校验节点 ID、分支、可达性和技能引用，再用 ELK 计算节点位置及正交连线，由 React Flow 渲染。遇到已有的多个结束节点时，将各分支结尾保留为步骤并接入同一个结束节点。切换方向在前端完成。渲染进程重载时可从当前会话的最近一次设计结果恢复入口。

在任一张图的左下角点击「导出 PNG」，选择保存位置即可导出当前排列方向的整张图。导出包含节点、连线、分支文字和技能状态，不受当前缩放和平移影响。

在图的工具栏点击「查看绘图数据」。

- 「React Flow JSON」提供当前图已排版的 `nodes`、`edges` 和 `viewport`，使用 React Flow 内置节点和连线类型即可显示。
- 「Playground JSX」可复制到已安装 `@xyflow/react` 的 React 环境中作为 `App.jsx` 运行，其中包含 ELK 的原始连线路径。
- 「Mermaid」可复制到支持 Mermaid 的编辑器或 Markdown 的 `mermaid` 代码块。文本保留当前图的布局方向、分支条件、依赖连线和技能状态，由 Mermaid 计算坐标和走线。
- 「Agent 原始 JSON」保留本轮提交的设计内容。

持久化会话的设计数据和技能状态保存在 Electron 用户数据目录下，并与对应轮次一起显示在历史预览和续聊页面。

仅验证设计图链路时，可执行 `npm run start:smoke:diagram`，测试会使用内置 Mock。

## 启动与运行超时

Runtime 握手默认 30 秒。部署机器确有慢启动时，可在启动示例前设置 `LOOM_DEMO_INITIALIZE_TIMEOUT_MS=90000`。PowerShell 使用 `$env:LOOM_DEMO_INITIALIZE_TIMEOUT_MS = '90000'`。启动阶段超过 5 秒后，界面会显示当前等待的阶段，用户数据目录下的 `agent-timing.jsonl` 记录阶段耗时。

单轮交互执行预算为 5 分钟，等待用户回答或审批期间暂停。预算用完时示例自动发起取消，取消无法确认时关闭当前会话。

## 切换会话权限

在右侧「配置」的「权限模式」中选择「按需审批」或「免审批」。选择用于下一次启动会话或从历史继续会话，成功后选择器回到「按需审批」。工具栏显示当前会话实际生效的模式，包括 Runtime 降级后的结果。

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
