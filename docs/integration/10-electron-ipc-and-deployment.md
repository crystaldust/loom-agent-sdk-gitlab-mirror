# 10. Electron IPC 接线与目标环境验收

本章提供符合桌面安全基线的 Electron 主进程、Preload 与渲染层集成规范、凭据持久化方案、多账户历史接入模式以及上线前目标环境验收清单。

## 1. Electron 安全架构原则

1. **沙箱与上下文隔离**：`BrowserWindow` 必须启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，配置 `will-navigate` 阻断跳转与 `setWindowOpenHandler(() => ({ action: 'deny' }))` 禁止弹窗，严禁向渲染层暴露 `Node.js`、`child_process` 或原始 `ipcRenderer`。
2. **凭证绝不过 IPC 下发**：`apiKey` 仅存在于主进程与 Runtime 内存中；设置页需要展示密钥配置状态时，只返回脱敏掩码（如 `sk-1****abcd`）。
3. **验证 IPC 发送者与入参**：所有 `ipcMain.handle` 入口必须校验 `quitting` 未开始、`window` 未销毁、`event.sender === window.webContents`、`event.senderFrame === window.webContents.mainFrame` 及页面来源 URL（如严格等于打包本地 `index.html` 的 `file:` URL），并对输入对象字段做显式类型检查。
4. **退出时回收进程**：在 `before-quit` 中等待 `manager.dispose()`，由托管器处理正在创建和已经打开的会话。宿主在退出前报告回收失败。

## 2. 凭证持久化安全方案

对比源码示例 `examples/electron/main.ts` 与 `settings.ts` 采用的两平台安全存储策略：

| 平台 | 持久化策略 | 注意事项 |
|---|---|---|
| Windows | 使用 safeStorage.encryptString()（底层 DPAPI 绑定当前 Windows 用户）加密为 encryptedApiKey 存入 settings.json；存在历史明文 apiKey 时在保存阶段自动迁移为密文并清除明文 | 若系统凭据服务暂不可用（isEncryptionAvailable() 返回 false），可允许仅在内存中使用本次输入的密钥启动会话，但显式保存配置到磁盘时应拒绝明文落盘并保留原文件 |
| Linux / macOS | 使用同目录临时文件 + wx 排他创建 + 0600 权限 + fsync + 原子 rename 覆盖目标配置文件 | 无需先探查旧权限，直接通过 0600 新文件原子替换即可收紧历史宽松权限；主进程应串行执行配置读写，避免对同一文件并发 read-modify-write |

## 3. 主进程 / Preload / 渲染层接线

### 3.1 主进程与单会话托管

在主进程创建一个 `createSessionManager()`，全局注册一次 IPC 句柄。由宿主根据可信账户、工作区和凭据构造 `SessionOptions`。创建或换会话用 `manager.replaceSession(options)`，显式续聊用 `manager.resumeSession(options)` 并将返回的 `turns` 与 `nextCursor` 纳入视图回包。

| 示例通道 | 主进程行为 |
|---|---|
| agent:configure | 验证配置及发送者后新建或续聊（透传 permissionMode、domainKnowledgeDir 与 skillsDirs），同时返回状态、展示历史和分页游标 |
| agent:startup-progress | 按本次配置请求 ID 转发阶段进度。慢于 5 秒时由渲染层显示握手、建会话或恢复阶段 |
| agent:saveSettings | 校验并持久化宿主设置与凭证（不直接暴露明文密钥给渲染层） |
| agent:bootstrap | 同步采集展示历史与活动快照。回包可以附宿主配置默认值与凭据掩码 |
| agent:send / agent:run | 经 manager.getSession() 调用会话（支持可选显式 skill 触发）。send 返回接纳信息，run 返回单轮结果 |
| agent:respond / agent:cancel / agent:getState | 回填交互、请求取消或读取状态 |
| agent:listSessions / agent:getSessionMessages / agent:hasPersistedSession / agent:deletePersistedSession | 按宿主已认证账户调用历史查询与删档 API。主动删除时确认目标并遵循 SDK 的活跃锁保护 |
| agent:listSkills | 调用免 Runtime 的 listSkills({ skillsDirs }) 返回可展示技能列表与 warnings，供渲染层构建技能选择器或显式触发菜单 |

> **Electron 打包必配提醒**：
> 1. 二次打包器必须将 `@loom/agent-sdk` 声明为 `external`，并在 `electron-builder` 中配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]`（详见 [01 § 4.3](01-overview-and-architecture.md#43-二次打包与-electron-asar-配置)）。
> 2. 若应用随包分发只读 `skillsDirs` 或 `domainKnowledgeDir`，**严禁**打入 `app.asar` 虚拟归档（SDK 与 Runtime 使用原生 `statSync` / `realpathSync` / `O_NOFOLLOW` 访问，读取 ASAR 路径会报 `skills_unavailable` 或 `domain_knowledge_unavailable`），须通过 `extraResources` 释放到 `process.resourcesPath` 下的真实物理目录。

主进程的 `onEvent` 同步维护展示缓存并转发事件给受信任页面，须同时覆盖三类关键状态同步：
- 收到 `run.state('started')` 与 `message.completed` 时写入展示缓存；收到 `message.discarded` 时按 `event.messageIds` 从主进程展示缓存中删除对应条目，防止流重试或内容拦截的废弃文本在窗口重载后复活。
- 收到非 `completed` 的 `run.completed`（或读取历史 `PersistedTurn`）时，将 `result.status` 与 `error`（`[code] message`）同步记入状态提示，避免用户只看到截断文本。
- 收到 `session.state('closing')` 时立即通知界面禁用输入；收到 `session.state('closed')` 时清理主进程展示缓存。

`before-quit` 先中止传给 `SessionOptions.signal` 的启动信号，再等待 SDK 托管器回收进程。示例为交互运行设置 5 分钟执行预算，等待人工交互期间暂停，预算用尽后发起取消并按取消结果回收。

```ts
import { app } from 'electron'
import { createSessionManager } from '@loom/agent-sdk'

const manager = createSessionManager()
// Pass startupShutdown.signal to each create/replace/resume call.
const startupShutdown = new AbortController()
let quitting = false

app.on('before-quit', (event) => {
  event.preventDefault()
  if (quitting) return
  quitting = true
  startupShutdown.abort()
  void manager.dispose().then(
    () => app.exit(0),
    (error: unknown) => {
      console.error('Agent Runtime cleanup failed:', error)
      app.exit(1)
    },
  )
})
```

### 3.2 Preload 与渲染层

Preload 用 `contextBridge` 逐一暴露允许的调用和事件订阅，事件处理器仅传递业务载荷，并返回移除监听器的函数。渲染层重载或切换时先缓冲事件，再恢复主进程返回的展示历史（含非 `completed` 轮次的 `PersistedTurn.error`）与状态快照。通过 `sessionInstanceId`、`sequence` 忽略旧实例和已包含的事件，恢复全部挂起交互、在途文本、工具状态以及 `SessionState.permissionMode`、`SessionState.skills`、`activeRun.invokedSkills` 与 `lastResult.invokedSkills`；实时流中收到 `message.discarded` 时同步移除对应 DOM 节点，收到 `session.state('closing')` 时禁用发送控件。详细规则见 [05. 事件流 § 4](05-events-and-message-formats.md#4-快照与实时事件衔接)。

用户点击历史记录时用 `getSessionMessages()` 只读预览。用户确认继续对话时，示例的 `configure` 以 `resume_only` 进入 `manager.resumeSession()`，直接展示返回的首页，后续分页使用返回的游标。可运行的完整接线位于源码仓 `examples/electron/main.ts`、`preload.ts`、`renderer.js`、`settings.ts` 与 `package.json`。

### 3.3 多窗口 / 多会话扩展模式

宿主可为多个可信窗口分别持有托管器或直接持有会话。全局注册一次 IPC，在主进程按已登记窗口、账户和实例验证请求，再将事件推到对应的受信任页面。页面关闭时清理对应会话，应用退出时等待所有仍持有的会话清理完成并处理失败。

### 3.4 Docker 工作区

由主进程保存并核验 Docker 启动配置。会话创建、恢复、历史与技能扫描使用主进程选定的执行目标，历史接口同时使用该目标的 `workspaceRoot`。渲染层只传入允许的任务、分页和交互字段。向界面展示的产物使用 `RunResult.files[].path`，容器路径保留用于诊断。

按 [12 Docker 工作区接入](12-docker-workspaces.md) 准备挂载，确保 Electron 的 `asarUnpack` 暴露实际可绑定的 Linux 二进制目录。Demo 实现可在源码中的 `examples/electron` 查看。

## 4. 目标环境上线验收清单

面向客户发布前，须在目标部署环境（Linux 实机、真实打包后的 `electron-builder` 产物与目标模型端点）逐项验收（Mock 服务不能替代实机验收）：

| 验收域 | 必测项与通过判据 |
|---|---|
| 交付校验与包加载 | SHA256SUMS 校验通过；安装 tgz 后无需额外安装 zod 或 Bun 即可在 CJS 与 ESM 导入 |
| 打包与运行环境 | electron-builder 产物在目标 Linux（CPU、glibc、ELF 策略、noexec）与目标 Electron 版本正常启动；app.asar.unpacked 下 loom-runtime 与 rg 权限 0755 且可执行 |
| 模型协议与流式链路 | 对接真实模型端点验证流式输出、多工具配对、多轮对话与上下文压缩。官方 DeepSeek 生成请求显式关闭 thinking，其余兼容端点省略 thinking，均省略非标字段。SSE 中断报 stream_interrupted，鉴权、限流、请求错误与超时映射准确 |
| 凭证与隔离 | 个人 ~/.loom、~/.claude 及宿主环境变量不污染会话；环境变量与诊断日志无 apiKey 明文；Windows/Linux 配置加密或 0600 权限 |
| 基础权限与只读守卫 | workspaceRoot 与 outputDir 自动放行；domainKnowledgeDir 与 skillsDirs 严格只读且越界符号链接拒绝；受保护 ~/.loom 子树不可穿透，skillsDirs 指向受保护 ~/.loom 目录时启动/枚举直接拒绝；未配 skillsDirs 时不开放 Skill 工具 |
| default 与 bypassPermissions | default 下 Bash 每次必审、目录外写与受保护路径审批；bypassPermissions 下常规读写与 Bash 免审，且 AskUserQuestion、safetyCheck 敏感路径、只读目录写拒、~/.loom 保护与 POSIX root 无 sandbox 降级仍生效 |
| 行业资料完整链路 | domainKnowledgeDir 每轮更新生效、8KiB/16KiB 截断标记、缺失/入口异常报 domain_knowledge_unavailable、entryFiles 与 referenceFiles 清晰区分 |
| 本地技能完整链路 | listSkills 免 Runtime 枚举、context.skills 每轮重扫、Skill 工具与 input.skill 显式触发（含 disable-model-invocation）、RunResult.invokedSkills、skills_unavailable、越权 frontmatter 忽略、内联 ! shell 禁用与 extraResources 可读 |
| 交互与两阶段取消 | AskUserQuestion（单选/多选/重复 header）与审批回填状态；待交互并发 send 报 session_busy；cancel 窗口内确认与超时返回 confirmed 为 false |
| 结构化结果与自愈 | submit_result 校验 JSON 与允许目录文件；失败后同轮修正可成功；未修正强制失败；业务层二次校验 data |
| 窗口重载与进程回收 | 窗口重载恢复全部挂起交互、在途文本、工具与技能/权限状态；验证 message.discarded 不在重载后复活；创建期退出与 SIGKILL 进程树回收 |
| 会话持久化与隔离 | create_or_resume 跨进程续聊、listSessions 与 getSessionMessages 分页读压缩前全历史；userId 隔离日志/锁/产物/游标并共享 runtime；验证 session_busy、回滚、SIGKILL 补齐与 deletePersistedSession |

---

上一章：[09. 错误码参考、诊断与排错指南](09-errors-and-troubleshooting.md) | 下一章：[11. 会话历史、恢复与多账户隔离](11-session-history-and-isolation.md)
