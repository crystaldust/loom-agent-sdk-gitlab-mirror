import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as settings from '../../examples/electron/settings.js'
import { createSessionManager, type PersistedTurn, type SessionOptions } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const require = createRequire(import.meta.url)
const exampleDir = join(process.cwd(), 'examples', 'electron')
const mainScript = ts.transpileModule(readFileSync(join(exampleDir, 'main.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

async function fixture(
  createSession: (options: unknown) => Promise<unknown>,
  { platform = 'linux', encryptionAvailable = true, encryptionFails = false, smokeCleanup, historyReadError }: {
    platform?: NodeJS.Platform
    encryptionAvailable?: boolean
    encryptionFails?: boolean
    smokeCleanup?: typeof rmSync
    historyReadError?: Error
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-electron-config-'))
  const settingsPath = join(dir, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ model: 'previous-model', apiKey: 'previous-fixture-key' }))
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  const appEvents = new Map<string, (...args: any[]) => Promise<any>>()
  const encryptedKeys = new Map<string, string>()
  const exitCodes: number[] = []
  const errors: unknown[][] = []
  const copiedTexts: string[] = []
  let historyReads = 0
  const historyPage: { turns: PersistedTurn[]; nextCursor: string | null } = {
    turns: [{ runId: 'r-prev', status: 'completed', messages: [{ messageId: 'm-1', role: 'user', text: 'hello history', timestamp: 1 }] }],
    nextCursor: 'fixture-cursor',
  }
  const create = vi.spyOn(SessionOwner, 'create')
    .mockImplementation(async (options) => await createSession(options) as SessionOwner)
  const resume = vi.spyOn(SessionOwner, 'resume')
    .mockImplementation(async (options) => ({ session: await createSession(options) as SessionOwner, ...historyPage }))
  const expectedUiUrl = pathToFileURL(join(exampleDir, 'index.html')).href
  const mainFrame = { routingId: 1, url: expectedUiUrl }
  let capturedWindowOptions: unknown
  let windowOpenHandler: ((details: unknown) => { action: string }) | undefined
  let capturedWebContents: Record<string, unknown> | undefined
  const webContentsListeners = new Map<string, (...args: any[]) => void>()
  const electron = {
    app: {
      whenReady: () => Promise.resolve(), getPath: () => dir, setPath: () => {},
      on: (event: string, callback: (...args: any[]) => Promise<any>) => appEvents.set(event, callback),
      quit: () => {}, exit: (code: number) => { exitCodes.push(code) },
    },
    clipboard: {
      writeText: (text: string) => { copiedTexts.push(text) },
    },
    ipcMain: { handle: (channel: string, callback: (...args: any[]) => Promise<any>) => handlers.set(channel, callback) },
    safeStorage: {
      isEncryptionAvailable: () => encryptionAvailable,
      encryptString: (value: string) => {
        if (encryptionFails) throw new Error('Simulated DPAPI failure')
        const ciphertext = Buffer.from(`sealed-${encryptedKeys.size}`)
        encryptedKeys.set(ciphertext.toString('base64'), value)
        return ciphertext
      },
      decryptString: (ciphertext: Buffer) => encryptedKeys.get(ciphertext.toString('base64')),
    },
    BrowserWindow: class {
      webContents = {
        mainFrame,
        getURL: () => expectedUiUrl,
        send: () => {},
        setWindowOpenHandler: (fn: (details: unknown) => { action: string }) => { windowOpenHandler = fn },
        on: (ev: string, fn: (...args: any[]) => void) => { webContentsListeners.set(ev, fn) },
      }
      constructor(options?: unknown) {
        capturedWindowOptions = options
        capturedWebContents = this.webContents
      }
      loadFile() { return smokeCleanup ? new Promise<void>(() => {}) : Promise.resolve() }
      on() {}
      isDestroyed() { return false }
    },
  }
  runInNewContext(mainScript, {
    require: (name: string) => name === 'electron' ? electron
      : name === '@loom/agent-sdk' ? {
          createSessionManager,
          listSessions: async () => ({ sessions: [], nextCursor: null }),
          getSessionMessages: async () => {
            historyReads++
            if (historyReadError) throw historyReadError
            return historyPage
          },
          hasPersistedSession: async () => false,
          deletePersistedSession: async () => false,
        }
      : name === 'node:fs' && smokeCleanup ? {
          ...require(name), mkdtempSync: () => mkdtempSync(join(dir, 'smoke-')), rmSync: smokeCleanup,
        }
      : name === './settings' ? settings
      : name === './skills-smoke' ? { checkSkillsDemo: async () => {} }
      : require(name),
    exports: {}, process: { env: {}, argv: smokeCleanup ? ['--smoke'] : [], platform, arch: 'x64' }, __dirname: exampleDir,
    console: { ...console, error: (...args: unknown[]) => errors.push(args) }, Buffer, Error, setTimeout, clearTimeout,
  }, { filename: join(exampleDir, 'main.ts') })
  await Promise.resolve()
  const trustedEvent = { sender: capturedWebContents, senderFrame: mainFrame }
  const configure = (model: string, options: Record<string, unknown> = {}) => handlers.get('agent:configure')!(trustedEvent, {
    baseUrl: 'http://127.0.0.1', model, apiKey: 'next-fixture-key', workspaceRoot: dir, ...options,
  })
  return {
    configure, handlers, trustedEvent, mainFrame, appEvents, exitCodes, errors, copiedTexts, create, saved: () => settings.loadSettings(settingsPath),
    getWindowOptions: () => capturedWindowOptions,
    getWindowOpenHandler: () => windowOpenHandler,
    getWebContentsListeners: () => webContentsListeners,
    bootstrap: () => handlers.get('agent:bootstrap')!(trustedEvent),
    getHistoryReads: () => historyReads,
    save: (input: Partial<settings.SavedSettings>) => handlers.get('agent:saveSettings')!(trustedEvent, input),
    raw: () => readFileSync(settingsPath, 'utf8'),
    cleanup: () => {
      create.mockRestore()
      resume.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('Electron configuration persistence', () => {
  it('uses the same resume page for configuration and reload without querying history again', async () => {
    const f = await fixture(async () => ({
      getState: () => ({
        lifecycle: 'ready',
        sessionId: 'restored-sid',
        sessionInstanceId: 'instance',
        sequence: 1,
        persistence: { mode: 'resume_only', restored: true, restoredMessageCount: 2 },
      }),
      dispose: async () => {},
    }))
    try {
      const configured = await f.configure('restored-model', { sessionId: 'restored-sid', persistence: 'resume_only' })
      const boot = await f.bootstrap()
      expect(configured.history).toEqual([
        { id: 'm-1', role: 'user', text: 'hello history', runId: 'r-prev' },
      ])
      expect(boot.history).toEqual(configured.history)
      expect(boot.nextCursor).toBe(configured.nextCursor)
      expect(configured.nextCursor).toBe('fixture-cursor')
      expect(f.getHistoryReads()).toBe(0)
    } finally {
      f.cleanup()
    }
  })

  it('keeps completed history after Runtime failure and ignores events from a replaced instance', async () => {
    let lifecycle = 'ready'
    const callbacks: SessionOptions['onEvent'][] = []
    const f = await fixture(async (options) => {
      callbacks.push((options as SessionOptions).onEvent)
      const instanceId = String(callbacks.length)
      return {
        getState: () => ({
          lifecycle: instanceId === '1' ? lifecycle : 'ready',
          sessionId: 'same-session',
          sessionInstanceId: instanceId,
          sequence: 4,
        }),
        dispose: async () => {},
      }
    })
    const oldEvent = { sessionId: 'same-session', sessionInstanceId: '1', runId: 'run-1', timestamp: 0 }
    try {
      await f.configure('first', { sessionId: 'same-session' })
      callbacks[0]({
        ...oldEvent, type: 'run.state', status: 'started', sequence: 1,
        userMessage: { messageId: 'run-1', text: 'Accepted input' },
      })
      callbacks[0]({
        ...oldEvent, type: 'message.completed', sequence: 2, messageId: 'assistant-1', text: 'Completed answer',
      })
      lifecycle = 'unavailable'
      expect(await f.bootstrap()).toMatchObject({
        sessionState: { sessionInstanceId: '1', lifecycle: 'unavailable' },
        history: [
          { id: 'run-1', role: 'user', text: 'Accepted input' },
          { id: 'assistant-1', role: 'assistant', text: 'Completed answer' },
        ],
      })
      await f.configure('second', { sessionId: 'same-session' })
      callbacks[0]({
        ...oldEvent, type: 'message.completed', sequence: 5, messageId: 'late', text: 'Old answer',
      })
      expect(await f.bootstrap()).toMatchObject({
        sessionState: { sessionInstanceId: '2', lifecycle: 'ready' }, history: [],
      })
    } finally {
      f.cleanup()
    }
  })

  it('does not persist a concurrently rejected configuration', async () => {
    let release!: (value: unknown) => void
    const created = new Promise(resolve => { release = resolve })
    const f = await fixture(() => created)
    try {
      const first = f.configure('accepted-model')
      await expect(f.configure('rejected-model')).rejects.toThrow('already in progress')
      expect(f.saved().model).toBe('previous-model')
      release({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} })
      await first
      expect(f.saved().model).toBe('accepted-model')
    } finally {
      f.cleanup()
    }
  })

  it('preserves the previous settings when session creation fails', async () => {
    const f = await fixture(async () => { throw new Error('Simulated startup failure') })
    try {
      await expect(f.configure('failed-model')).rejects.toThrow('Simulated startup failure')
      expect(f.saved()).toEqual({ model: 'previous-model', apiKey: 'previous-fixture-key' })
    } finally {
      f.cleanup()
    }
  })

  it('disposes a session created during shutdown without persisting its configuration', async () => {
    let release!: (value: unknown) => void
    let disposed = false
    const created = new Promise(resolve => { release = resolve })
    const f = await fixture(() => created)
    try {
      const first = f.configure('closing-model')
      const rejected = expect(first).rejects.toThrow('Session manager is closed')
      await vi.waitFor(() => expect(f.create).toHaveBeenCalledOnce())
      const shutdown = f.appEvents.get('before-quit')!({ preventDefault() {} })
      release({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => { disposed = true } })
      await Promise.all([rejected, shutdown])
      expect(disposed).toBe(true)
      expect(f.saved().model).toBe('previous-model')
    } finally {
      f.cleanup()
    }
  })

  it('encrypts legacy Windows settings on save and returns only a masked key', async () => {
    const f = await fixture(async () => ({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} }), {
      platform: 'win32',
    })
    try {
      expect((await f.bootstrap()).defaults.apiKeyMask).toBe('prev****-key')
      expect(await f.save({ model: 'updated-model' })).toEqual({ hasSavedApiKey: true, apiKeyMask: 'prev****-key' })
      expect(f.raw()).not.toContain('previous-fixture-key')
      const encryptedApiKey = f.saved().encryptedApiKey
      expect(encryptedApiKey).toBeTruthy()
      expect(f.saved().apiKey).toBeUndefined()
      await f.save({ model: 'another-model' })
      expect(f.saved().encryptedApiKey).toBe(encryptedApiKey)
      expect((await f.bootstrap()).defaults.apiKeyMask).toBe('prev****-key')
      await expect(f.configure('another-model')).resolves.toMatchObject({
        sessionState: { lifecycle: 'ready' }, savedApiKeyMask: 'next****-key',
      })
      expect(f.raw()).not.toContain('next-fixture-key')
    } finally {
      f.cleanup()
    }
  })

  it.each([
    { encryptionAvailable: false, encryptionFails: false },
    { encryptionAvailable: true, encryptionFails: true },
  ])('starts a Windows session with an in-memory key when encryption cannot succeed (%j)', async (encryption) => {
    let disposed = false
    const f = await fixture(async () => ({
      getState: () => ({ lifecycle: 'ready' }), dispose: async () => { disposed = true },
    }), { platform: 'win32', ...encryption })
    try {
      const original = f.raw()
      const result = await f.configure('ephemeral-model')
      expect(result.sessionState).toMatchObject({ lifecycle: 'ready' })
      expect(result.savedApiKeyMask).toBeUndefined()
      expect(disposed).toBe(false)
      await expect(f.save({ apiKey: 'next-fixture-key' })).rejects.toThrow('Windows 无法加密 API Key')
      expect(f.raw()).toBe(original)
    } finally {
      f.cleanup()
    }
  })

  it('exits with a failure code when the smoke profile cannot be removed', async () => {
    const f = await fixture(async () => { throw new Error('Unexpected session creation') }, {
      platform: 'win32',
      smokeCleanup: () => { throw Object.assign(new Error('Simulated busy smoke profile'), { code: 'EBUSY' }) },
    })
    try {
      await f.appEvents.get('before-quit')!({ preventDefault() {} })
      expect(f.exitCodes).toEqual([1])
      expect(f.errors).toEqual([['ELECTRON_CLEANUP_FAILED:', 'Simulated busy smoke profile']])
    } finally {
      f.cleanup()
    }
  })

  it('keeps an implicitly opened session when its optional display history is unavailable', async () => {
    const dispose = vi.fn(async () => {})
    const f = await fixture(async () => ({
      getState: () => ({
        lifecycle: 'ready',
        sessionId: 'restored-sid',
        sessionInstanceId: 'restored-instance',
        persistence: { mode: 'create_or_resume', restored: true, restoredMessageCount: 2 },
      }),
      dispose,
    }), { historyReadError: new Error('Display page unavailable') })
    try {
      await expect(f.configure('model')).resolves.toMatchObject({
        sessionState: { lifecycle: 'ready' },
        history: [],
        nextCursor: null,
      })
      expect(dispose).not.toHaveBeenCalled()
    } finally {
      f.cleanup()
    }
  })

  it('hardens BrowserWindow sandbox/navigation, rejects untrusted IPC sender frames, and hydrates history on restore', async () => {
    const f = await fixture(async () => ({
      getState: () => ({
        lifecycle: 'ready',
        sessionId: 'restored-sid',
        persistence: { mode: 'create_or_resume', restored: true, restoredMessageCount: 2 },
      }),
      dispose: async () => {},
    }))
    try {
      const opts = f.getWindowOptions() as { webPreferences?: Record<string, unknown> }
      expect(opts.webPreferences).toMatchObject({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      })
      expect(f.getWindowOpenHandler()?.({ url: 'https://evil.example' })).toEqual({ action: 'deny' })
      let prevented = false
      f.getWebContentsListeners().get('will-navigate')?.({ preventDefault: () => { prevented = true } })
      expect(prevented).toBe(true)

      // Untrusted IPC senders/frames/URLs and malformed settings payloads are rejected
      await expect(
        f.handlers.get('agent:getState')!({ sender: f.trustedEvent.sender, senderFrame: { routingId: 999, url: f.mainFrame.url } }),
      ).rejects.toThrow(/Untrusted IPC sender/i)
      await expect(
        f.handlers.get('agent:getState')!({ sender: f.trustedEvent.sender, senderFrame: { routingId: f.mainFrame.routingId, url: 'https://evil.example/' } }),
      ).rejects.toThrow(/Untrusted IPC sender/i)
      await expect(
        f.handlers.get('agent:getState')!({ sender: {}, senderFrame: f.mainFrame }),
      ).rejects.toThrow(/Untrusted IPC sender/i)
      await expect(
        f.handlers.get('agent:saveSettings')!(f.trustedEvent, { model: 123 }),
      ).rejects.toThrow(/expected string/i)
      await expect(
        Promise.resolve().then(() => f.handlers.get('agent:copyMessage')!({ sender: {}, senderFrame: f.mainFrame }, 'secret')),
      ).rejects.toThrow(/Untrusted IPC sender/i)
      await expect(
        Promise.resolve().then(() => f.handlers.get('agent:copyMessage')!(f.trustedEvent, 123)),
      ).rejects.toThrow(/复制内容必须是文本/)
      f.handlers.get('agent:copyMessage')!(f.trustedEvent, 'copied reply')
      expect(f.copiedTexts).toEqual(['copied reply'])
      await expect(f.handlers.get('agent:getState')!(f.trustedEvent)).resolves.toBeNull()

      // In implicit create_or_resume mode the host reads the display page once.
      await f.configure('restored-model')
      const bootAfterResume = await f.bootstrap()
      expect(bootAfterResume.history).toEqual([
        { id: 'm-1', role: 'user', text: 'hello history', runId: 'r-prev' },
      ])
      expect(f.getHistoryReads()).toBe(1)
    } finally {
      f.cleanup()
    }
  })
})
