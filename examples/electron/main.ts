import { app, BrowserWindow, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
  type SessionState,
} from '@loom/agent-sdk'
import { loadSettings, saveSettingsFile, type SavedSettings } from './settings'

interface ChatRecord {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  runId?: string
  status?: string
}

interface SessionStartInput {
  baseUrl: string
  model: string
  apiKey: string
  workspaceRoot: string
  domainKnowledgeDir?: string
  instructions?: string
  sessionId?: string
  userId?: string
  persistence?: SessionPersistenceMode
  maxContextTokens?: number
  maxOutputTokens?: number
}

export type ConfiguredSessionState = SessionState & { savedApiKeyMask?: string }

let mainWindow: BrowserWindow | null = null
let session: AgentSession | null = null
let mockServer: Server | null = null
let mockServerUrl: string | null = null
let quitting = false
let quitCode = 0
let sessionCreation: Promise<ConfiguredSessionState> | null = null
const chatHistory: ChatRecord[] = []
const smokeMode = process.argv.includes('--smoke') || process.env.LOOM_ELECTRON_SMOKE === '1'
const useMock = smokeMode || process.argv.includes('--mock') || process.env.LOOM_DEMO_MOCK_SSE === '1'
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
        }
        const lastMsg = body.messages?.[body.messages.length - 1]
        const textPreview =
          typeof lastMsg?.content === 'string'
            ? lastMsg.content
            : Array.isArray(lastMsg?.content)
              ? String(
                  (lastMsg.content as Array<{ type?: string; text?: string }>)
                    .filter((b) => b.type === 'text')
                    .map((b) => b.text ?? '')
                    .pop() ?? '',
                )
              : JSON.stringify(lastMsg?.content ?? '').slice(0, 120)

        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        const reply = `[Mock DeepSeek via @loom/agent-sdk] 已收到消息：${textPreview}`
        const sendEvt = (ev: string, data: unknown) =>
          res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)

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
        const mid = Math.ceil(reply.length / 2)
        sendEvt('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: reply.slice(0, mid) },
        })
        setTimeout(() => {
          sendEvt('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: reply.slice(mid) },
          })
          sendEvt('content_block_stop', { type: 'content_block_stop', index: 0 })
          sendEvt('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 18 },
          })
          sendEvt('message_stop', { type: 'message_stop' })
          res.end()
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
  if (event.type === 'message.completed') {
    const existing = chatHistory.find((r) => r.id === event.messageId)
    if (existing) {
      existing.text = event.text
    } else {
      chatHistory.push({
        id: event.messageId,
        role: 'assistant',
        text: event.text,
        runId: event.runId,
      })
    }
  } else if (event.type === 'run.completed' && event.result.status !== 'completed') {
    chatHistory.push({
      id: `sys-${event.runId}`,
      role: 'system',
      text: `Run ${event.result.status}${event.result.error ? `: [${event.result.error.code}] ${event.result.error.message}` : ''}`,
      runId: event.runId,
      status: event.result.status,
    })
  }

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === trustedUiUrl) {
    mainWindow.webContents.send('agent:event', event)
  }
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

function startOrResetSession(config: SessionStartInput, persistSettings: boolean): Promise<ConfiguredSessionState> {
  if (quitting) return Promise.reject(new Error('Application is shutting down'))
  if (sessionCreation) return Promise.reject(new Error('Session configuration is already in progress'))
  const pending = (async () => {
    assertOptionalUserIdInput(config.userId)
    assertOptionalSessionIdInput(config.sessionId)
    const previous = session
    session = null
    if (previous) await previous.dispose()
    if (quitting) throw new Error('Application is shutting down')

    chatHistory.length = 0

    const created = await createAgentSession({
      workspaceRoot: config.workspaceRoot,
      domainKnowledgeDir: config.domainKnowledgeDir?.trim() || undefined,
      instructions: config.instructions?.trim() || undefined,
      ...(config.sessionId !== undefined ? { sessionId: config.sessionId } : {}),
      ...(config.userId !== undefined ? { userId: config.userId } : {}),
      persistence: config.persistence ?? (smokeMode ? 'disabled' : 'create_or_resume'),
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
    })

    try {
      if (quitting) throw new Error('Application is shutting down')
      const state = created.getState()
      if (state.persistence?.mode !== 'disabled' && state.persistence?.restored) {
        const page = await getSessionMessages({
          sessionId: state.sessionId,
          ...(config.userId !== undefined ? { userId: config.userId } : {}),
          limitTurns: 50,
        }).catch(() => ({
          turns: [],
          nextCursor: null,
        }))
        for (const turn of page.turns) {
          for (const msg of turn.messages) {
            chatHistory.push({
              id: msg.messageId,
              role: msg.role,
              text: msg.text,
              runId: turn.runId,
            })
          }
          if (turn.status !== 'completed') {
            chatHistory.push({
              id: `status-${turn.runId}`,
              role: 'system',
              text: `历史轮次状态: ${turn.status}`,
              runId: turn.runId,
              status: turn.status,
            })
          }
        }
      }
      let savedApiKeyMask: string | undefined
      if (persistSettings) {
        const saved = saveSettings({
          baseUrl: config.baseUrl,
          model: config.model,
          apiKey: config.apiKey,
          workspaceRoot: config.workspaceRoot,
          domainKnowledgeDir: config.domainKnowledgeDir,
        }, { allowEphemeralKey: true })
        if (saved) savedApiKeyMask = maskApiKey(config.apiKey)
      }
      session = created
      return savedApiKeyMask ? { ...state, savedApiKeyMask } : state
    } catch (err) {
      await created.dispose()
      throw err
    }
  })()
  sessionCreation = pending
  const clear = () => { if (sessionCreation === pending) sessionCreation = null }
  void pending.then(clear, clear)
  return pending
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

    return {
      defaults: {
        baseUrl,
        model: saved.model || process.env.DEEPSEEK_MODEL || 'deepseek-chat',
        hasSavedApiKey: Boolean(saved.apiKey),
        apiKeyMask: maskApiKey(presetKey),
        hasPresetKey: useMock || Boolean(presetKey),
        workspaceRoot: defaultWorkspace,
        domainKnowledgeDir: saved.domainKnowledgeDir ?? process.env.LOOM_DOMAIN_KNOWLEDGE_DIR ?? '',
        mockMode: useMock,
      },
      sessionState: session ? session.getState() : null,
      history: [...chatHistory],
    }
  })

  ipcMain.handle('agent:saveSettings', async (evt, input: Partial<SessionStartInput>) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(input, 'settings payload')
    assertOptionalStringFields(raw, ['baseUrl', 'model', 'apiKey', 'workspaceRoot', 'domainKnowledgeDir'])
    saveSettings(raw as Partial<SessionStartInput>)
    const saved = loadSavedSettings()
    return {
      hasSavedApiKey: Boolean(saved.apiKey),
      apiKeyMask: maskApiKey(saved.apiKey),
    }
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
    return startOrResetSession({
      ...typedInput,
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedKey,
    }, !useMock)
  })

  ipcMain.handle('agent:send', async (evt, text: string) => {
    assertTrustedIpcSender(evt)
    if (!session) {
      throw new Error('请先点击“启动会话”初始化 AgentSession')
    }
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('消息内容不能为空')
    }
    const pendingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const record: ChatRecord = {
      id: pendingId,
      role: 'user',
      text,
    }
    chatHistory.push(record)
    try {
      const res = await session.send({ text })
      record.id = res.runId
      record.runId = res.runId
      return res
    } catch (err) {
      const idx = chatHistory.indexOf(record)
      if (idx !== -1) chatHistory.splice(idx, 1)
      throw err
    }
  })

  ipcMain.handle('agent:respond', async (evt, response: InteractionResponse) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(response, 'interaction response')
    if (typeof raw.interactionId !== 'string' || (raw.kind !== 'approval' && raw.kind !== 'question')) {
      throw new Error('Invalid interaction response payload')
    }
    if (!session) throw new Error('Agent session is not active')
    return session.respond(response)
  })

  ipcMain.handle('agent:cancel', async (evt) => {
    assertTrustedIpcSender(evt)
    if (!session) return { confirmed: true }
    return session.cancel()
  })

  ipcMain.handle('agent:getState', async (evt) => {
    assertTrustedIpcSender(evt)
    return session ? session.getState() : null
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
      const unsub = window.agentChat.onEvent((ev) => events.push(ev));
      const runTurn = async (text) => {
        const { runId } = await window.agentChat.send(text);
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const done = events.find((e) => e.type === 'run.completed' && e.runId === runId);
          if (done) {
            return {
              runId,
              status: done.result.status,
              text: done.result.text,
              deltaCount: events.filter((e) => e.type === 'message.delta' && e.runId === runId).length,
            };
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        throw new Error('Timed out waiting for run.completed in Electron renderer');
      };

      try {
        const state = await window.agentChat.configure({
          baseUrl: boot.defaults.baseUrl,
          model: boot.defaults.model,
          apiKey: 'sk-electron-smoke',
          workspaceRoot: boot.defaults.workspaceRoot,
        });
        const firstRun = await runTurn('Hello from Electron Renderer');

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

        const resumedState = await window.agentChat.configure({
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
        const userInputEl = document.getElementById('userIdInput');
        userInputEl.value = 'smoke-alice';
        document.getElementById('switchUserBtn').click();
        const sessionCardEl = await waitForDom(
          () => Array.from(document.querySelectorAll('#historyBar .session-card')).find((el) => el.textContent.includes('smoke-hi')),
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
        const uiCheck = {
          bodyBackground: getComputedStyle(document.body).backgroundColor,
          hasSessionIdInput: Boolean(document.getElementById('sessionIdInput')),
          hasTurn1: document.getElementById('messages').textContent.includes('History turn 1'),
          hasTurn2: document.getElementById('messages').textContent.includes('History turn 2'),
          hasTurn3: document.getElementById('messages').textContent.includes('History turn 3 after resume'),
        };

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
          deltaCount: firstRun.deltaCount,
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
            resumedLifecycle: resumedState.lifecycle,
            resumedMode: resumedState.persistence?.mode,
            restored: resumedState.persistence?.restored,
            restoredMessageCount: resumedState.persistence?.restoredMessageCount,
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
    hc.bootstrapHistoryLength !== 4 ||
    hc.bobDeleted !== false ||
    !hc.aliceStillExists ||
    hc.aliceDeleted !== true ||
    hc.aliceExistsAfter !== false
  ) {
    throw new Error(`Electron smoke check failed: ${JSON.stringify(result)}`)
  }
  console.log('ELECTRON_SMOKE_RESULT:', JSON.stringify(result))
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
    if (sessionCreation) await sessionCreation.catch(() => undefined)
    if (session) {
      await session.dispose()
      session = null
    }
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
