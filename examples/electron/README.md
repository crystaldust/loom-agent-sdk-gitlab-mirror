# Electron 基础聊天与历史隔离示例

本目录是一个可直接构建运行的 Electron 浅色双栏桌面示例，演示在主进程接入 `@loom/agent-sdk` 并通过隔离 IPC 与渲染层完成流式对话、工具审批、提问交互、历史列表分页查询、跨进程恢复、`userId` 账户隔离与安全退出回收（注：v0.3.0 新增的 `skillsDirs`、`listSkills()` 与显式 `skill` 触发接线请参考主接入文档 [10. Electron IPC 接线与目标环境验收](../../docs/integration/10-electron-ipc-and-deployment.md)，本示例暂未内置技能选择器界面）。

## 目录结构导览

- `main.ts`：主进程入口，注册 IPC，通过 SDK 托管器实现会话替换、续聊和退出回收
- `preload.ts`：通过 `contextBridge` 暴露白名单 `window.agentChat` 方法
- `settings.ts`：跨平台配置读写（Windows DPAPI 加密，macOS/Linux `wx` + `0600` 原子替换）
- `index.html`：浅色双栏界面布局与可折叠设置抽屉样式
- `renderer.js`：左侧账户切换与历史分页列表、只读历史预览、向上翻页、续聊与实时事件消费

## 安装与刷新交付包

首次安装和每次替换交付包时，都显式安装当前生成的本地 `.tgz`。

```bash
# 在仓库根目录先生成交付包（如已生成可跳过）
npm run pack:delivery

cd examples/electron
npm install --no-save --package-lock=false ../../dist/delivery/loom-agent-sdk-0.3.0.tgz
```

命令直接使用本次构建的归档，并保留仓库里的依赖清单和锁文件。锁文件可能记录同版本旧归档的完整性摘要。

## 运行方式

### 1. 内置 Mock SSE 模式（无需外部 Key）

```bash
npm run start:mock
```

### 2. 连接真实模型端点

直接运行 `npm start` 并在界面展开配置填写 API Key，或在启动前设置环境变量：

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

## 历史与凭证存储特性

- **历史与续聊**：左侧边栏按当前 `User ID` 分页拉取历史。点击卡片可只读预览，点击卡片上的「继续对话」或预览区横幅的「继续该会话」均通过 `manager.resumeSession()` 领取恢复后首页和游标。
- **主进程凭据安全**：Windows 通过 Electron `safeStorage`（DPAPI）加密保存并自动迁移旧明文，不可用时支持内存运行或拒绝明文保存；macOS / Linux 使用 `0600` 原子替换；`bootstrap` 返回数据仅向渲染层提供脱敏掩码。
- **二次打包提示**：打包宿主应用时须将 `@loom/agent-sdk` 设为 `external` 并配置 `asarUnpack: ["node_modules/@loom/agent-sdk/bin/**"]`；若宿主随包分发只读 `skillsDirs` 或 `domainKnowledgeDir`，须通过 `extraResources` 释放为物理目录，避免打入 `app.asar`。
