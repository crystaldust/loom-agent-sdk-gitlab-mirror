import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { readDockerProfile } from '../../examples/electron/docker-profile.js'
import * as hostActions from '../../examples/electron/host-actions.js'
import * as hostCatalog from '../../examples/electron/host-catalog.js'
import * as platformKnowledge from '../../examples/electron/platform-knowledge.js'
import * as projectNavigationMock from '../../examples/electron/project-navigation-mock.js'
import * as settings from '../../examples/electron/settings.js'
import { RunBudget } from '../../examples/electron/run-budget.js'
import { ContainerSessionProxy } from '../../src/container/containerSessionProxy.js'
import { createSessionManager, type PersistedTurn, type SessionOptions } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const require = createRequire(import.meta.url)
const exampleDir = join(process.cwd(), 'examples', 'electron')
const exampleDistDir = join(exampleDir, 'dist')
const mainScript = ts.transpileModule(readFileSync(join(exampleDir, 'main.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

async function fixture(
  createSession: (options: unknown) => Promise<unknown>,
  { platform = 'linux', encryptionAvailable = true, encryptionFails = false, historyReadError, startupArgs }: {
    platform?: NodeJS.Platform
    encryptionAvailable?: boolean
    encryptionFails?: boolean
    historyReadError?: Error
    startupArgs?: (dir: string) => string[]
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-electron-config-'))
  const settingsPath = join(dir, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ model: 'previous-model', apiKey: 'previous-fixture-key' }))
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  const appEvents = new Map<string, (...args: any[]) => Promise<any>>()
  const encryptedKeys = new Map<string, string>()
  const exitCodes: number[] = []
  const copiedTexts: string[] = []
  const sentEvents: { channel: string; event: unknown }[] = []
  let historyReads = 0
  const historyCalls: { method: string; options: unknown }[] = []
  const startupExit = Symbol('startup exit')
  const logError = vi.fn()
  const historyPage: { turns: PersistedTurn[]; nextCursor: string | null } = {
    turns: [{ runId: 'r-prev', status: 'completed', messages: [{ messageId: 'm-1', role: 'user', text: 'hello history', timestamp: 1 }] }],
    nextCursor: 'fixture-cursor',
  }
  const create = vi.spyOn(SessionOwner, 'create')
    .mockImplementation(async (options) => await createSession(options) as SessionOwner)
  const resume = vi.spyOn(SessionOwner, 'resume')
    .mockImplementation(async (options) => ({ session: await createSession(options) as SessionOwner, ...historyPage }))
  const expectedUiUrl = pathToFileURL(join(exampleDistDir, 'index.html')).href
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
        send: (channel: string, event: unknown) => { sentEvents.push({ channel, event }) },
        setWindowOpenHandler: (fn: (details: unknown) => { action: string }) => { windowOpenHandler = fn },
        on: (ev: string, fn: (...args: any[]) => void) => { webContentsListeners.set(ev, fn) },
      }
      constructor(options?: unknown) {
        capturedWindowOptions = options
        capturedWebContents = this.webContents
      }
      loadFile() { return Promise.resolve() }
      on() {}
      isDestroyed() { return false }
    },
  }
  const context = {
    require: (name: string) => name === 'electron' ? electron
      : name === '@loom/agent-sdk' ? {
          createSessionManager,
          listSessions: async (options: unknown) => {
            historyCalls.push({ method: 'list', options })
            return { sessions: [], nextCursor: null }
          },
          getSessionMessages: async (options: unknown) => {
            historyCalls.push({ method: 'read', options })
            historyReads++
            if (historyReadError) throw historyReadError
            return historyPage
          },
          hasPersistedSession: async (options: unknown) => {
            historyCalls.push({ method: 'has', options })
            return false
          },
          deletePersistedSession: async (options: unknown) => {
            historyCalls.push({ method: 'delete', options })
            return false
          },
        }
      : name === './settings' ? settings
      : name === './skills-smoke' ? { checkSkillsDemo: async () => {} }
      : name === './app-design' ? { APP_DESIGN_SKILL: 'app-diagram-authoring' }
      : name === './diagram-availability' ? { readDiagramSkillRestrictions: () => undefined }
      : name === './result-history' ? {
          ResultHistory: class {
            withResults(_sid: string, _uid: unknown, turns: PersistedTurn[]) { return turns }
            save() {}
            delete() {}
          },
        }
      : name === './host-actions' ? hostActions
      : name === './host-catalog' ? hostCatalog
      : name === './platform-knowledge' ? platformKnowledge
      : name === './project-navigation-mock' ? projectNavigationMock
      : name === './project-navigation-smoke' ? { checkProjectNavigation: async () => {} }
      : name === './diagram-mock' ? { mockAppDesign: {} }
      : name === './diagram-smoke' ? { checkDiagramDemo: async () => {} }
      : name === './run-budget' ? { RunBudget }
      : name === './docker-profile' ? { readDockerProfile }
      : name === './tool-activity' ? {
          createTimingLog: () => ({ append: () => {}, flush: async () => {} }),
          ToolActivityTracker: class { observe() { return undefined } },
        }
      : require(name),
    exports: {},
    process: {
      env: {}, argv: startupArgs?.(dir) ?? [], platform, arch: 'x64',
      exit(code: number): never {
        exitCodes.push(code)
        throw startupExit
      },
    },
    __dirname: exampleDistDir,
    console: { ...console, error: logError }, AbortController, Buffer, Error, setTimeout, clearTimeout,
  }
  const cleanup = () => {
    create.mockRestore()
    resume.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    runInNewContext(mainScript, context, { filename: join(exampleDir, 'main.ts') })
  } catch (err) {
    if (err !== startupExit) {
      cleanup()
      throw err
    }
  }
  await Promise.resolve()
  const trustedEvent = { sender: capturedWebContents, senderFrame: mainFrame }
  const configure = (model: string, options: Record<string, unknown> = {}) => handlers.get('agent:configure')!(trustedEvent, {
    baseUrl: 'http://127.0.0.1', model, apiKey: 'next-fixture-key', workspaceRoot: dir, ...options,
  })
  return {
    configure, handlers, trustedEvent, mainFrame, appEvents, exitCodes, logError, copiedTexts, sentEvents, create, saved: () => settings.loadSettings(settingsPath),
    getWindowOptions: () => capturedWindowOptions,
    getWindowOpenHandler: () => windowOpenHandler,
    getWebContentsListeners: () => webContentsListeners,
    bootstrap: () => handlers.get('agent:bootstrap')!(trustedEvent),
    getHistoryReads: () => historyReads, historyCalls,
    save: (input: Partial<settings.SavedSettings>) => handlers.get('agent:saveSettings')!(trustedEvent, input),
    raw: () => readFileSync(settingsPath, 'utf8'),
    cleanup,
  }
}

describe('Electron Docker startup failure', () => {
  it.each([
    ['missing argument', () => ['--docker'], /Use --docker <profile\.json>/],
    ['file not found', (dir: string) => ['--docker', join(dir, 'missing.json')], /missing\.json.*ENOENT/],
    ['invalid JSON', (dir: string) => {
      const path = join(dir, 'invalid.json')
      writeFileSync(path, '{')
      return ['--docker', path]
    }, /invalid\.json.*invalid JSON/],
    ['mock conflict', () => ['--docker', join(exampleDir, 'docker-profile.example.json'), '--mock'], /cannot be combined with mock or smoke mode/],
  ] as const)('exits before opening a window for %s', async (_name, startupArgs, diagnostic) => {
    const f = await fixture(async () => { throw new Error('Unexpected session') }, { startupArgs })
    try {
      expect(f.exitCodes).toEqual([1])
      expect(f.logError).toHaveBeenCalledWith('ELECTRON_START_FAILED:', expect.stringMatching(diagnostic))
      expect(f.handlers.size).toBe(0)
      expect(f.getWindowOptions()).toBeUndefined()
    } finally {
      f.cleanup()
    }
  })
})

it('passes the profile workspace to all Docker history operations', async () => {
  const f = await fixture(async () => { throw new Error('Unexpected session') }, {
    startupArgs: () => ['--docker', join(exampleDir, 'docker-profile.example.json')],
  })
  try {
    const input = { sessionId: 'fixture', userId: 'tester', workspaceRoot: '/renderer', executionTarget: { kind: 'host' } }
    for (const channel of ['listSessions', 'getSessionMessages', 'hasPersistedSession', 'deletePersistedSession']) {
      await f.handlers.get(`agent:${channel}`)!(f.trustedEvent, input)
    }
    expect(f.historyCalls.map(call => call.method)).toEqual(['list', 'read', 'has', 'delete'])
    for (const { options } of f.historyCalls) {
      expect(options).toMatchObject({
        userId: 'tester',
        workspaceRoot: '/ros2_ws',
        executionTarget: { kind: 'docker', containerId: 'tb3-demo' },
      })
    }
  } finally {
    f.cleanup()
  }
})

describe('Electron configuration persistence', () => {
  it('scopes startup progress to the invoking request and supplies explicit model budgets', async () => {
    const requestId = '21f47445-8242-4780-9ef3-d591a7f10051'
    const progress = { phase: 'initialize', status: 'slow', elapsedMs: 5_005 } as const
    const f = await fixture(async (input) => {
      const options = input as SessionOptions
      expect(options.model.timeouts).toEqual({
        responseHeadersMs: 120_000, firstContentMs: 120_000, streamIdleMs: 90_000, retryBudgetMs: 180_000,
      })
      expect(options.signal?.aborted).toBe(false)
      options.onStartupProgress?.(progress)
      return {
        getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance' }),
        dispose: async () => {},
      }
    })
    try {
      await f.configure('fixture', { startupRequestId: requestId })
      expect(f.sentEvents).toContainEqual({ channel: 'agent:startup-progress', event: { requestId, ...progress } })
    } finally {
      f.cleanup()
    }
  })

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
        { id: 'm-1', role: 'user', text: 'hello history', runId: 'r-prev', timestamp: 1 },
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
      expect(f.exitCodes).toEqual([0])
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
        { id: 'm-1', role: 'user', text: 'hello history', runId: 'r-prev', timestamp: 1 },
      ])
      expect(f.getHistoryReads()).toBe(1)
    } finally {
      f.cleanup()
    }
  })
})

it.each([false, true])('keeps the execution budget after unconfirmed manual cancellation (waiting for input: %s)', async waiting => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const dispose = vi.fn(async () => {})
  const eventBase = { sessionId: 'test', sessionInstanceId: 'instance', runId: 'fixture-run' }
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    return {
      getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance' }),
      send: async () => {
        if (waiting) options.onEvent({ ...eventBase, type: 'run.phase', phase: 'waiting_interaction', sequence: 1, timestamp: Date.now() })
        return { runId: eventBase.runId }
      },
      cancel: () => cancel(options),
      dispose,
    }
  })
  const cancel = vi.fn(async (options: SessionOptions) => {
    options.onEvent({ ...eventBase, type: 'run.state', status: 'cancelling', sequence: 2, timestamp: Date.now() })
    return { confirmed: false }
  })
  try {
    await f.configure('fixture')
    await f.handlers.get('agent:send')!(f.trustedEvent, 'fixture run')
    vi.advanceTimersByTime(10_000)
    await expect(f.handlers.get('agent:cancel')!(f.trustedEvent)).resolves.toEqual({ confirmed: false })
    await vi.advanceTimersByTimeAsync(waiting ? 300_000 : 290_000)
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(dispose).toHaveBeenCalledOnce()
  } finally {
    f.cleanup()
    vi.useRealTimers()
  }
})

it('uses the Docker profile budget and pauses it while waiting for interaction', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const runId = 'fixture-run'
  const eventBase = { sessionId: 'docker-test', sessionInstanceId: 'docker-instance', runId, timestamp: 0 }
  let onEvent: SessionOptions['onEvent']
  const cancel = vi.fn(async () => {
    onEvent({
      ...eventBase, sequence: 3, type: 'run.completed',
      result: { runId, status: 'cancelled', text: '', files: [], referenceFiles: [], invokedSkills: [] },
    })
    return { confirmed: true }
  })
  const create = vi.spyOn(ContainerSessionProxy, 'create').mockImplementation(async (options) => {
    onEvent = options.onEvent
    return {
      sessionId: eventBase.sessionId,
      getState: () => ({ ...eventBase, lifecycle: 'ready' }),
      send: async () => ({ runId }),
      cancel,
      dispose: async () => {},
    } as unknown as ContainerSessionProxy
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture(async () => { throw new Error('Unexpected host session') }, {
      startupArgs: (dir) => {
        const path = join(dir, 'docker-profile.json')
        const sample = JSON.parse(readFileSync(join(exampleDir, 'docker-profile.example.json'), 'utf8'))
        writeFileSync(path, JSON.stringify({ ...sample, runTimeoutMs: 2_500 }))
        return ['--docker', path]
      },
    })
    await f.configure('fixture')
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ requestTimeoutMs: 120_000 }),
    }))
    await f.handlers.get('agent:send')!(f.trustedEvent, 'fixture run')
    await vi.advanceTimersByTimeAsync(1_000)
    onEvent!({ ...eventBase, sequence: 1, type: 'run.phase', phase: 'waiting_interaction' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cancel).not.toHaveBeenCalled()

    onEvent!({ ...eventBase, sequence: 2, type: 'run.phase', phase: 'executing_tools' })
    await vi.advanceTimersByTimeAsync(1_499)
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(cancel).toHaveBeenCalledOnce()
    const message = '本轮执行达到 2.5 秒预算，已停止。'
    expect(f.sentEvents.at(-1)?.event).toMatchObject({ type: 'run.completed', executionBudgetMessage: message })
    expect((await f.bootstrap()).history.at(-1)?.text).toBe(message)
  } finally {
    f?.cleanup()
    create.mockRestore()
    vi.useRealTimers()
  }
})

it.each([
  { childCode: 0, expectedCode: 1 },
  { childCode: 7, expectedCode: 7 },
])('reports a smoke profile cleanup failure after Electron exits with $childCode', async ({ childCode, expectedCode }) => {
  const launcher = join(exampleDir, 'start-electron.cjs')
  const profile = join(tmpdir(), 'loom-electron-smoke-fixture')
  const child = new EventEmitter()
  const launcherProcess = Object.assign(new EventEmitter(), {
    argv: ['node', launcher, '--smoke'], env: {}, exitCode: undefined as number | undefined,
  })
  const spawn = vi.fn(() => child)
  const cleanupError = Object.assign(new Error('Simulated busy smoke profile'), { code: 'EBUSY' })
  const rm = vi.fn(async () => { throw cleanupError })
  const logError = vi.fn()
  const completion: Promise<void> = runInNewContext(readFileSync(launcher, 'utf8'), {
    require: (name: string) => name === 'electron' ? 'electron-fixture'
      : name === 'node:child_process' ? { spawn }
      : name === 'node:fs/promises' ? { mkdtemp: async () => profile, rm }
      : require(name),
    process: launcherProcess, __dirname: exampleDir, console: { error: logError },
  }, { filename: launcher })

  await vi.waitFor(() => expect(spawn).toHaveBeenCalledWith('electron-fixture', [join(exampleDir, 'dist', 'main.js'), '--smoke'], {
    stdio: 'inherit', env: { LOOM_ELECTRON_SMOKE_DIR: profile },
  }))
  expect(rm).not.toHaveBeenCalled()

  child.emit('exit', childCode, null)
  await Promise.resolve()
  expect(rm).not.toHaveBeenCalled()
  child.emit('close', childCode, null)
  await completion
  expect(rm).toHaveBeenCalledExactlyOnceWith(profile, expect.objectContaining({ recursive: true, force: true }))
  expect(launcherProcess.exitCode).toBe(expectedCode)
  expect(logError).toHaveBeenCalledExactlyOnceWith('ELECTRON_CLEANUP_FAILED:', cleanupError)
})
