# 10. Electron IPC 接线与目标环境验收

本章提供符合桌面安全基线的 Electron 主进程、Preload 与渲染层集成规范、凭据持久化方案、多账户历史接入模式以及上线前目标环境验收清单。

## 1. Electron 安全架构原则

1. **沙箱与上下文隔离**：`BrowserWindow` 必须启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，配置 `will-navigate` 阻断跳转与 `setWindowOpenHandler(() => ({ action: 'deny' }))` 禁止弹窗，严禁向渲染层暴露 `Node.js`、`child_process` 或原始 `ipcRenderer`。
2. **凭证绝不过 IPC 下发**：`apiKey` 仅存在于主进程与 Runtime 内存中；设置页需要展示密钥配置状态时，只返回脱敏掩码（如 `sk-1****abcd`）。
3. **验证 IPC 发送者与入参**：所有 `ipcMain.handle` 入口必须校验 `quitting` 未开始、`window` 未销毁、`event.sender === window.webContents`、`event.senderFrame === window.webContents.mainFrame` 及页面来源 URL（如严格等于打包本地 `index.html` 的 `file:` URL），并对输入对象字段做显式类型检查。
4. **退出必回收子进程**：在 `app.on('before-quit')` 拦截立即退出，先安全等待可能正在进行中的创建 Promise（`sessionCreation.catch(() => undefined)`）再等待 `session.dispose()` 完成，最后调用 `app.exit(exitCode)`。

## 2. 凭证持久化安全方案

对比源码示例 `examples/electron/main.ts` 与 `settings.ts` 采用的两平台安全存储策略：

| 平台 | 持久化策略 | 注意事项 |
|---|---|---|
| Windows | 使用 safeStorage.encryptString()（底层 DPAPI 绑定当前 Windows 用户）加密为 encryptedApiKey 存入 settings.json；存在历史明文 apiKey 时在保存阶段自动迁移为密文并清除明文 | 若系统凭据服务暂不可用（isEncryptionAvailable() 返回 false），可允许仅在内存中使用本次输入的密钥启动会话，但显式保存配置到磁盘时应拒绝明文落盘并保留原文件 |
| Linux / macOS | 使用同目录临时文件 + wx 排他创建 + 0600 权限 + fsync + 原子 rename 覆盖目标配置文件 | 无需先探查旧权限，直接通过 0600 新文件原子替换即可收紧历史宽松权限；主进程应串行执行配置读写，避免对同一文件并发 read-modify-write |

## 3. 主进程 / Preload / 渲染层完整接线模式

### 3.1 主进程接线（全局单次注册 + 动态换会话 + 历史/账户隔离）

真实桌面产品通常支持在设置页修改模型/工作区、切换 `userId`、或从历史侧边栏恢复会话。**因此 `ipcMain.handle` 只能在 `app.whenReady()` 阶段全局注册一次**，在 handler 内读取可替换的 `session` 与并发互斥锁 `sessionCreation`（完整实现见仓库 `examples/electron/main.ts`）：

```ts
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createAgentSession,
  deletePersistedSession,
  getSessionMessages,
  hasPersistedSession,
  listSessions,
  type AgentEvent,
  type AgentSession,
  type InteractionResponse,
  type SessionPersistenceMode,
} from '@loom/agent-sdk'

let mainWindow: BrowserWindow | null = null
let session: AgentSession | null = null
let sessionCreation: Promise<void> | null = null
let quitting = false
const trustedUiUrl = pathToFileURL(join(__dirname, 'index.html')).href

function assertTrustedIpcSender(evt: IpcMainInvokeEvent): void {
  if (quitting || !mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Application window is unavailable')
  }
  const trustedFrame = mainWindow.webContents.mainFrame
  if (
    !trustedFrame ||
    evt.sender !== mainWindow.webContents ||
    evt.senderFrame !== trustedFrame ||
    evt.senderFrame?.url !== trustedUiUrl
  ) {
    throw new Error('Untrusted IPC sender frame')
  }
}

function forwardEventToRenderer(event: AgentEvent): void {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === trustedUiUrl) {
    mainWindow.webContents.send('agent:event', event)
  }
}

function assertPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object`)
  }
  return value as Record<string, unknown>
}

async function startOrResetSession(config: {
  workspaceRoot: string
  baseUrl: string
  model: string
  apiKey?: string
  domainKnowledgeDir?: string
  instructions?: string
  sessionId?: string
  userId?: string
  persistence?: SessionPersistenceMode
}) {
  if (quitting) throw new Error('Application is shutting down')
  if (sessionCreation) throw new Error('Session configuration is already in progress')

  // 生产环境应在未传 config.apiKey 时从主进程加密/0600 设置读取；渲染层无需反复传回完整密钥
  const resolvedApiKey = config.apiKey?.trim() ?? ''
  if (!resolvedApiKey) throw new Error('Missing model apiKey')

  const task = (async () => {
    const previous = session
    session = null
    if (previous) await previous.dispose()
    if (quitting) throw new Error('Application is shutting down')

    const created = await createAgentSession({
      workspaceRoot: config.workspaceRoot,
      ...(config.domainKnowledgeDir?.trim() ? { domainKnowledgeDir: config.domainKnowledgeDir.trim() } : {}),
      ...(config.instructions?.trim() ? { instructions: config.instructions.trim() } : {}),
      ...(config.sessionId !== undefined ? { sessionId: config.sessionId } : {}),
      ...(config.userId !== undefined ? { userId: config.userId } : {}),
      persistence: config.persistence ?? 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: resolvedApiKey,
        maxContextTokens: 64_000,
        maxOutputTokens: 8_192,
      },
      onEvent: forwardEventToRenderer,
    })

    if (quitting) {
      await created.dispose()
      throw new Error('Application is shutting down')
    }
    session = created
  })()

  sessionCreation = task
  try {
    await task
    return session!.getState()
  } finally {
    if (sessionCreation === task) sessionCreation = null
  }
}

export function registerAgentIpcOnce(): void {
  ipcMain.handle('agent:configure', (evt: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(input, 'configure payload')
    if (typeof raw.workspaceRoot !== 'string' || !raw.workspaceRoot.trim()) {
      throw new Error('Expected non-empty workspaceRoot')
    }
    if (typeof raw.baseUrl !== 'string' || !raw.baseUrl.trim()) {
      throw new Error('Expected non-empty baseUrl')
    }
    if (typeof raw.model !== 'string' || !raw.model.trim()) {
      throw new Error('Expected non-empty model')
    }
    return startOrResetSession(raw as Parameters<typeof startOrResetSession>[0])
  })
  ipcMain.handle('agent:send', (evt: IpcMainInvokeEvent, text: unknown) => {
    assertTrustedIpcSender(evt)
    if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty text')
    if (!session) throw new Error('Agent session is not active')
    return session.send({ text })
  })
  ipcMain.handle('agent:respond', (evt: IpcMainInvokeEvent, response: unknown) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(response, 'interaction response')
    if (typeof raw.interactionId !== 'string' || (raw.kind !== 'approval' && raw.kind !== 'question')) {
      throw new Error('Invalid interaction response payload')
    }
    if (!session) throw new Error('Agent session is not active')
    return session.respond(raw as InteractionResponse)
  })
  ipcMain.handle('agent:cancel', (evt: IpcMainInvokeEvent) => {
    assertTrustedIpcSender(evt)
    return session ? session.cancel() : { confirmed: true }
  })
  ipcMain.handle('agent:getState', (evt: IpcMainInvokeEvent) => {
    assertTrustedIpcSender(evt)
    return session ? session.getState() : null
  })
  // 历史会话列表、分页正文、存在检查与删除（免模型/支持 userId 隔离）
  ipcMain.handle('agent:listSessions', (evt: IpcMainInvokeEvent, options?: unknown) => {
    assertTrustedIpcSender(evt)
    if (options !== undefined) assertPlainRecord(options, 'listSessions options')
    return listSessions(options as Parameters<typeof listSessions>[0])
  })
  ipcMain.handle('agent:getSessionMessages', (evt: IpcMainInvokeEvent, options: unknown) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'getSessionMessages options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) throw new Error('Expected non-empty sessionId')
    return getSessionMessages(raw as Parameters<typeof getSessionMessages>[0])
  })
  ipcMain.handle('agent:hasPersistedSession', (evt: IpcMainInvokeEvent, options: unknown) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'hasPersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) throw new Error('Expected non-empty sessionId')
    return hasPersistedSession(raw as Parameters<typeof hasPersistedSession>[0])
  })
  ipcMain.handle('agent:deletePersistedSession', (evt: IpcMainInvokeEvent, options: unknown) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'deletePersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) throw new Error('Expected non-empty sessionId')
    return deletePersistedSession(raw as Parameters<typeof deletePersistedSession>[0])
  })
}

export function installBeforeQuitCleanup(): void {
  app.on('before-quit', async (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (quitting) return
    quitting = true
    let exitCode = 0
    try {
      if (sessionCreation) await sessionCreation.catch(() => undefined)
      if (session) {
        await session.dispose()
        session = null
      }
    } catch {
      exitCode = 1
    } finally {
      app.exit(exitCode)
    }
  })
}
```

### 3.2 Preload 桥接（`contextBridge` 完整白名单）

只暴露业务必需方法与类型化回调，不暴露任何原始路径覆盖字段或 `ipcRenderer`（对应源码 `examples/electron/preload.ts`）：

```ts
import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEvent,
  InteractionResponse,
  PersistedSessionSummary,
  PersistedTurn,
  ResponseReceipt,
  SessionPersistenceMode,
  SessionState,
} from '@loom/agent-sdk'

contextBridge.exposeInMainWorld('agentChat', {
  configure: (config: {
    baseUrl: string
    model: string
    apiKey?: string
    workspaceRoot: string
    domainKnowledgeDir?: string
    instructions?: string
    sessionId?: string
    userId?: string
    persistence?: SessionPersistenceMode
  }): Promise<SessionState> => ipcRenderer.invoke('agent:configure', config),
  send: (text: string): Promise<{ runId: string }> => ipcRenderer.invoke('agent:send', text),
  respond: (response: InteractionResponse): Promise<ResponseReceipt> => ipcRenderer.invoke('agent:respond', response),
  cancel: (): Promise<{ confirmed: boolean }> => ipcRenderer.invoke('agent:cancel'),
  getState: (): Promise<SessionState | null> => ipcRenderer.invoke('agent:getState'),
  listSessions: (options?: {
    limit?: number
    cursor?: string
    userId?: string
  }): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> =>
    ipcRenderer.invoke('agent:listSessions', options),
  getSessionMessages: (options: {
    sessionId: string
    userId?: string
    before?: string
    limitTurns?: number
  }): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }> =>
    ipcRenderer.invoke('agent:getSessionMessages', options),
  hasPersistedSession: (options: { sessionId: string; userId?: string }): Promise<boolean> =>
    ipcRenderer.invoke('agent:hasPersistedSession', options),
  deletePersistedSession: (options: { sessionId: string; userId?: string }): Promise<boolean> =>
    ipcRenderer.invoke('agent:deletePersistedSession', options),
  onEvent: (listener: (event: AgentEvent) => void): (() => void) => {
    const handler = (_evt: unknown, event: AgentEvent) => listener(event)
    ipcRenderer.on('agent:event', handler)
    return () => ipcRenderer.removeListener('agent:event', handler)
  },
})
```

> 与完整仓库示例的差异说明：为突出主线结构，上方 § 3.1/§ 3.2 省略了本机设置读写、刷新缓存与上下文上限覆盖；完整可运行的 12 通道实现见 `examples/electron/main.ts` 与 `examples/electron/preload.ts`（额外包含 `bootstrap`、`saveSettings`、主进程加密/0600 密钥持久化——渲染层留空即可沿用已存密钥、恢复会话时同步回填 `chatHistory` 及 `maxContextTokens`/`maxOutputTokens` 参数）。
>
> 渲染层实践要点（参考 `examples/electron/renderer.js`）：
> - 页面组件卸载时必须调用 `onEvent()` 返回的清理函数，防止 HMR 或页面切换叠加重复监听。
> - 点击左侧历史列表项推荐先走 `getSessionMessages({ limitTurns, before })` 只读预览（无需启动 Runtime，也不打断后台闲置会话）；用户点「继续对话」时才以 `persistence: 'resume_only'` 调用 `configure()` 接管续聊，并在发送前禁用当前活跃会话卡片的删除按钮。

### 3.3 多窗口 / 多会话扩展模式

同时打开多个工作区页签或窗口时，同样在主进程全局注册一次 `ipcMain.handle`，并在请求体显式携带 `sessionId`：

1. 主进程维护 `Map<string, { session: AgentSession; ownerWebContentsId: number }>`，以及已注册的受信任业务窗口映射。
2. 收到 IPC 请求时，**将上文单窗口版 `evt.sender !== mainWindow.webContents` 改为在已注册窗口表中验证发送者 `webContents`、`mainFrame` 与本地 `trustedUiUrl` 来源**，并核对 `event.sender.id === entry.ownerWebContentsId`（避免次窗口请求被单窗口守卫误拦截）。
3. 推流时按 `sessionId` 路由给归属 `webContents`（`AgentEvent` 已附带 `sessionId`）。
4. 单个页签销毁时调用对应 `session.dispose()` 并从 `Map` 移除；`before-quit` 时使用 `Promise.allSettled()` 并行销毁所有剩余会话。

## 4. 目标环境上线验收清单

面向客户发布前，须在目标部署环境（Linux 实机、真实打包后的 `electron-builder` 产物与目标模型端点）逐项验收（Mock 服务不能替代实机验收）：

| 验收域 | 必测项与通过判据 |
|---|---|
| 交付校验与包加载 | SHA256SUMS 校验通过；安装 tgz 后无需额外安装 zod 或 Bun 即可在 CJS 与 ESM 导入 |
| 打包与运行环境 | electron-builder 产物在目标 Linux（含 CPU、glibc、ELF 策略、noexec）与目标 Electron 版本正常启动；app.asar.unpacked 下的 loom-runtime 与 rg 权限 0755 且可执行 |
| 模型协议与流式链路 | 对接真实模型端点：验证流式文本输出、单轮多工具配对、多轮对话与上下文压缩；验证请求无 thinking 与非标字段；验证 SSE 中断准确返回 stream_interrupted；验证 401/429/400/超时映射 |
| 凭证与隔离 | 确认个人 ~/.loom、~/.claude 及宿主环境变量不污染会话；验证环境变量与诊断日志无 apiKey 明文；验证 Windows/Linux 配置加密或 0600 权限 |
| 工具与权限边界 | 验证 workspaceRoot 与 outputDir 自动允许；验证 domainKnowledgeDir 只读与越界符号链接拒绝；验证 default 下 Bash 每次必审及目录外写/受保护目录拒访；若启用 bypassPermissions，验证常规文件读写与 Bash 免审且 AskUserQuestion、safetyCheck 敏感路径、domainKnowledgeDir 写拒、~/.loom 受保护状态及 root 无 sandbox 降级仍生效 |
| 行业资料完整链路 | 验证 domainKnowledgeDir 每轮更新生效、8KiB/16KiB 截断标记、缺失/不可读或入口文档异常报 domain_knowledge_unavailable、entryFiles 与 referenceFiles 区分 |
| 交互与两阶段取消 | 验证 AskUserQuestion（单选/多选/重复 header）与审批回填状态；验证等待交互期间并发 send 报 session_busy；验证 cancel 窗口内确认与超时返回 confirmed 为 false |
| 结构化结果与自愈 | 验证 submit_result 校验 JSON 与允许目录文件；验证失败后同轮修正可成功；验证未修正提交强制失败；业务层二次校验 data |
| 窗口重载与进程回收 | 验证重载后结合历史接口与 getState() 恢复界面与挂起交互；验证 before-quit 与主进程被 SIGKILL 强杀后子进程树零残留 |
| 会话持久化与隔离 | 验证默认 create_or_resume 跨进程重启接续多轮、listSessions 与 getSessionMessages 分页读取压缩前全历史；验证可选 userId 在默认空间与多账户间的日志、锁、产物、游标隔离及共享 runtime 目录；验证 session_busy、回滚、SIGKILL 补齐与 deletePersistedSession |

---

上一章：[09. 错误码参考、诊断与排错指南](09-errors-and-troubleshooting.md) | 下一章：[11. 会话历史、恢复与多账户隔离](11-session-history-and-isolation.md)
