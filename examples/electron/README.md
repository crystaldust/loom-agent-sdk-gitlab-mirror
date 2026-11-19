# Electron 基础聊天与历史隔离示例

本目录是一个可直接构建运行的 Electron 浅色双栏桌面示例，演示在主进程接入 `@loom/agent-sdk`，通过隔离 IPC 支持流式对话、工具审批、提问交互、受控技能、历史分页、跨进程恢复、`userId` 账户隔离与退出回收。

## 目录结构导览

- `main.ts`：主进程入口，注册 IPC，通过 SDK 托管器实现会话替换、续聊和退出回收
- `preload.ts`：通过 `contextBridge` 暴露白名单 `window.agentChat` 方法
- `settings.ts`：跨平台配置读写（Windows DPAPI 加密，macOS/Linux `wx` + `0600` 原子替换）
- `index.html`：浅色双栏界面布局与右侧配置抽屉样式
- `renderer.js`：左侧账户切换与历史分页列表、只读历史预览、向上翻页、续聊与实时事件消费
- `skills/`：用于练习显式触发和模型调用的两个本地示例技能

## 安装与刷新交付包

首次安装和每次替换交付包时，都显式安装当前生成的本地 `.tgz`。

```bash
# 在仓库根目录先生成交付包（如已生成可跳过）
npm run pack:delivery

cd examples/electron
npm install --no-save --package-lock=false ../../dist/delivery/loom-agent-sdk-0.3.1.tgz
```

命令直接使用本次构建的归档，并保留仓库里的依赖清单和锁文件。锁文件可能记录同版本旧归档的完整性摘要。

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

### 3. 自动化无头冒烟测试

```bash
npm run start:smoke
```

冒烟模式使用临时用户数据、隔离家目录和工作区，完成后清理测试文件。

- 用独立的 IPC 断言验证流式增量，并等待 `run()` 返回终态。
- 窗口在文本输出和并行提问时重载，核对文本、运行中工具、全部提问卡片和已处理回执。
- 验证准入前快照、以及空快照回包前后收到新实例就绪事件时的窗口恢复。
- 用同一个 `sessionId` 替换实例，核对旧实例事件被丢弃。
- 从历史预览点击继续，核对首页消息各出现一次且没有额外历史页请求。验证游标翻页、账户隔离和释放后删除。
- 扫描技能目录并验证无效路径提示，检查首轮显式技能参数、模型调用结果和重载后恢复的技能状态。
- 验证按需审批和免审批的会话创建接线，核对工具栏显示 Runtime 生效的权限模式。

## 切换会话权限

在右侧「配置」的「权限模式」中选择「按需审批」或「免审批」。选择用于下一次启动会话或从历史继续会话，成功后选择器回到「按需审批」。工具栏显示当前会话实际生效的模式，包括 Runtime 降级后的结果。

免审批会在本机直接执行目录外的常规文件操作和 Bash，请仅在受控环境中使用。Windows 的 Bash 禁用、只读目录和敏感路径边界详见 [工具与权限](../../docs/integration/06-tools-and-permissions.md#21-permissionmode-default-与-bypasspermissions-边界说明)。

## 受控技能场景

用 `npm run start:mock` 启动应用即可用本地 SSE 服务复现以下两种调用。

1. 展开「配置」，点击「使用示例目录」填入随仓的 `skills/` 路径。也可以逐行填写自己的目录，每个技能按 `<目录>/<技能名>/SKILL.md` 组织。点击「扫描技能」可在启动会话前查看名称和告警。
2. 点击「启动会话」，在输入框上方选择 `demo-checklist`，填写参数「Linux x64 交付包」，发送「生成交付检查清单」。聊天中会显示检查对象及「已调用技能：demo-checklist（显式）」。
3. 选择「由模型按需选用」，发送「用 demo-outline 技能生成交付检查提纲」。Mock 模型会发出 `Skill` 工具请求，聊天中会显示提纲及「已调用技能：demo-outline（模型调用）」。

技能目录在新建或恢复会话时生效。清空目录后启动新会话即可取消挂载。普通模式可以保存目录配置，以便下次启动时加载。宿主接线细节见 [Electron IPC 接线与目标环境验收](../../docs/integration/10-electron-ipc-and-deployment.md)。

## 历史与凭证存储特性

- **用户切换**：左上角的下拉列表默认选中 `default`，对应 SDK 未传 `userId` 的空间。用「+」添加并选中一个用户，用「−」从列表移除当前用户并切回 `default`。示例在本机保存用户列表和当前选择，移除用户会保留其历史，重新添加同一个 User ID 即可查看。
- **对话输入与复制**：输入法组合期间的 Enter 由输入法处理，普通 Enter 发送，Shift+Enter 换行。用户和助手的消息都可通过各自的「复制」按钮复制正文。
- **历史与续聊**：左侧边栏按当前 `User ID` 分页拉取历史。点击卡片可只读预览，点击卡片上的「继续对话」或预览区横幅的「继续该会话」均通过 `manager.resumeSession()` 领取恢复后首页和游标。
- **主进程凭据安全**：Windows 通过 Electron `safeStorage`（DPAPI）加密保存并自动迁移旧明文，不可用时支持内存运行或拒绝明文保存；macOS / Linux 使用 `0600` 原子替换；`bootstrap` 返回数据仅向渲染层提供脱敏掩码。
- **二次打包提示**：打包宿主应用时须将 `@loom/agent-sdk` 设为 `external` 并配置 `asarUnpack: ["node_modules/@loom/agent-sdk/bin/**"]`；若宿主随包分发只读 `skillsDirs` 或 `domainKnowledgeDir`，须通过 `extraResources` 释放为物理目录，避免打入 `app.asar`。
