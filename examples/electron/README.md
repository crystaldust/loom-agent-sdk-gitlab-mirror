# Electron 基础聊天与历史隔离示例

本目录是一个可直接构建运行的 Electron 浅色双栏桌面示例，演示在主进程接入 `@loom/agent-sdk` 并通过隔离 IPC 与渲染层完成流式对话、工具审批、提问交互、历史列表分页查询、跨进程恢复、`userId` 账户隔离与安全退出回收。

## 目录结构导览

- `main.ts`：Electron 主进程入口（全局单次注册 IPC、`sessionCreation` 并发锁、`userId`/历史路由、`before-quit` 回收与无头 `--smoke` 检查）
- `preload.ts`：通过 `contextBridge` 暴露白名单 `window.agentChat` 方法（共 12 个）
- `settings.ts`：跨平台配置读写（Windows DPAPI 加密，macOS/Linux `wx` + `0600` 原子替换）
- `index.html`：浅色双栏界面布局与可折叠设置抽屉样式
- `renderer.js`：左侧账户切换与历史分页列表、只读历史预览、向上翻页、续聊与实时事件消费

## 安装与刷新交付包

示例通过本地文件依赖引用 `dist/delivery/loom-agent-sdk-0.1.0.tgz`：

```bash
# 在仓库根目录先生成交付包（如已生成可跳过）
npm run pack:delivery

# 首次按当前 package-lock.json 安装依赖
cd examples/electron
npm ci
```

> 重要提示：每次重新运行 `npm run pack:delivery` 或替换新版 `.tgz` 后，版本号若未变化，仅跑普通 `npm install` 不会自动重解包本地 `.tgz`，而直接跑 `npm ci` 会因锁文件 `integrity` 哈希不匹配报错。请改用 **`npm install ../../dist/delivery/loom-agent-sdk-0.1.0.tgz`**（Windows 下用 `..\..\dist\delivery\loom-agent-sdk-0.1.0.tgz`）刷新包内容与锁文件。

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

冒烟模式在独立的临时用户数据目录、`home` 隔离目录（与真实 `~/.loom` 完全隔离）与临时工作区运行，完成后自动清理并验证：
- `disabled` 模式下 Mock SSE 流式增量与 `completed` 终态；
- `create_or_resume` 多轮落盘、按 `userId` 隔离的 `hasPersistedSession` / `listSessions` 边界；
- `getSessionMessages` `before` 游标向前翻页、`resume_only` 上下文恢复与跨账户/释放后删除校验；
- 浅色双栏界面自动渲染左侧历史卡片与点击预览、加载更早轮次交互。

## 历史与凭证存储特性

- **无需手动填 `sessionId`**：左侧边栏按当前 `User ID` 自动通过 `listSessions()` 分页拉取持久化历史，点击卡片即可免 API Key 只读预览与加载更早轮次，点击「继续对话」按 `resume_only` 恢复上下文。
- **主进程凭据安全**：Windows 通过 Electron `safeStorage`（DPAPI）加密保存并自动迁移旧明文，不可用时支持内存运行或拒绝明文保存；macOS / Linux 使用 `0600` 原子替换；`bootstrap` 返回数据仅向渲染层提供脱敏掩码。
- **二次打包提示**：打包宿主应用时须将 `@loom/agent-sdk` 设为 `external` 并配置 `asarUnpack: ["node_modules/@loom/agent-sdk/bin/**"]`。
