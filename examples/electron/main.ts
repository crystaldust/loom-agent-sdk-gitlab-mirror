import { app, BrowserWindow, clipboard, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createSessionManager,
  deletePersistedSession,
  getSessionMessages,
  hasPersistedSession,
  listSessions,
  listSkills,
  type AgentEvent,
  type AgentSession,
  type InteractionResponse,
  type PersistedTurn,
  type RunInput,
  type SessionOptions,
  type SessionPermissionMode,
  type SessionPersistenceMode,
  type SessionState,
  type SkillsStatus,
} from '@loom/agent-sdk'
import { isSkillDirectoryList, loadSettings, saveSettingsFile, type SavedSettings } from './settings'
import { checkSkillsDemo } from './skills-smoke'

interface ChatRecord {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  runId?: string
  status?: string
}

export interface SessionStartInput {
  baseUrl: string
  model: string
  apiKey: string
  workspaceRoot: string
  domainKnowledgeDir?: string
  skillsDirs?: string[]
  instructions?: string
  sessionId?: string
  userId?: string
  permissionMode?: SessionPermissionMode
  persistence?: SessionPersistenceMode
  maxContextTokens?: number
  maxOutputTokens?: number
}

interface SessionView {
  sessionState: SessionState | null
  history: ChatRecord[]
  nextCursor: string | null
  userId?: string
  initialSkills?: SkillsStatus
}

export type ConfiguredSessionState = SessionView & { sessionState: SessionState; savedApiKeyMask?: string }

let mainWindow: BrowserWindow | null = null
const manager = createSessionManager()
let liveChat: Omit<SessionView, 'sessionState' | 'history'> & {
  session: AgentSession
  sessionInstanceId: string
  history: Map<string, ChatRecord>
} | undefined
let mockServer: Server | null = null
let mockServerUrl: string | null = null
let releaseSmokeStream: (() => void) | undefined
let beforeSmokeBootstrapReply: ((view: SessionView) => Promise<void>) | undefined
let smokeHistoryPageReads = 0
let quitting = false
let quitCode = 0
const smokeMode = process.argv.includes('--smoke') || process.env.LOOM_ELECTRON_SMOKE === '1'
const smokeReloadPrompt = 'Reload an active Electron turn'
const smokePartialText = 'The assistant is streaming before reload. '
const smokeFullText = smokePartialText + 'Both questions should survive.'
const useMock = smokeMode || process.argv.includes('--mock') || process.env.LOOM_DEMO_MOCK_SSE === '1'
const demoSkillsDir = join(__dirname, '..', 'skills')
const mockOutlineToolIdPrefix = 'mock_demo_outline_'
const smokeDirectory = smokeMode
  ? mkdtempSync(join(tmpdir(), 'loom-electron-smoke-')) : undefined
if (smokeDirectory) app.setPath('userData', smokeDirectory)

async function ensureMockSseServer(): Promise<string> {
  if (mockServerUrl) return mockServerUrl
  mockServer = createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200).end()
      return
    }
    if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(Buffer.from(c)))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role: string; content: unknown }>
          tools?: Array<{ name: string }>
        }
        const lastMsg = body.messages?.[body.messages.length - 1]
        const blocks = Array.isArray(lastMsg?.content)
          ? lastMsg.content as Array<{ type?: string; text?: string; tool_use_id?: string; is_error?: boolean }>
          : undefined
        const textPreview =
          typeof lastMsg?.content === 'string'
            ? lastMsg.content
            : blocks
              ? blocks.filter(block => block.type === 'text').at(-1)?.text ?? ''
              : JSON.stringify(lastMsg?.content ?? '').slice(0, 120)

        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        const sendEvt = (ev: string, data: object) =>
          res.write(`event: ${ev}\ndata: ${JSON.stringify({ type: ev, ...data })}\n\n`)
        const finish = (stopReason: 'tool_use' | 'end_turn') => {
          sendEvt('message_delta', {
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage: { output_tokens: 18 },
          })
          sendEvt('message_stop', {})
          res.end()
        }
        const sendTextDelta = (text: string) => sendEvt('content_block_delta', {
          index: 0, delta: { type: 'text_delta', text },
        })
        const sendToolUse = (index: number, id: string, name: string, input: object) => {
          sendEvt('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
          sendEvt('content_block_delta', {
            index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
          })
          sendEvt('content_block_stop', { index })
        }

        sendEvt('message_start', {
          type: 'message_start',
          message: {
            id: `msg_${Date.now()}`,
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 42, output_tokens: 1 },
          },
        })
        sendEvt('content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        if (smokeMode && textPreview === smokeReloadPrompt) {
          sendTextDelta(smokePartialText)
          const release = () => {
            releaseSmokeStream = undefined
            if (res.destroyed) return
            sendTextDelta(smokeFullText.slice(smokePartialText.length))
            sendEvt('content_block_stop', { index: 0 })
            for (const index of [1, 2]) {
              sendToolUse(index, `smoke_question_${index}`, 'AskUserQuestion', { questions: [{
                question: `Smoke question ${index}?`,
                header: `Smoke ${index}`,
                multiSelect: false,
                options: [{ label: 'Continue', description: 'Continue the smoke run' }, { label: 'Stop', description: 'Stop here' }],
              }] })
            }
            finish('tool_use')
          }
          releaseSmokeStream = release
          res.once('close', () => {
            if (releaseSmokeStream === release) releaseSmokeStream = undefined
          })
          return
        }
        const outlineResult = blocks?.find(
          block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockOutlineToolIdPrefix),
        )
        if (!outlineResult && textPreview.trim() === '用 demo-outline 技能生成交付检查提纲'
          && body.tools?.some(tool => tool.name === 'Skill')) {
          sendTextDelta('正在读取提纲技能。')
          sendEvt('content_block_stop', { index: 0 })
          sendToolUse(1, mockOutlineToolIdPrefix + randomUUID(), 'Skill', { skill: 'demo-outline' })
          finish('tool_use')
          return
        }
        let reply = `[Mock DeepSeek via @loom/agent-sdk] 已收到消息：${textPreview}`
        if (outlineResult) {
          reply = outlineResult.is_error ? 'Mock 模型未能读取 demo-outline。' : '交付检查提纲：构建产物、校验完整性、验证运行。'
        } else if (textPreview.includes('<invoked_skill ')) {
          const checklist = textPreview.match(/<invoked_skill name="demo-checklist"[^>]*>([\s\S]*?)<\/invoked_skill>/)?.[1]
          const checklistTarget = checklist?.match(/^检查对象：([^\r\n]*)/m)?.[1]?.trim()
          reply = checklistTarget
            ? `检查对象：${checklistTarget}\n- 核对版本与安装包\n- 校验摘要\n- 运行冒烟测试`
            : 'Mock 模型已收到显式技能上下文。'
        }
        const mid = Math.ceil(reply.length / 2)
        sendTextDelta(reply.slice(0, mid))
        setTimeout(() => {
          sendTextDelta(reply.slice(mid))
          sendEvt('content_block_stop', { index: 0 })
          finish('end_turn')
        }, 60)
      })
      return
    }
    res.writeHead(404).end()
  })

  await new Promise<void>((resolveListen) => mockServer!.listen(0, '127.0.0.1', () => resolveListen()))
  const addr = mockServer.address() as { port: number }
  mockServerUrl = `http://127.0.0.1:${addr.port}/anthropic`
  return mockServerUrl
}

const trustedUiUrl = pathToFileURL(join(__dirname, 'index.html')).href

function forwardEventToRenderer(event: AgentEvent): void {
  if (!liveChat || event.sessionInstanceId !== liveChat.sessionInstanceId) return
  if (event.type === 'run.state' && event.status === 'started' && event.userMessage) {
    const { messageId: id, text } = event.userMessage
    liveChat.history.set(id, { id, role: 'user', text, runId: event.runId })
  } else if (event.type === 'message.completed') {
    liveChat.history.set(event.messageId, {
      id: event.messageId,
      role: 'assistant',
      text: event.text,
      runId: event.runId,
    })
  } else if (event.type === 'message.discarded') {
    for (const id of event.messageIds) {
      liveChat.history.delete(id)
    }
  } else if (event.type === 'run.completed' && event.result.status !== 'completed') {
    liveChat.history.set(`status-${event.runId}`, {
      id: `status-${event.runId}`,
      role: 'system',
      text: `Run ${event.result.status}${event.result.error ? `: [${event.result.error.code}] ${event.result.error.message}` : ''}`,
      runId: event.runId,
      status: event.result.status,
    })
  } else if (event.type === 'session.state' && event.state === 'closed') {
    liveChat = undefined
  }

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === trustedUiUrl) {
    mainWindow.webContents.send('agent:event', event)
  }
}

function getSessionViewState(): SessionState | null {
  const session = manager.getSession()
  const state = (session ?? liveChat?.session)?.getState()
  return state && (session || state.lifecycle === 'unavailable') ? state : null
}

function captureSessionView(): SessionView {
  const sessionState = getSessionViewState()
  if (!sessionState || !liveChat || liveChat.sessionInstanceId !== sessionState.sessionInstanceId) {
    return { sessionState: null, history: [], nextCursor: null }
  }
  return {
    sessionState,
    history: [...liveChat.history.values()],
    nextCursor: liveChat.nextCursor,
    userId: liveChat.userId,
    initialSkills: liveChat.initialSkills,
  }
}

function historyRecords(turns: PersistedTurn[]): Map<string, ChatRecord> {
  const records = new Map<string, ChatRecord>()
  for (const { runId, status, messages, error } of turns) {
    for (const { messageId: id, role, text } of messages) {
      records.set(id, { id, role, text, runId })
    }
    if (status !== 'completed') {
      const id = `status-${runId}`
      const detail = error ? ` ([${error.code}] ${error.message})` : ''
      records.set(id, { id, role: 'system', text: `历史轮次状态: ${status}${detail}`, runId, status })
    }
  }
  return records
}

function requireSession() {
  const session = manager.getSession()
  if (!session) throw new Error('请先点击“启动会话”初始化 AgentSession')
  return session
}

const ELECTRON_USER_ID_UNSAFE_PATTERN = /[\u0000-\u001f\u007f-\u009f\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069]/
const ELECTRON_LONE_SURROGATE_PATTERN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/

function assertOptionalUserIdInput(raw: unknown): void {
  if (raw === undefined) return
  if (
    typeof raw !== 'string' ||
    ELECTRON_LONE_SURROGATE_PATTERN.test(raw) ||
    !raw.trim() ||
    ELECTRON_USER_ID_UNSAFE_PATTERN.test(raw) ||
    Buffer.byteLength(raw, 'utf8') > 1024
  ) {
    throw new Error('userId 必须为合法的非空字符串（不含控制字符，UTF-8 不超过 1024 字节）')
  }
}

function assertOptionalSessionIdInput(raw: unknown): void {
  if (raw === undefined) return
  if (
    typeof raw !== 'string' ||
    !/^[a-z0-9_-]{1,64}$/.test(raw) ||
    /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])$/i.test(raw)
  ) {
    throw new Error('sessionId 格式非法（须为 1–64 位小写字母、数字、下划线或连字符，且非保留系统名）')
  }
}

async function configureSession(config: SessionStartInput, persistSettings: boolean): Promise<ConfiguredSessionState> {
  assertOptionalUserIdInput(config.userId)
  assertOptionalSessionIdInput(config.sessionId)
  const { sessionId, userId } = config
  const skillsDirs = config.skillsDirs?.length ? config.skillsDirs : undefined
  const options: SessionOptions = {
    workspaceRoot: config.workspaceRoot,
    domainKnowledgeDir: config.domainKnowledgeDir?.trim() || undefined,
    skillsDirs,
    instructions: config.instructions?.trim() || undefined,
    sessionId,
    userId,
    permissionMode: config.permissionMode,
    model: {
      protocol: 'anthropic-messages',
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.apiKey,
      maxContextTokens: config.maxContextTokens ?? 64_000,
      maxOutputTokens: config.maxOutputTokens ?? 8_192,
      requestTimeoutMs: 120_000,
    },
    onEvent: forwardEventToRenderer,
  }
  const persistence = config.persistence ?? (smokeMode ? 'disabled' : 'create_or_resume')
  if (persistence === 'resume_only' && sessionId === undefined) {
    throw new Error('持久化续聊须提供 sessionId')
  }
  const initialSkills = skillsDirs ? await listSkills({ skillsDirs }) : undefined
  const resumed = persistence === 'resume_only'
    ? await manager.resumeSession({ ...options, sessionId: sessionId!, historyLimitTurns: 50 })
    : undefined
  const session = resumed?.session ?? await manager.replaceSession({ ...options, persistence })

  try {
    // A normal create_or_resume call can also open an existing journal. Explicit resume
    // already supplied this page while holding the journal lock.
    const page = resumed ?? (session.getState().persistence?.restored
      ? await getSessionMessages({ sessionId: session.sessionId, userId, limitTurns: 50 }).catch(() => ({ turns: [], nextCursor: null }))
      : { turns: [], nextCursor: null })
    if (quitting || manager.getSession() !== session) throw new Error('会话配置已失效')
    const sessionState = session.getState()
    const history = historyRecords(page.turns)
    const saved = persistSettings && saveSettings({
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.apiKey,
      workspaceRoot: config.workspaceRoot,
      domainKnowledgeDir: config.domainKnowledgeDir,
      skillsDirs: config.skillsDirs,
    }, { allowEphemeralKey: true })
    liveChat = {
      session, sessionInstanceId: sessionState.sessionInstanceId, history, nextCursor: page.nextCursor, userId, initialSkills,
    }
    return {
      sessionState, history: [...history.values()], nextCursor: page.nextCursor, userId, initialSkills,
      ...(saved ? { savedApiKeyMask: maskApiKey(config.apiKey) } : {}),
    }
  } catch (err) {
    if (!quitting && manager.getSession() === session) await manager.closeSession()
    throw err
  }
}

function getSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function loadSavedSettings(): SavedSettings {
  if (smokeMode) return {}
  const settings = loadSettings(getSettingsPath())
  if (process.platform === 'win32' && settings.encryptedApiKey) {
    delete settings.apiKey
    try {
      if (safeStorage.isEncryptionAvailable()) {
        settings.apiKey = safeStorage.decryptString(Buffer.from(settings.encryptedApiKey, 'base64'))
      }
    } catch {
      // Credentials from another Windows account may require a fresh key.
    }
  }
  return settings
}

function saveSettings(next: SavedSettings, { allowEphemeralKey = false } = {}): boolean {
  if (smokeMode) return false
  const path = getSettingsPath()
  const prev = loadSettings(path)
  const merged: SavedSettings = {
    baseUrl: next.baseUrl?.trim() || prev.baseUrl,
    model: next.model?.trim() || prev.model,
    apiKey: next.apiKey?.trim() || prev.apiKey,
    encryptedApiKey: prev.encryptedApiKey,
    workspaceRoot: next.workspaceRoot?.trim() || prev.workspaceRoot,
    domainKnowledgeDir:
      next.domainKnowledgeDir !== undefined ? next.domainKnowledgeDir.trim() : prev.domainKnowledgeDir,
    skillsDirs: next.skillsDirs ?? prev.skillsDirs,
  }
  if (process.platform === 'win32' && merged.apiKey) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        merged.encryptedApiKey = safeStorage.encryptString(merged.apiKey).toString('base64')
        delete merged.apiKey
      }
    } catch {
      // Report the save failure without including credential details.
    }
    if (merged.apiKey) {
      if (allowEphemeralKey) return false
      throw new Error('Windows 无法加密 API Key，未写入配置文件')
    }
  }
  saveSettingsFile(path, merged)
  return true
}

function maskApiKey(key?: string): string {
  if (!key) return ''
  if (key.length <= 8) return '****'
  return `${key.slice(0, 4)}****${key.slice(-4)}`
}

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

function assertPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object`)
  }
  return value as Record<string, unknown>
}

function assertOptionalStringFields(raw: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of keys) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      throw new Error(`Invalid ${key}: expected string`)
    }
  }
}

function readSkillsDirs(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!isSkillDirectoryList(value)) throw new Error('Invalid skillsDirs: expected an array of non-empty directory paths')
  return value.map(dir => dir.trim())
}

function readRunInput(value: unknown): RunInput {
  if (typeof value === 'string') return { text: value }
  const raw = assertPlainRecord(value, 'run input')
  if (typeof raw.text !== 'string' || Object.keys(raw).some(key => key !== 'text' && key !== 'skill')) {
    throw new Error('Invalid run input: expected text and optional skill')
  }
  if (raw.skill === undefined || typeof raw.skill === 'string') return { text: raw.text, skill: raw.skill }
  const skill = assertPlainRecord(raw.skill, 'skill invocation')
  assertOptionalStringFields(skill, ['args'])
  if (typeof skill.name !== 'string' || Object.keys(skill).some(key => key !== 'name' && key !== 'args')) {
    throw new Error('Invalid skill invocation: expected name and optional args')
  }
  return { text: raw.text, skill: { name: skill.name, args: typeof skill.args === 'string' ? skill.args : undefined } }
}

function registerIpc(): void {
  ipcMain.handle('agent:bootstrap', async (evt) => {
    assertTrustedIpcSender(evt)
    const saved = loadSavedSettings()
    const defaultWorkspace =
      (smokeDirectory ? join(smokeDirectory, 'workspace') : undefined) ||
      saved.workspaceRoot || process.env.LOOM_WORKSPACE_ROOT || join(app.getPath('temp'), 'loom-electron-chat-ws')
    mkdirSync(defaultWorkspace, { recursive: true })
    const baseUrl = useMock
      ? await ensureMockSseServer()
      : saved.baseUrl || process.env.DEEPSEEK_ANTHROPIC_BASE_URL || 'https://api.deepseek.com/anthropic'
    const presetKey = saved.apiKey || process.env.DEEPSEEK_API_KEY || ''

    const view = {
      defaults: {
        baseUrl,
        model: saved.model || process.env.DEEPSEEK_MODEL || 'deepseek-chat',
        hasSavedApiKey: Boolean(saved.apiKey),
        apiKeyMask: maskApiKey(presetKey),
        hasPresetKey: useMock || Boolean(presetKey),
        workspaceRoot: defaultWorkspace,
        domainKnowledgeDir: saved.domainKnowledgeDir ?? process.env.LOOM_DOMAIN_KNOWLEDGE_DIR ?? '',
        skillsDirs: saved.skillsDirs ?? [],
        demoSkillsDir,
        mockMode: useMock,
      },
      ...captureSessionView(),
    }
    if (beforeSmokeBootstrapReply) {
      const action = beforeSmokeBootstrapReply
      beforeSmokeBootstrapReply = undefined
      await action(view)
    }
    return view
  })

  ipcMain.handle('agent:saveSettings', async (evt, input: Partial<SessionStartInput>) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(input, 'settings payload')
    assertOptionalStringFields(raw, ['baseUrl', 'model', 'apiKey', 'workspaceRoot', 'domainKnowledgeDir'])
    saveSettings({ ...raw, skillsDirs: readSkillsDirs(raw.skillsDirs) } as SavedSettings)
    const saved = loadSavedSettings()
    return {
      hasSavedApiKey: Boolean(saved.apiKey),
      apiKeyMask: maskApiKey(saved.apiKey),
    }
  })

  ipcMain.handle('agent:listSkills', async (evt, paths: unknown) => {
    assertTrustedIpcSender(evt)
    const skillsDirs = readSkillsDirs(paths)
    if (!skillsDirs?.length) throw new Error('请至少填写一个技能目录')
    return listSkills({ skillsDirs })
  })

  ipcMain.handle('agent:copyMessage', (evt, text: unknown) => {
    assertTrustedIpcSender(evt)
    if (typeof text !== 'string') throw new Error('复制内容必须是文本')
    clipboard.writeText(text)
  })

  ipcMain.handle('agent:configure', async (evt, input: SessionStartInput) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(input, 'configure payload')
    if (typeof raw.model !== 'string' || !raw.model.trim()) {
      throw new Error('请填写有效的 Model')
    }
    if (typeof raw.workspaceRoot !== 'string' || !raw.workspaceRoot.trim()) {
      throw new Error('请填写有效的工作区目录')
    }
    const permissionMode = raw.permissionMode
    if (permissionMode !== undefined && permissionMode !== 'default' && permissionMode !== 'bypassPermissions') {
      throw new Error('permissionMode 必须为 default 或 bypassPermissions')
    }
    const typedInput = raw as unknown as SessionStartInput
    const saved = loadSavedSettings()
    const resolvedBaseUrl =
      typeof typedInput.baseUrl === 'string' && typedInput.baseUrl.trim()
        ? typedInput.baseUrl.trim()
        : useMock
          ? await ensureMockSseServer()
          : saved.baseUrl || 'https://api.deepseek.com/anthropic'
    const resolvedKey =
      (typeof typedInput.apiKey === 'string' ? typedInput.apiKey.trim() : '') ||
      saved.apiKey ||
      process.env.DEEPSEEK_API_KEY ||
      (useMock ? 'sk-mock-demo' : '')
    if (!resolvedKey) {
      throw new Error('请填写 API Key 或设置 DEEPSEEK_API_KEY')
    }
    return configureSession({
      ...typedInput,
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedKey,
      skillsDirs: readSkillsDirs(raw.skillsDirs),
      permissionMode,
    }, !useMock)
  })

  ipcMain.handle('agent:send', async (evt, input: unknown) => {
    assertTrustedIpcSender(evt)
    return requireSession().send(readRunInput(input))
  })

  ipcMain.handle('agent:run', async (evt, input: unknown) => {
    assertTrustedIpcSender(evt)
    return requireSession().run(readRunInput(input))
  })

  ipcMain.handle('agent:respond', async (evt, response: InteractionResponse) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(response, 'interaction response')
    if (typeof raw.interactionId !== 'string' || (raw.kind !== 'approval' && raw.kind !== 'question')) {
      throw new Error('Invalid interaction response payload')
    }
    return requireSession().respond(response)
  })

  ipcMain.handle('agent:cancel', async (evt) => {
    assertTrustedIpcSender(evt)
    return manager.getSession()?.cancel() ?? { confirmed: true }
  })

  ipcMain.handle('agent:getState', async (evt) => {
    assertTrustedIpcSender(evt)
    return getSessionViewState()
  })

  ipcMain.handle('agent:listSessions', async (evt, options?: { limit?: number; cursor?: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    if (options !== undefined) assertPlainRecord(options, 'listSessions options')
    return listSessions(options)
  })

  ipcMain.handle(
    'agent:getSessionMessages',
    async (evt, options: { sessionId: string; userId?: string; before?: string; limitTurns?: number }) => {
      assertTrustedIpcSender(evt)
      const raw = assertPlainRecord(options, 'getSessionMessages options')
      if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
        throw new Error('Expected non-empty sessionId')
      }
      if (smokeMode) smokeHistoryPageReads++
      return getSessionMessages(options)
    },
  )

  ipcMain.handle('agent:hasPersistedSession', async (evt, options: { sessionId: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'hasPersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      throw new Error('Expected non-empty sessionId')
    }
    return hasPersistedSession(options)
  })

  ipcMain.handle('agent:deletePersistedSession', async (evt, options: { sessionId: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'deletePersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      throw new Error('Expected non-empty sessionId')
    }
    return deletePersistedSession(options)
  })
}

async function waitForSmokeUi(window: BrowserWindow, condition: string, label: string): Promise<void> {
  await window.webContents.executeJavaScript(`
    (async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (${condition}) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(${JSON.stringify('Timed out waiting for UI: ' + label)});
    })()
  `)
}

async function checkInFlightReload(window: BrowserWindow, workspaceRoot: string, baseUrl: string): Promise<void> {
  const options: SessionStartInput = {
    baseUrl, workspaceRoot,
    model: 'deepseek-chat',
    apiKey: 'sk-electron-smoke',
    sessionId: 'smoke-reload',
    persistence: 'disabled',
  }
  const reload = () => window.loadFile(join(__dirname, 'index.html'))
  const countText = (selector: string, text: string) =>
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(node => node.textContent === ${JSON.stringify(text)}).length`
  const singleUser = countText('#messages .msg.user .msg-text', smokeReloadPrompt) + ' === 1'
  const partialAssistant = countText('#messages .msg.assistant .msg-text', smokePartialText) + ' === 1'
  const fullAssistant = countText('#messages .msg.assistant .msg-text', smokeFullText) + ' === 1'
  const running = '!document.getElementById("cancelBtn").disabled'
  const pendingTwo = 'document.querySelectorAll("#messages [data-interaction-id]").length === 2'

  const first = await configureSession(options, false)
  beforeSmokeBootstrapReply = async ({ sessionState }) => {
    if (!sessionState) throw new Error('Missing session for pre-admission snapshot')
    // A rejected admission settles the old page's IPC promise without a live event.
    sessionState.persistence.mode = 'create_or_resume'
    sessionState.activeRun = {
      runId: 'unadmitted-smoke-run', status: 'admitting', phase: 'admitting', assistantMessages: [],
      activeTools: [], compacting: false, pendingInteractions: [], referenceFiles: [], invokedSkills: [],
    }
  }
  await reload()
  await waitForSmokeUi(window, [
    '!document.getElementById("sendBtn").disabled',
    '!document.getElementById("newSessionBtn").disabled',
    'document.getElementById("cancelBtn").disabled',
  ].join(' && '), 'pre-admission snapshot does not lock controls after reload')
  const session = requireSession()
  const runResult = session.run({ text: smokeReloadPrompt })
  void runResult.catch(() => {}) // The renderer may fail before reaching the result await below.
  try {
    await waitForSmokeUi(window, [singleUser, partialAssistant, running].join(' && '), 'first in-flight delta')
    const runId = session.getState().activeRun?.runId
    if (!releaseSmokeStream || !runId) throw new Error('Stream never reached the reload checkpoint')
    await reload()
    await waitForSmokeUi(window, [singleUser, partialAssistant, running].join(' && '), 'partial text restored after reload')
    releaseSmokeStream()
    await waitForSmokeUi(window, [fullAssistant, pendingTwo].join(' && '), 'two concurrent questions')
    await reload()
    const twoTools = countText('#messages .msg.system', '执行工具: AskUserQuestion') + ' === 2'
    await waitForSmokeUi(window, [singleUser, fullAssistant, pendingTwo, twoTools, running].join(' && '), 'questions and tools restored after reload')
    const question = session.getState().activeRun?.pendingInteractions[0]
    if (question?.kind !== 'question') throw new Error('The first pending interaction was not a question')
    beforeSmokeBootstrapReply = async () => {
      const receipt = await session.respond({
        kind: 'question', interactionId: question.interactionId,
        answers: Object.fromEntries(question.questions.map(({ id }) => [id, 'Continue'])),
      })
      if (receipt.status !== 'applied') throw new Error('Buffered resolution was not applied')
    }
    await reload()
    await waitForSmokeUi(window, 'document.querySelectorAll("#messages [data-interaction-id]").length === 1', 'resolution newer than the outstanding snapshot')
    await window.webContents.executeJavaScript(`
      Array.from(document.querySelectorAll('#messages [data-interaction-id] button'))
        .find(button => button.textContent === 'Continue').click()
    `)
    const result = await runResult
    if (result.status !== 'completed' || result.runId !== runId) throw new Error('Reload interrupted the original run')
    await reload()
    await waitForSmokeUi(window, [singleUser, fullAssistant, '!document.getElementById("sendBtn").disabled'].join(' && '), 'completed history visible after reload')

    const replacement = await configureSession(options, false)
    if (replacement.sessionState.sessionInstanceId === first.sessionState.sessionInstanceId) {
      throw new Error('Replacing the same sessionId reused the previous instance identity')
    }
    await reload()
    await waitForSmokeUi(window, '!document.getElementById("sendBtn").disabled', 'replacement attached')
    window.webContents.send('agent:event', {
      type: 'message.delta', sessionId: first.sessionState.sessionId,
      sessionInstanceId: first.sessionState.sessionInstanceId, sequence: session.getState().sequence + 1,
      runId, timestamp: Date.now(), messageId: 'stale-only', delta: 'Stale instance event',
    } satisfies AgentEvent)
    const replacementText = 'Text from the replacement instance'
    const replacementRun = await requireSession().run({ text: replacementText })
    if (replacementRun.status !== 'completed') throw new Error('Replacement run could not complete')
    await waitForSmokeUi(window, [
      countText('#messages .msg.user .msg-text', replacementText) + ' === 1',
      countText('#messages .msg.assistant .msg-text', replacementRun.text) + ' === 1',
    ].join(' && '), 'replacement events delivered')
    const staleShown = await window.webContents.executeJavaScript('document.getElementById("messages").textContent.includes("Stale instance event")')
    if (staleShown) throw new Error('Renderer displayed an event from the previous session instance')

    const canSend = '!document.getElementById("sendBtn").disabled'
    for (const readyBeforeReply of [true, false]) {
      await manager.closeSession()
      beforeSmokeBootstrapReply = async ({ sessionState }) => {
        if (sessionState) throw new Error('Expected an empty bootstrap snapshot before opening a session')
        if (readyBeforeReply) {
          await configureSession(options, false)
          // SessionOwner emits ready on a timer registered during startup.
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }
      }
      await reload()
      if (!readyBeforeReply) {
        await waitForSmokeUi(window, [
          'document.getElementById("sendBtn").disabled',
          '!document.getElementById("newSessionBtn").disabled',
        ].join(' && '), 'empty snapshot applied before ready')
        await configureSession(options, false)
      }
      await waitForSmokeUi(window, canSend, readyBeforeReply ? 'buffered ready reattaches' : 'late ready reattaches')
    }
    console.log('ELECTRON_RELOAD_RESULT:', JSON.stringify({
      preAdmissionControlsReady: true, partialText: true, restoredInteractions: 2,
      bufferedResolution: true, staleEventRejected: true, bufferedReadyReattached: true, lateReadyReattached: true,
    }))
  } finally {
    beforeSmokeBootstrapReply = undefined
    releaseSmokeStream?.()
  }
}

async function runAutomatedSmokeCheck(): Promise<void> {
  if (!mainWindow) return
  if (smokeDirectory) {
    const smokeHomeDir = join(smokeDirectory, 'home')
    mkdirSync(smokeHomeDir, { recursive: true })
    process.env.HOME = smokeHomeDir
    if (process.platform === 'win32') {
      process.env.USERPROFILE = smokeHomeDir
    }
  }
  const result = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const boot = await window.agentChat.bootstrap();
      const events = [];
      let observeDelta;
      const firstDelta = new Promise((resolve) => { observeDelta = resolve; });
      const unsub = window.agentChat.onEvent((ev) => {
        events.push(ev);
        if (ev.type === 'message.delta') observeDelta(ev);
      });
      const runTurn = (text) => window.agentChat.run(text);

      try {
        const { sessionState: state } = await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
        });
        const firstRun = await runTurn('Hello from Electron Renderer');
        let deltaTimeout;
        const delta = await Promise.race([
          firstDelta,
          new Promise((_, reject) => { deltaTimeout = setTimeout(() => reject(new Error('No streaming IPC event')), 4000); }),
        ]).finally(() => clearTimeout(deltaTimeout));
        if (delta.runId !== firstRun.runId || delta.sessionInstanceId !== state.sessionInstanceId) {
          throw new Error('Streaming IPC event belongs to a different run or session instance');
        }

        await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
          persistence: 'create_or_resume',
        });
        const histTurn1 = await runTurn('History turn 1');
        const histTurn2 = await runTurn('History turn 2');

        const aliceExistsBefore = await window.agentChat.hasPersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
        });
        const bobExists = await window.agentChat.hasPersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-bob',
        });
        const defaultExists = await window.agentChat.hasPersistedSession({
          sessionId: 'smoke-hist-1',
        });

        const aliceList = await window.agentChat.listSessions({ limit: 10, userId: 'smoke-alice' });
        const bobList = await window.agentChat.listSessions({ limit: 10, userId: 'smoke-bob' });
        const defaultList = await window.agentChat.listSessions({ limit: 10 });

        const pageLatest = await window.agentChat.getSessionMessages({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
          limitTurns: 1,
        });
        const pageOlder = pageLatest.nextCursor
          ? await window.agentChat.getSessionMessages({
              sessionId: 'smoke-hist-1',
              userId: 'smoke-alice',
              before: pageLatest.nextCursor,
              limitTurns: 1,
            })
          : { turns: [], nextCursor: null };

        await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
          userId: 'smoke-bob',
          persistence: 'disabled',
        });

        const resumed = await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
          persistence: 'resume_only',
        });
        const resumedBoot = await window.agentChat.bootstrap();
        const histTurn3 = await runTurn('History turn 3 after resume');

        const bobDeleted = await window.agentChat.deletePersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-bob',
        });
        const aliceStillExists = await window.agentChat.hasPersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
        });

        const waitForDom = async (predicate, label) => {
          const domDeadline = Date.now() + 4000;
          while (Date.now() < domDeadline) {
            const val = predicate();
            if (val) return val;
            await new Promise((r) => setTimeout(r, 30));
          }
          throw new Error('Timed out waiting for UI: ' + label);
        };
        const userSelect = document.getElementById('userSelect');
        const removeUser = document.getElementById('removeUserBtn');
        await waitForDom(() => !userSelect.disabled, 'account controls ready');
        if (userSelect.value !== '' || !removeUser.disabled) throw new Error('Expected protected default account');
        document.getElementById('addUserBtn').click();
        document.getElementById('newUserIdInput').value = 'smoke-alice';
        document.getElementById('addUserForm').requestSubmit();
        await waitForDom(() => userSelect.value === 'smoke-alice', 'account added and selected');
        await waitForDom(() => !userSelect.disabled, 'account selected');
        userSelect.value = '';
        userSelect.dispatchEvent(new Event('change'));
        if (document.querySelector('#messages .msg') || !document.getElementById('sendBtn').disabled || !document.getElementById('permissionModeBadge').hidden) {
          throw new Error('Switching to default should hide the other account, hide its permission badge, and disable sending');
        }
        userSelect.value = 'smoke-alice';
        userSelect.dispatchEvent(new Event('change'));
        const sessionCardEl = await waitForDom(
          () => !userSelect.disabled && Array.from(document.querySelectorAll('#historyBar .session-card'))
            .find((el) => el.textContent.includes('smoke-hi')),
          'sidebar history session card',
        );
        sessionCardEl.click();
        const olderBtnEl = await waitForDom(
          () => Array.from(document.querySelectorAll('.preview-banner button')).find((b) => b.textContent === '加载更早轮次'),
          'preview banner load-older button',
        );
        olderBtnEl.click();
        await waitForDom(
          () => document.getElementById('messages').textContent.includes('History turn 1'),
          'older history turn loaded in DOM',
        );
        const previousInstance = (await window.agentChat.getState()).sessionInstanceId;
        const resumeButton = Array.from(document.querySelectorAll('.preview-banner button'))
          .find((button) => button.textContent === '继续该会话');
        resumeButton.click();
        await waitForDom(
          () => !document.getElementById('sendBtn').disabled &&
            document.getElementById('sessionStatusText').textContent.startsWith('已恢复会话') &&
            !document.querySelector('.preview-banner'),
          'continue from preview with resumed page',
        );
        const continuedState = await window.agentChat.getState();
        const messageTexts = Array.from(document.querySelectorAll('#messages .msg'))
          .map((node) => (node.querySelector('.msg-text') || node).textContent);
        const hasCopyButtons = ['user', 'assistant'].every(role =>
          [...document.querySelectorAll('#messages .msg.' + role)].some(node => node.querySelector('button.msg-copy')),
        );
        const prompt = document.getElementById('promptInput');
        prompt.value = 'hello';
        prompt.dispatchEvent(new CompositionEvent('compositionstart'));
        const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
        prompt.dispatchEvent(composingEnter);
        prompt.dispatchEvent(new CompositionEvent('compositionend'));
        const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true });
        prompt.dispatchEvent(imeEnter);
        const imeKeptDraft = !composingEnter.defaultPrevented && !imeEnter.defaultPrevented && prompt.value === 'hello';
        prompt.value = '';
        const regularEnter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
        prompt.dispatchEvent(regularEnter);
        const expectedTexts = [...resumed.history.map((message) => message.text), 'History turn 3 after resume', histTurn3.text];
        const uiCheck = {
          bodyBackground: getComputedStyle(document.body).backgroundColor,
          hasSessionIdInput: Boolean(document.getElementById('sessionIdInput')),
          hasTurn1: document.getElementById('messages').textContent.includes('History turn 1'),
          hasTurn2: document.getElementById('messages').textContent.includes('History turn 2'),
          hasTurn3: document.getElementById('messages').textContent.includes('History turn 3 after resume'),
          hasCopyButtons,
          imeSafe: imeKeptDraft && regularEnter.defaultPrevented,
          continuedFromPreview: continuedState.persistence.mode === 'resume_only' &&
            continuedState.sessionInstanceId !== previousInstance,
          resumedPageShownOnce: messageTexts.length === expectedTexts.length &&
            expectedTexts.every((text, index) => messageTexts[index] === text),
        };
        removeUser.click();
        if (userSelect.value !== '' || userSelect.options.length !== 1 ||
            !(await window.agentChat.hasPersistedSession({ userId: 'smoke-alice', sessionId: 'smoke-hist-1' }))) {
          throw new Error('Removing an account should restore default and preserve history');
        }

        await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
          persistence: 'disabled',
        });
        const aliceDeleted = await window.agentChat.deletePersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
        });
        const aliceExistsAfter = await window.agentChat.hasPersistedSession({
          sessionId: 'smoke-hist-1',
          userId: 'smoke-alice',
        });

        return {
          sessionLifecycle: state.lifecycle,
          disabledMode: state.persistence?.mode,
          runStatus: firstRun.status,
          text: firstRun.text,
          deltaCount: events.filter((e) => e.type === 'message.delta' && e.runId === firstRun.runId && e.sessionInstanceId === state.sessionInstanceId).length,
          uiCheck,
          historyCheck: {
            turn1Status: histTurn1.status,
            turn2Status: histTurn2.status,
            turn3Status: histTurn3.status,
            turn3Text: histTurn3.text,
            aliceExistsBefore,
            bobExists,
            defaultExists,
            aliceSessionIds: aliceList.sessions.map((s) => s.sessionId),
            bobCount: bobList.sessions.length,
            defaultCount: defaultList.sessions.length,
            latestTurnTexts: pageLatest.turns.flatMap((t) => t.messages.map((m) => m.text)),
            latestHasNextCursor: Boolean(pageLatest.nextCursor),
            olderTurnTexts: pageOlder.turns.flatMap((t) => t.messages.map((m) => m.text)),
            olderNextCursor: pageOlder.nextCursor,
            resumedLifecycle: resumed.sessionState.lifecycle,
            resumedMode: resumed.sessionState.persistence?.mode,
            restored: resumed.sessionState.persistence?.restored,
            restoredMessageCount: resumed.sessionState.persistence?.restoredMessageCount,
            sameResumePage: JSON.stringify(resumed.history) === JSON.stringify(resumedBoot.history) && resumed.nextCursor === resumedBoot.nextCursor,
            bootstrapHistoryLength: resumedBoot.history.length,
            bobDeleted,
            aliceStillExists,
            aliceDeleted,
            aliceExistsAfter,
          },
        };
      } finally {
        unsub();
      }
    })()
  `)
  const hc = result.historyCheck
  const ui = result.uiCheck
  if (
    result.sessionLifecycle !== 'ready' ||
    result.disabledMode !== 'disabled' ||
    result.runStatus !== 'completed' ||
    result.deltaCount < 1 ||
    !result.text.includes('Hello from Electron Renderer') ||
    ui.bodyBackground !== 'rgb(255, 255, 255)' ||
    ui.hasSessionIdInput ||
    !ui.hasTurn1 ||
    !ui.hasTurn2 ||
    !ui.hasTurn3 ||
    !ui.hasCopyButtons ||
    !ui.imeSafe ||
    !ui.continuedFromPreview ||
    !ui.resumedPageShownOnce ||
    hc.turn1Status !== 'completed' ||
    hc.turn2Status !== 'completed' ||
    hc.turn3Status !== 'completed' ||
    !hc.turn3Text.includes('History turn 3 after resume') ||
    !hc.aliceExistsBefore ||
    hc.bobExists ||
    hc.defaultExists ||
    !hc.aliceSessionIds.includes('smoke-hist-1') ||
    hc.bobCount !== 0 ||
    hc.defaultCount !== 0 ||
    !hc.latestTurnTexts.some((t: string) => t.includes('History turn 2')) ||
    !hc.latestHasNextCursor ||
    !hc.olderTurnTexts.some((t: string) => t.includes('History turn 1')) ||
    hc.olderNextCursor !== null ||
    hc.resumedLifecycle !== 'ready' ||
    hc.resumedMode !== 'resume_only' ||
    !hc.restored ||
    hc.restoredMessageCount !== 4 ||
    !hc.sameResumePage ||
    hc.bootstrapHistoryLength !== 4 ||
    hc.bobDeleted !== false ||
    !hc.aliceStillExists ||
    hc.aliceDeleted !== true ||
    hc.aliceExistsAfter !== false
  ) {
    throw new Error(`Electron smoke check failed: ${JSON.stringify(result)}`)
  }
  // The only history-page IPC reads are the two explicit pages, preview, and its older page.
  if (smokeHistoryPageReads !== 4) throw new Error(`Unexpected history page IPC reads: ${smokeHistoryPageReads}`)
  console.log('ELECTRON_SMOKE_RESULT:', JSON.stringify(result))
  if (smokeDirectory && mockServerUrl) {
    await checkInFlightReload(mainWindow, join(smokeDirectory, 'workspace'), mockServerUrl)
    await manager.closeSession()
    await mainWindow.loadFile(join(__dirname, 'index.html'))
    await checkSkillsDemo(mainWindow)
  }
  app.quit()
}

app.whenReady().then(async () => {
  registerIpc()
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 780,
    show: !smokeMode,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (navEvent) => {
    navEvent.preventDefault()
  })
  await mainWindow.loadFile(join(__dirname, 'index.html'))
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  if (smokeMode) {
    try {
      await runAutomatedSmokeCheck()
    } catch (err) {
      console.error('ELECTRON_SMOKE_FAILED:', err)
      quitCode = 1
      app.quit()
    }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || smokeMode) {
    app.quit()
  }
})

app.on('before-quit', async (event) => {
  event.preventDefault()
  if (quitting) return
  quitting = true
  try {
    await manager.dispose()
  } catch (err) {
    quitCode = 1
    console.error('ELECTRON_DISPOSE_FAILED:', err instanceof Error ? err.message : 'Unknown shutdown error')
  } finally {
    try {
      if (mockServer) {
        await new Promise<void>((resolveClose) => mockServer!.close(() => resolveClose()))
        mockServer = null
      }
      if (smokeDirectory) rmSync(smokeDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch (err) {
      quitCode ||= 1
      console.error('ELECTRON_CLEANUP_FAILED:', err instanceof Error ? err.message : 'Unknown cleanup error')
    } finally {
      app.exit(quitCode)
    }
  }
})
