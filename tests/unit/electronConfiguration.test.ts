import { EventEmitter } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { hardwareWorkspaceBinding, readDockerProfile } from '../../examples/electron/docker-profile.js'
import * as appDesign from '../../examples/electron/app-design.js'
import * as projectDesign from '../../examples/electron/project-design.js'
import * as drawingRun from '../../examples/electron/drawing-run.js'
import * as drawingResult from '../../examples/electron/drawing-result.js'
import * as diagramAvailability from '../../examples/electron/diagram-availability.js'
import * as diagramMock from '../../examples/electron/diagram-mock.js'
import * as hostActions from '../../examples/electron/host-actions.js'
import * as hostCatalog from '../../examples/electron/host-catalog.js'
import * as platformKnowledge from '../../examples/electron/platform-knowledge.js'
import * as projectNavigationMock from '../../examples/electron/project-navigation-mock.js'
import { accountDirectoryName } from '../../examples/electron/result-history.js'
import * as dockerAttachments from '../../examples/electron/docker-attachment.js'
import * as attachments from '../../examples/electron/document-attachment.js'
import { DOCX_MAX_FILE_SIZE, PDF_MAX_EXTRACT_SIZE } from '../../runtime/icode/src/constants/apiLimits.js'
import * as settings from '../../examples/electron/settings.js'
import { RunBudget } from '../../examples/electron/run-budget.js'
import { ToolActivityTracker } from '../../examples/electron/tool-activity.js'
import { ContainerSessionProxy } from '../../src/container/containerSessionProxy.js'
import { createSessionManager, type InteractionResponse, type PendingInteraction, type PersistedTurn, type RunInput, type SessionOptions, type SkillsStatus } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const require = createRequire(import.meta.url)
const exampleDir = join(process.cwd(), 'examples', 'electron')
const mainScript = ts.transpileModule(readFileSync(join(exampleDir, 'main.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const hardwareProjectInfo = {
  name: 'fixture project', image: 'fixture-image:1', profile: 'tb3/sim',
  workspaceRoot: '/ros2_ws', workingDirectory: '/ros2_ws/src/tb3_qywx',
  domainKnowledgeDir: '/qywx-bundle/tb3_qywx/.qywx',
  skillsDirs: ['/qywx-bundle/tb3_qywx/.qywx/development/navigation'],
}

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
  const exampleDistDir = join(dir, 'dist')
  const workspaceRoot = join(dir, 'workspace')
  mkdirSync(workspaceRoot)
  mkdirSync(join(dir, 'skills'))
  const authoring = join('skills', appDesign.APP_DESIGN_SKILL, 'references', 'authoring.md')
  mkdirSync(join(dir, dirname(authoring)), { recursive: true })
  cpSync(join(exampleDir, authoring), join(dir, authoring))
  cpSync(join(exampleDir, 'domainKnowledge'), join(dir, 'domainKnowledge'), { recursive: true })
  writeFileSync(join(dir, 'host-actions.md'), readFileSync(join(exampleDir, 'host-actions.md')))
  writeFileSync(join(dir, 'scene-instructions.md'), readFileSync(join(exampleDir, 'scene-instructions.md')))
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
  const prepareHardwareDocker = vi.fn(async (_project: unknown, context: string) => {
    if (context === 'colima') throw new Error('Docker context「colima」准备失败。SDK Bridge 预检失败。')
    const sample = readDockerProfile(['--docker', join(exampleDir, 'docker-profile.example.json')])!
    return {
      ...sample, domainKnowledgeDir: hardwareProjectInfo.domainKnowledgeDir, skillsDirs: hardwareProjectInfo.skillsDirs,
      hardwareChecks: [{ name: 'startup.groups.main', status: 'pending-build' }],
    }
  })
  const showProjectDialog = vi.fn(async (_window: unknown, options: { properties: string[] }) => {
    const name = options.properties.includes('openDirectory') ? 'project' : 'project.zip'
    return { canceled: false, filePaths: [join(dir, name)] }
  })
  const showProfileDialog = vi.fn(async (_window: unknown, _options: unknown) => ({ response: 0 }))
  const hardwareProject = { id: 'a'.repeat(64), root: realpathSync(dir), info: hardwareProjectInfo }
  const importHardwareProject = vi.fn(async (
    _path: string, _home: string, _source: string, _choose: (profiles: string[]) => Promise<string | undefined>,
  ): Promise<typeof hardwareProject | undefined> => hardwareProject)
  const restoreHardwareProject = vi.fn(async (_home: string, _id: string, _profile: string) => hardwareProject)
  const listSkills = vi.fn(async (_options: unknown): Promise<SkillsStatus> => ({
    status: 'loaded', directories: [], skills: [], warnings: [], totalSkills: 0, truncated: false,
  }))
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
      requestSingleInstanceLock: () => true,
      on: (event: string, callback: (...args: any[]) => Promise<any>) => appEvents.set(event, callback),
      quit: () => {}, exit: (code: number) => { exitCodes.push(code) },
    },
    clipboard: {
      writeText: (text: string) => { copiedTexts.push(text) },
    },
    dialog: {
      showOpenDialog: showProjectDialog,
      showMessageBox: showProfileDialog,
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
      : name === 'node:os' ? { homedir: () => dir }
      : name === '@loom/agent-sdk' ? {
          createSessionManager,
          listSkills,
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
      : name === './document-smoke' ? { checkDocumentUpload: async () => {}, documentSmokeReply: () => undefined }
      : name === './skills-smoke' ? { checkSkillsDemo: async () => {} }
      : name === './app-design' ? appDesign
      : name === './project-design' ? projectDesign
      : name === './drawing-run' ? drawingRun
      : name === './drawing-result' ? drawingResult
      : name === './result-history' ? {
          accountDirectoryName,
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
      : name === './diagram-availability' ? diagramAvailability
      : name === './diagram-mock' ? diagramMock
      : name === './diagram-smoke' ? { checkDiagramDemo: async () => {} }
      : name === './run-budget' ? { RunBudget }
      : name === './docker-attachment' ? { pinDockerTarget: async (target: object) => ({ ...target, containerId: 'b'.repeat(64) }) }
      : name === './document-attachment' ? attachments
      : name === './docker-profile' ? { hardwareWorkspaceBinding, readDockerProfile }
      : name === './hardware-project' ? { importHardwareProject, restoreHardwareProject }
      : name === './hardware-docker' ? {
          listHardwareDockerContexts: async () => ({ names: ['colima', 'colima-tb3-loom'], current: 'colima' }),
          prepareHardwareDocker,
        }
      : name === './tool-activity' ? {
          createTimingLog: () => ({ append: () => {}, flush: async () => {} }),
          ToolActivityTracker,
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
    console: { ...console, error: logError }, AbortController, AbortSignal, Buffer, Error, setTimeout, clearTimeout,
  }
  const cleanup = () => {
    create.mockRestore()
    resume.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
  const launch = async () => {
    try {
      runInNewContext(mainScript, { ...context, exports: {} }, { filename: join(exampleDir, 'main.ts') })
    } catch (err) {
      if (err !== startupExit) {
        cleanup()
        throw err
      }
    }
    await new Promise<void>(resolve => setImmediate(resolve))
    return { sender: capturedWebContents, senderFrame: mainFrame }
  }
  const trustedEvent = await launch()
  const configure = (model: string, options: Record<string, unknown> = {}) => handlers.get('agent:configure')!(trustedEvent, {
    baseUrl: 'http://127.0.0.1', model, apiKey: 'next-fixture-key', workspaceRoot, ...options,
  })
  return {
    dir, configure, handlers, trustedEvent, mainFrame, appEvents, exitCodes, logError, copiedTexts, sentEvents, create,
    prepareHardwareDocker, showProjectDialog, showProfileDialog, importHardwareProject, listSkills, saved: () => settings.loadSettings(settingsPath),
    hardwareProject, restoreHardwareProject, restart: launch,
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

it.each(['文字 样本.pdf', '到货 验收.docx'])('submits only the selected %s for the active session and retains the draft on rejection', async sample => {
  const send = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ runId: 'pdf-run' })
  const f = await fixture(async () => ({
    getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance', persistence: { mode: 'disabled' } }),
    send, dispose: async () => {},
  }))
  try {
    await f.configure('fixture')
    const source = join(f.dir, sample)
    const bytes = readFileSync(join(exampleDir, 'tests/fixtures', sample))
    writeFileSync(source, bytes)
    const choose = f.handlers.get('agent:selectDocument')!
    const submit = (id: string) => f.handlers.get('agent:send')!(f.trustedEvent, { text: '核对条款' }, id)
    await expect(choose(f.trustedEvent, 'another instance')).rejects.toThrow('会话已变化')
    f.showProjectDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
    const draft = await choose(f.trustedEvent, 'instance')
    expect(Object.keys(draft).sort()).toEqual(['id', 'name'])
    expect(draft.name).toBe(sample)
    expect(f.showProjectDialog.mock.lastCall?.[1]).toMatchObject({ filters: [{ extensions: ['pdf', 'docx'] }] })
    await expect(submit(source)).rejects.toThrow('附件已失效')
    await expect(submit(draft.id)).rejects.toThrow('busy')
    await expect(submit(draft.id)).resolves.toEqual({ runId: 'pdf-run' })
    const mention = send.mock.lastCall![0].text.match(/@"([^"]+)"/)[1]
    expect(readFileSync(join(f.dir, 'workspace', mention))).toEqual(bytes)
    await expect(submit(draft.id)).rejects.toThrow('附件已失效')
  } finally {
    f.cleanup()
  }
})

it('cancels a DOCX send during preparation, removes the copy and keeps the same draft available for retry', async () => {
  const send = vi.fn().mockResolvedValue({ runId: 'retry' })
  const cancel = vi.fn().mockResolvedValue({ confirmed: true })
  const f = await fixture(async () => ({
    getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance', persistence: { mode: 'disabled' } }),
    send, cancel, dispose: async () => {},
  }))
  const prepare = attachments.prepareDocumentReference
  let staged!: () => void, release!: () => void
  const stagedPromise = new Promise<void>(resolve => { staged = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const interception = vi.spyOn(attachments, 'prepareDocumentReference').mockImplementationOnce(async (...args) => {
    const prepared = await prepare(...args)
    staged()
    await gate
    return prepared
  })
  try {
    await f.configure('fixture')
    const source = join(f.dir, '签章.docx')
    cpSync(join(exampleDir, 'tests/fixtures/到货 验收.docx'), source)
    f.showProjectDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
    const draft = await f.handlers.get('agent:selectDocument')!(f.trustedEvent, 'instance')
    const submit = () => f.handlers.get('agent:send')!(f.trustedEvent, { text: '看印章' }, draft.id)
    const pending = submit()
    await stagedPromise
    expect(await f.handlers.get('agent:cancel')!(f.trustedEvent)).toEqual({ confirmed: true })
    release()
    await expect(pending).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    expect(readdirSync(join(f.dir, 'workspace'))).toEqual([])
    await expect(submit()).resolves.toEqual({ runId: 'retry' })
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    release()
    interception.mockRestore()
    f.cleanup()
  }
})

it.each(['invalid header', 'modified after selection'])('rejects a PDF with %s before copying it', async scenario => {
  const root = mkdtempSync(join(tmpdir(), 'loom-pdf-invalid-'))
  try {
    const workspace = join(root, 'workspace')
    const source = join(root, '附件.pdf')
    mkdirSync(workspace)
    if (scenario === 'invalid header') writeFileSync(source, 'plain text')
    else cpSync(join(exampleDir, 'tests/fixtures/文字 样本.pdf'), source)
    const selection = await attachments.selectDocument(source)
    if (scenario === 'modified after selection') writeFileSync(source, '%PDF-replaced')
    await expect(attachments.prepareDocumentReference(selection, workspace)).rejects.toThrow(
      scenario === 'invalid header' ? 'PDF 标识' : '文件已变化',
    )
    expect(readdirSync(workspace)).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects legacy Word files and mismatched DOCX headers before creating a workspace copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-document-header-'))
  try {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const legacy = join(root, 'report.doc')
    cpSync(join(exampleDir, 'tests/fixtures/到货 验收.docx'), legacy)
    await expect(attachments.selectDocument(legacy)).rejects.toThrow('PDF 或 DOCX')
    const renamed = join(root, 'report.docx')
    cpSync(join(exampleDir, 'tests/fixtures/文字 样本.pdf'), renamed)
    await expect(attachments.prepareDocumentReference(await attachments.selectDocument(renamed), workspace)).rejects.toThrow('ZIP 标识')
    expect(readdirSync(workspace)).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps the DOCX extension when staging a filename unsafe for @ references', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-document-name-'))
  try {
    const source = join(root, 'report#1.DOCX')
    cpSync(join(exampleDir, 'tests/fixtures/到货 验收.docx'), source)
    const prepared = await attachments.prepareDocumentReference(await attachments.selectDocument(source), root)
    expect(prepared.mention).toMatch(/^@"\.\/docx-attachment-[^/]+\/document\.docx"$/)
    expect(readFileSync(join(root, prepared.mention.slice(2, -1)))).toEqual(readFileSync(source))
    await prepared.discard?.()
    expect(readdirSync(root)).toEqual(['report#1.DOCX'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['limit.pdf', Buffer.from('%PDF-1.7\n'), PDF_MAX_EXTRACT_SIZE],
  ['limit.docx', Buffer.from([0x50, 0x4b, 3, 4]), DOCX_MAX_FILE_SIZE],
] as const)('accepts %s at the Runtime size limit and rejects one more byte at selection', async (name, header, maxBytes) => {
  const root = mkdtempSync(join(tmpdir(), 'loom-pdf-limit-'))
  try {
    const source = join(root, name)
    writeFileSync(source, header)
    truncateSync(source, maxBytes)
    const selection = await attachments.selectDocument(source)
    await expect(attachments.prepareDocumentReference(selection, root)).resolves.toMatchObject({ mention: `@"./${name}"` })
    truncateSync(source, maxBytes + 1)
    await expect(attachments.selectDocument(source)).rejects.toThrow('100 MiB')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects a PDF grown past the size limit before host or Docker staging', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-pdf-growth-'))
  const readable = vi.fn(async () => false)
  const copy = vi.fn(async () => async () => {})
  const docker = vi.spyOn(dockerAttachments, 'dockerAttachmentWorkspace').mockReturnValue({ readable, copy })
  try {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const source = join(root, 'external.pdf')
    writeFileSync(source, '%PDF-1.7\n')
    const selection = await attachments.selectDocument(source)
    truncateSync(source, PDF_MAX_EXTRACT_SIZE + 1)
    await expect(attachments.prepareDocumentReference(selection, workspace)).rejects.toThrow('100 MiB')
    await expect(attachments.prepareDocumentReference(selection, '/work', {
      kind: 'docker', containerId: 'a'.repeat(64), mounts: [{ hostPath: workspace, containerPath: '/work', readOnly: false }],
    })).rejects.toThrow('100 MiB')
    expect(readdirSync(workspace)).toEqual([])
    expect(readable).not.toHaveBeenCalled()
    expect(copy).not.toHaveBeenCalled()
  } finally {
    docker.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})

it('references Docker PDFs by container path and copies external PDFs into distinct locations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-pdf-mount-'))
  const discard = vi.fn(async () => {})
  const copy = vi.fn(async () => discard)
  const readable = vi.fn(async () => true)
  const docker = vi.spyOn(dockerAttachments, 'dockerAttachmentWorkspace').mockReturnValue({ readable, copy })
  try {
    const mounts = [{ hostPath: dir, containerPath: '/robot', readOnly: false }]
    const workspace = join(dir, 'workspace')
    mkdirSync(workspace)
    for (const source of [join(workspace, '图纸.pdf'), join(dir, '图纸.pdf')]) {
      cpSync(join(exampleDir, 'tests/fixtures/文字 样本.pdf'), source)
    }
    const prepare = async (source: string) => attachments.prepareDocumentReference(await attachments.selectDocument(source), '/robot/workspace', { kind: 'docker', containerId: 'a'.repeat(64), mounts })
    expect(await prepare(join(workspace, '图纸.pdf'))).toEqual({ mention: '@"/robot/workspace/图纸.pdf"', discard: undefined })
    const first = await prepare(join(dir, '图纸.pdf'))
    const second = await prepare(join(dir, '图纸.pdf'))
    expect(first.mention).toContain('@"/robot/workspace/pdf-attachment-')
    expect(first.mention).not.toBe(second.mention)
    expect(copy).toHaveBeenCalledTimes(2)
    expect(readable).toHaveBeenCalledWith('/robot/workspace/图纸.pdf')
    readable.mockResolvedValue(false)
    expect((await prepare(join(workspace, '图纸.pdf'))).mention).toContain('/pdf-attachment-')
    await first.discard?.()
    expect(discard).toHaveBeenCalledOnce()
  } finally {
    docker.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Electron Docker startup failure', () => {
  it.each([
    ['missing profile before another flag', () => ['--docker', '--unexpected'], /Use --docker <profile\.json>/],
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

it.each([
  ['hardware:importZip', 'zip', 'openFile', 'project.zip'],
  ['hardware:importDirectory', 'directory', 'openDirectory', 'project'],
] as const)('keeps configuration from %s on a Docker context failure and uses it for the retry and session', async (channel, source, property, name) => {
  const create = vi.spyOn(ContainerSessionProxy, 'create').mockResolvedValue({
    sessionId: 'test',
    getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance' }),
    dispose: async () => {},
  } as unknown as ContainerSessionProxy)
  const f = await fixture(async () => { throw new Error('Unexpected host session') }, { startupArgs: () => ['--docker'] })
  try {
    const invoke = (channel: string, ...args: unknown[]) => f.handlers.get(channel)!(f.trustedEvent, ...args)
    expect((await f.bootstrap()).defaults).toMatchObject({
      scene: 'hardware-skill-development', hardwareImportMode: true, workspaceRoot: '',
    })
    await expect(f.configure('test')).rejects.toThrow('请先导入项目并准备 Docker 环境')
    await expect(invoke('agent:listSessions')).resolves.toEqual({ sessions: [], nextCursor: null })
    expect(f.historyCalls).toEqual([])
    await expect(invoke('hardware:prepareDocker')).rejects.toThrow('请先导入硬件项目')

    await expect(invoke('hardware:listDockerContexts')).resolves.toEqual({ names: ['colima', 'colima-tb3-loom'], current: 'colima' })
    await expect(invoke(channel)).resolves.toEqual(hardwareProjectInfo)
    expect(f.showProjectDialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ properties: [property] }))
    expect(f.importHardwareProject).toHaveBeenCalledWith(join(f.dir, name), join(f.dir, 'hardware-projects'), source, expect.any(Function))
    await expect(invoke('hardware:prepareDocker', 'colima')).rejects.toThrow('SDK Bridge 预检失败')
    expect((await f.bootstrap()).defaults).toMatchObject({
      workspaceRoot: hardwareProjectInfo.workspaceRoot,
      domainKnowledgeDir: hardwareProjectInfo.domainKnowledgeDir,
      skillsDirs: hardwareProjectInfo.skillsDirs,
    })
    await expect(f.configure('test')).rejects.toThrow('请先导入项目并准备 Docker 环境')
    await expect(invoke('hardware:prepareDocker', 'colima-tb3-loom')).resolves.toEqual({
      containerId: 'tb3-demo', context: 'colima-tb3-loom',
      checks: [{ name: 'startup.groups.main', status: 'pending-build' }],
    })
    expect(f.prepareHardwareDocker.mock.calls.map(([, context]) => context)).toEqual(['colima', 'colima-tb3-loom'])
    expect((await f.bootstrap()).defaults).toMatchObject({
      hardwareDockerContext: 'colima-tb3-loom',
      hardwareChecks: [{ name: 'startup.groups.main', status: 'pending-build' }],
    })
    await expect(invoke(channel)).rejects.toThrow('当前窗口无法导入')
    await expect(f.configure('test', { domainKnowledgeDir: '', skillsDirs: [] })).resolves.toMatchObject({
      scene: 'hardware-skill-development', workspaceRoot: '/ros2_ws',
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: '/ros2_ws', executionTarget: expect.objectContaining({ kind: 'docker', containerId: 'b'.repeat(64) }),
      domainKnowledgeDir: hardwareProjectInfo.domainKnowledgeDir, skillsDirs: hardwareProjectInfo.skillsDirs,
    }))
    expect(f.listSkills).toHaveBeenCalledWith(expect.objectContaining({
      skillsDirs: hardwareProjectInfo.skillsDirs, executionTarget: expect.objectContaining({ containerId: 'b'.repeat(64) }),
    }))
  } finally {
    create.mockRestore()
    f.cleanup()
  }
})

it('uses the profile selected in the native dialog and leaves the previous project selected when canceled', async () => {
  const f = await fixture(async () => { throw new Error('Unexpected session') }, { startupArgs: () => ['--docker'] })
  try {
    const profiles = ['go2w/dev', 'usv_px4/dev', 'usv_px4/offline']
    const go2w = { ...hardwareProjectInfo, profile: 'go2w/dev' }
    f.importHardwareProject.mockImplementation(async (_path, _home, _source, choose) =>
      await choose(profiles) === 'go2w/dev' ? { ...f.hardwareProject, info: go2w } : undefined)
    const selectDirectory = () => f.handlers.get('hardware:importDirectory')!(f.trustedEvent)
    await expect(selectDirectory()).resolves.toEqual(go2w)
    expect(f.showProfileDialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      buttons: [...profiles, '取消'], cancelId: profiles.length,
    }))
    f.showProfileDialog.mockResolvedValueOnce({ response: profiles.length })
    await expect(selectDirectory()).resolves.toBeUndefined()
    expect((await f.bootstrap()).defaults.hardwareProject).toEqual(go2w)
  } finally {
    f.cleanup()
  }
})

it('restores the selected project and account-scoped history on restart before preparing Docker', async () => {
  const f = await fixture(async () => { throw new Error('Unexpected session') }, { startupArgs: () => ['--docker'] })
  try {
    await f.handlers.get('hardware:importDirectory')!(f.trustedEvent)
    await f.handlers.get('hardware:prepareDocker')!(f.trustedEvent, 'colima-tb3-loom')
    const event = await f.restart()
    const defaults = (await f.handlers.get('agent:bootstrap')!(event)).defaults
    expect(defaults).toMatchObject({ hardwareProject: hardwareProjectInfo, hardwareDockerContext: 'colima-tb3-loom' })
    expect(defaults.dockerContainer).toBeUndefined()
    const { id, root } = f.hardwareProject
    expect(f.restoreHardwareProject).toHaveBeenCalledWith(join(f.dir, 'hardware-projects'), id, 'tb3/sim')
    expect(f.prepareHardwareDocker).toHaveBeenCalledTimes(1)

    const options = { sessionId: 'saved-session', userId: 'tester' }
    await f.handlers.get('agent:listSessions')!(event, { userId: options.userId })
    const page = await f.handlers.get('agent:getSessionMessages')!(event, options)
    expect(page.turns[0].messages[0].text).toBe('hello history')
    await f.handlers.get('agent:hasPersistedSession')!(event, options)
    await expect(f.handlers.get('agent:deletePersistedSession')!(event, options)).rejects.toThrow('请先准备 Docker')
    expect(f.historyCalls.map(call => call.method)).toEqual(['list', 'read', 'has'])
    for (const call of f.historyCalls) {
      expect(call.options).toMatchObject({
        userId: 'tester',
        workspaceRoot: '/ros2_ws',
        executionTarget: {
          kind: 'docker',
          workspaceId: id,
          hostStateDir: join(root, 'state'),
          mounts: [{ hostPath: join(root, 'workspace'), containerPath: '/ros2_ws', readOnly: false }],
        },
      })
    }
  } finally {
    f.cleanup()
  }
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
  it('starts a plain assistant when the working directory contains host drawing storage', async () => {
    const f = await fixture(async () => ({
      getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance' }),
      dispose: async () => {},
    }))
    try {
      await expect(f.configure('fixture', { workspaceRoot: f.dir, permissionMode: 'bypassPermissions' }))
        .resolves.toMatchObject({ scene: 'assistant' })
      expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'bypassPermissions' }))
    } finally {
      f.cleanup()
    }
  })

  it('uses the bundled reference directory for the former generated default', async () => {
    const f = await fixture(async () => ({
      getState: () => ({ lifecycle: 'ready', sessionId: 'test', sessionInstanceId: 'instance' }),
      dispose: async () => {},
    }))
    try {
      const { domainKnowledgeDir } = (await f.bootstrap()).defaults
      const legacy = join(domainKnowledgeDir, '..', 'dist', 'knowledge-views', 'assistant')
      await f.save({ domainKnowledgeDir: legacy })
      expect((await f.bootstrap()).defaults.domainKnowledgeDir).toBe(domainKnowledgeDir)
      await f.configure('fixture', { domainKnowledgeDir: legacy })
      expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
        domainKnowledgeDir: process.platform === 'win32' ? domainKnowledgeDir : realpathSync(domainKnowledgeDir),
      }))
    } finally {
      f.cleanup()
    }
  })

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

it.each(['workspaceRoot', 'domainKnowledgeDir', 'skillsDirs'])(
  'keeps the account design store outside an ordinary assistant’s %s',
  async field => {
    const f = await fixture(async () => ({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} }))
    try {
      const storage = projectDesign.projectDesignStorageRoot(f.dir, f.dir)
      mkdirSync(storage, { recursive: true })
      await expect(f.configure('fixture', { [field]: field === 'skillsDirs' ? [storage] : storage }))
        .rejects.toThrow(/正式设计存储重合/)
      expect(f.create).not.toHaveBeenCalled()
      expect(f.listSkills).not.toHaveBeenCalled()
    } finally {
      f.cleanup()
    }
  },
)

it.each(['workspaceRoot', 'domainKnowledgeDir', 'skillsDirs'])(
  'rejects an unavailable %s before starting the local session',
  async field => {
    const f = await fixture(async () => ({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} }))
    try {
      const missing = join(f.dir, 'missing-tool-directory')
      await expect(f.configure('fixture', { [field]: field === 'skillsDirs' ? [missing] : missing }))
        .rejects.toThrow(/无法校验绘图工具目录/)
      expect(f.listSkills).not.toHaveBeenCalled()
      expect(f.create).not.toHaveBeenCalled()
    } finally {
      f.cleanup()
    }
  },
)

it.skipIf(process.platform === 'win32')('uses the checked workspace when an alias changes during startup', async () => {
  const f = await fixture(async () => ({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} }))
  try {
    const original = join(f.dir, 'workspace')
    const replacement = join(f.dir, 'another-workspace')
    const alias = join(f.dir, 'workspace-alias')
    mkdirSync(replacement)
    symlinkSync(original, alias, 'dir')
    const scan = f.listSkills.getMockImplementation()!
    f.listSkills.mockImplementationOnce(async options => {
      unlinkSync(alias)
      symlinkSync(replacement, alias, 'dir')
      return scan(options)
    })

    await f.configure('fixture', { workspaceRoot: alias, skillsDirs: [join(f.dir, 'skills')] })
    expect(realpathSync(alias)).toBe(realpathSync(replacement))
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: realpathSync(original) }))
  } finally {
    f.cleanup()
  }
})

it('rechecks the authorized workspace after the skill scan', async () => {
  const f = await fixture(async () => ({ getState: () => ({ lifecycle: 'ready' }), dispose: async () => {} }))
  try {
    const workspace = join(f.dir, 'workspace')
    const scan = f.listSkills.getMockImplementation()!
    f.listSkills.mockImplementationOnce(async options => {
      renameSync(workspace, join(f.dir, 'moved-workspace'))
      return scan(options)
    })

    await expect(f.configure('fixture', { workspaceRoot: workspace, skillsDirs: [join(f.dir, 'skills')] }))
      .rejects.toThrow(/无法校验绘图工具目录/)
    expect(f.listSkills).toHaveBeenCalledOnce()
    expect(f.create).not.toHaveBeenCalled()
  } finally {
    f.cleanup()
  }
})

it('keeps ordinary assistant approvals available until the drawing skill is invoked', async () => {
  const respond = vi.fn(async (_response: InteractionResponse) => {})
  const approvals = ['ordinary-bash', 'drawing-bash']
  const runId = 'assistant-run'
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    const event = { sessionId: 'chat', sessionInstanceId: 'chat', runId, timestamp: Date.now() }
    const pendingInteractions: PendingInteraction[] = []
    const request = (interactionId: string) => {
      const interaction = { interactionId, runId, kind: 'approval', toolName: 'Bash', toolUseId: interactionId, input: {} } as const
      pendingInteractions.push(interaction)
      options.onEvent({ ...event, sequence: pendingInteractions.length, type: 'interaction.requested', interaction })
    }
    return {
      sessionId: 'chat', respond,
      getState: () => ({ lifecycle: 'ready', sessionId: 'chat', sessionInstanceId: 'chat',
        activeRun: pendingInteractions.length ? { runId, pendingInteractions } : undefined }),
      send: async () => {
        options.onEvent({ ...event, sequence: 0, type: 'run.state', status: 'started' })
        request(approvals[0])
        return { runId }
      },
      invokeDrawing: () => {
        const skill = { name: appDesign.APP_DESIGN_SKILL, trigger: 'model', skillDir: '', skillFile: '' } as const
        options.onEvent({ ...event, sequence: 2, type: 'context.skill_invoked', skill })
        request(approvals[1])
      },
      dispose: async () => options.onEvent({ ...event, sequence: 4, type: 'session.state', state: 'closed' }),
    }
  })
  try {
    f.listSkills.mockResolvedValue({ status: 'loaded', directories: [], warnings: [], totalSkills: 1, truncated: false,
      skills: [{ name: appDesign.APP_DESIGN_SKILL, description: '', skillDir: '', skillFile: '', userInvocable: true, disableModelInvocation: false }],
    })
    await f.configure('fixture', { skillsDirs: [join(f.dir, 'skills')] })
    const ipcRespond = f.handlers.get('agent:respond')!
    await f.handlers.get('agent:send')!(f.trustedEvent, '普通助手任务')
    expect((await f.bootstrap()).sessionState.activeRun.pendingInteractions.map(({ interactionId }: PendingInteraction) => interactionId))
      .toEqual([approvals[0]])
    await ipcRespond(f.trustedEvent, { interactionId: approvals[0], kind: 'approval', decision: 'allow' })
    expect(respond).toHaveBeenCalledWith({ interactionId: approvals[0], kind: 'approval', decision: 'allow' })
    const session = await f.create.mock.results[0].value as unknown as { invokeDrawing: () => void }
    session.invokeDrawing()
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ interactionId: approvals[1], decision: 'deny' }))
    expect((await f.bootstrap()).sessionState.activeRun.pendingInteractions).toEqual([])
    await expect(ipcRespond(f.trustedEvent, { interactionId: approvals[1], kind: 'approval', decision: 'allow' }))
      .rejects.toThrow(/额外工具权限/)
  } finally {
    await f.appEvents.get('before-quit')!({ preventDefault() {} })
    f.cleanup()
  }
})

it('keeps chat and history available while a corrupt old formal version blocks drawing', async () => {
  const send = vi.fn(async (_input: RunInput) => ({ runId: 'chat-after-migration' }))
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    const sessionId = options.sessionId ?? 'chat'
    return {
      sessionId, send,
      getState: () => ({ lifecycle: 'ready', sessionId, sessionInstanceId: sessionId }),
      dispose: async () => options.onEvent({
        sessionId, sessionInstanceId: sessionId, sequence: 1, timestamp: Date.now(),
        type: 'session.state', state: 'closed',
      }),
    }
  })
  try {
    const userId = 'migration-warning'
    const accountKey = accountDirectoryName(userId)
    const root = realpathSync(f.dir)
    const designs = projectDesign.projectDesignStorageRoot(root, root)
    const oldWorkspace = join(root, 'drawing-workspaces', accountKey)
    const versions = projectDesign.legacyProjectDesignDirectory(designs, oldWorkspace, userId)
    const oldVersion = join(versions, '1.json')
    mkdirSync(versions, { recursive: true })
    writeFileSync(oldVersion, '{')

    f.listSkills.mockResolvedValue({
      status: 'loaded', directories: [], skills: [{
        name: appDesign.APP_DESIGN_SKILL, description: '', skillDir: '', skillFile: '',
        userInvocable: true, disableModelInvocation: false,
      }], warnings: [], totalSkills: 1, truncated: false,
    })
    const { history, sessionState } = await f.configure('fixture', {
      userId, sessionId: 'chat', persistence: 'resume_only', skillsDirs: [join(f.dir, 'skills')],
    })
    expect(history).toContainEqual(expect.objectContaining({ role: 'system', text: expect.stringContaining('旧账户设计无法迁移') }))
    expect(history).toContainEqual(expect.objectContaining({ id: 'm-1', text: 'hello history' }))
    const sendMessage = f.handlers.get('agent:send')!
    await expect(sendMessage(f.trustedEvent, { text: '改图', skill: appDesign.APP_DESIGN_SKILL }))
      .rejects.toThrow(/旧账户设计无法迁移/)
    const readDesign = f.handlers.get('agent:readAccountDesign')!
    expect(() => readDesign(f.trustedEvent, { sessionId: sessionState.sessionId, userId }))
      .toThrow(/旧账户设计无法迁移/)
    await expect(sendMessage(f.trustedEvent, '继续对话')).resolves.toEqual({ runId: 'chat-after-migration' })
    expect(send).toHaveBeenCalledWith({ text: '继续对话', skill: undefined })

    await f.configure('fixture', { userId, scene: 'drawing' })
    await expect(sendMessage(f.trustedEvent, '开始绘图')).rejects.toThrow(/旧账户设计无法迁移/)
    expect(send).toHaveBeenCalledTimes(1)
    expect(readFileSync(oldVersion, 'utf8')).toBe('{')
    expect(existsSync(join(designs, 'accounts', accountKey, 'app-design.json'))).toBe(false)

    const { design, goals, review } = diagramMock.mockDrawingResult({ revision: null, design: null, goals: [], review: [] }, false)
    const version = JSON.stringify({ revision: '1', design, goals, review, confirmations: [] })
    writeFileSync(oldVersion, version)
    const reopened = await f.configure('fixture', { userId, scene: 'drawing' })
    expect(readDesign(f.trustedEvent, { sessionId: reopened.sessionState.sessionId, userId }).data).toEqual(design)
    expect(readFileSync(oldVersion, 'utf8')).toBe(version)
  } finally {
    await f.appEvents.get('before-quit')!({ preventDefault() {} })
    f.cleanup()
  }
})

it.each([
  { hashedTitle: '旧版助手后来保存的图', malformed: false, response: 0, expected: '旧版助手后来保存的图' },
  { hashedTitle: null, malformed: false, response: 0, expected: '更早的工作区图稿' },
  { hashedTitle: null, malformed: true, response: 0, expected: '更早的工作区图稿' },
  { hashedTitle: '旧版助手后来保存的图', malformed: false, response: 1, expected: undefined },
])('uses the confirmed legacy drawing baseline ($hashedTitle, $malformed, $response)', async ({ hashedTitle, malformed, response, expected }) => {
  let baseline: projectDesign.ProjectDesignVersion | undefined
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    const { contextPath } = JSON.parse(/<host_drawing_context>\n(.+)\n<\/host_drawing_context>/.exec(options.instructions!)![1])
    return {
      getState: () => ({ lifecycle: 'ready', sessionId: options.sessionId, sessionInstanceId: 'drawing-instance' }),
      send: async () => {
        const { currentDesignPath } = JSON.parse(readFileSync(contextPath, 'utf8'))
        baseline = JSON.parse(readFileSync(currentDesignPath, 'utf8'))
        return { runId: 'legacy-drawing' }
      },
      dispose: async () => options.onEvent({
        sessionId: options.sessionId!, sessionInstanceId: 'drawing-instance', sequence: 1, timestamp: Date.now(),
        type: 'session.state', state: 'closed',
      }),
    }
  })
  try {
    const userId = 'draft-import'
    const accountKey = accountDirectoryName(userId)
    const root = realpathSync(f.dir)
    const designs = projectDesign.projectDesignStorageRoot(root, root)
    const oldWorkspace = join(root, 'drawing-workspaces', accountKey)
    const versions = projectDesign.legacyProjectDesignDirectory(designs, oldWorkspace, userId)
    mkdirSync(versions, { recursive: true })
    mkdirSync(oldWorkspace, { recursive: true })
    const hashedPath = join(versions, 'app-design.json')
    const originalPath = join(oldWorkspace, 'app-design.json')
    const hashedDraft = hashedTitle === null ? null : { ...diagramMock.mockAppDesign, title: hashedTitle }
    const hashed = malformed ? '{' : JSON.stringify(hashedDraft) + '\n'
    const original = JSON.stringify({ ...diagramMock.mockAppDesign, title: '更早的工作区图稿' })
    writeFileSync(hashedPath, hashed)
    writeFileSync(originalPath, original)
    f.showProfileDialog.mockResolvedValueOnce({ response })

    const { history } = await f.configure('fixture', { scene: 'drawing', userId })
    if (malformed) {
      expect(history).toContainEqual(expect.objectContaining({ role: 'system', text: expect.stringContaining('旧账户图稿无法读取') }))
    } else {
      expect(history).toEqual([])
    }
    expect(f.showProfileDialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      detail: hashedTitle ?? '更早的工作区图稿',
    }))
    await f.handlers.get('agent:send')!(f.trustedEvent, '查看现有基础')
    expect(baseline).toMatchObject(expected === undefined
      ? { revision: null, design: null }
      : { revision: expect.stringMatching(/^legacy:/), design: { title: expected } })
    expect(existsSync(join(designs, 'accounts', accountKey, 'app-design.json'))).toBe(false)
    expect(readFileSync(hashedPath, 'utf8')).toBe(hashed)
    expect(readFileSync(originalPath, 'utf8')).toBe(original)
  } finally {
    await f.appEvents.get('before-quit')!({ preventDefault() {} })
    f.cleanup()
  }
})

it('shares one formal app-design.json between assistant and drawing sessions', async () => {
  let run = 0
  let formalPath: string
  let customCatalog: string
  const labels = ['助手首稿', '绘图场景修改', '常驻助手续改']
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    const context = /<host_drawing_context>\n(.+)\n<\/host_drawing_context>/.exec(options.instructions!)![1]
    const { contextPath } = JSON.parse(context)
    const sessionId = options.sessionId ?? 'assistant-test'
    expect(options.permissionMode).toBe('default')
    expect(dirname(contextPath)).toBe(options.outputDir ?? options.workspaceRoot)
    expect([options.workspaceRoot, options.outputDir]).not.toContain(dirname(formalPath))
    const getState = () => ({ lifecycle: 'ready', sessionId, sessionInstanceId: sessionId, persistence: { mode: 'disabled' } })
    return {
      sessionId, getState,
      send: async () => {
        const runId = `design-${++run}`
        const event = { sessionId, sessionInstanceId: sessionId, runId, timestamp: Date.now() }
        options.onEvent({ ...event, sequence: 1, type: 'run.state', status: 'started' })
        const skill = { name: appDesign.APP_DESIGN_SKILL, trigger: 'model', skillDir: '', skillFile: '' } as const
        options.onEvent({ ...event, sequence: 2, type: 'context.skill_invoked', skill })
        const { currentDesignPath, catalogPath } = JSON.parse(readFileSync(contextPath, 'utf8'))
        if (run === 1) expect(readFileSync(catalogPath, 'utf8')).toBe(customCatalog)
        const baseline = JSON.parse(readFileSync(currentDesignPath, 'utf8'))
        const previousIndex = Math.min(run - 2, labels.length - 1)
        expect(baseline.revision).toBe(run === 1 ? null : String(previousIndex + 1))
        if (run > 1) expect(baseline.design.title).toBe(labels[previousIndex])
        const data = diagramMock.mockDrawingResult(baseline, false)
        data.design.title = labels[run - 1] ?? '取消的修改'
        const validate = (candidate: unknown, filesCount = 0) => options.validateSubmittedResult!({
          runId, data: candidate, filesCount, signal: new AbortController().signal,
        })
        expect(await validate(undefined, 1)).toMatchObject({ ok: false, error: expect.stringContaining('submit_result.data') })
        expect(await validate(data.design)).toMatchObject({ ok: false, error: expect.stringContaining('submit_result.data') })
        expect(await validate(data)).toEqual({ ok: true })
        if (run === 1) expect(existsSync(formalPath)).toBe(false)
        else expect(JSON.parse(readFileSync(formalPath, 'utf8')).title).toBe(labels[previousIndex])
        options.onEvent({ ...event, sequence: 3, type: 'run.completed',
          result: { runId, status: run <= labels.length ? 'completed' : 'cancelled', text: '', data, files: [],
            referenceFiles: [], invokedSkills: [skill] },
        })
        return { runId }
      },
      dispose: async () => {
        options.onEvent({ sessionId, sessionInstanceId: sessionId, sequence: 4, timestamp: Date.now(),
          type: 'session.state', state: 'closed' })
      },
    }
  })
  try {
    const userId = 'shared-account'
    const workspace = join(f.dir, 'general-workspace')
    mkdirSync(workspace)
    const custom = join(f.dir, 'custom-knowledge')
    mkdirSync(custom)
    customCatalog = '\n' + readFileSync(join(exampleDir, 'domainKnowledge', 'cethik_skills_cascade.json'), 'utf8')
    writeFileSync(join(custom, 'hardware_cascade.json'), customCatalog)
    writeFileSync(join(custom, 'README.md'), '# Custom knowledge\n')
    formalPath = join(projectDesign.projectDesignStorageRoot(f.dir, f.dir), 'accounts', accountDirectoryName(userId), 'app-design.json')
    f.listSkills.mockResolvedValue({
      status: 'loaded', directories: [], warnings: [], truncated: false, totalSkills: 1,
      skills: [{ name: appDesign.APP_DESIGN_SKILL, description: '', skillDir: '', skillFile: '',
        userInvocable: true, disableModelInvocation: false }],
    })
    const send = f.handlers.get('agent:send')!
    const read = f.handlers.get('agent:readAccountDesign')!
    for (const scene of ['assistant', 'drawing', 'assistant']) {
      const { sessionState } = await f.configure('fixture', {
        scene, workspaceRoot: workspace, userId, skillsDirs: [exampleDir], permissionMode: 'bypassPermissions',
        ...(run === 0 && { domainKnowledgeDir: custom }),
      })
      if (run) expect((await read(f.trustedEvent, { sessionId: sessionState.sessionId, userId })).data.title).toBe(labels[run - 1])
      await send(f.trustedEvent, '请改图')
      expect(JSON.parse(readFileSync(formalPath, 'utf8'))).toMatchObject({
        title: labels[run - 1], project: { revision: String(run), goals: [{ id: 'dispatch-complete' }] },
      })
      expect((await f.bootstrap()).history).toContainEqual(expect.objectContaining({
        id: 'design-workspace', diagram: expect.objectContaining({ data: expect.objectContaining({ title: labels[run - 1] }) }),
      }))
      await expect(Promise.resolve().then(() => read(f.trustedEvent, { sessionId: sessionState.sessionId, userId: 'other' })))
        .rejects.toThrow(/当前账户/)
    }
    const saved = readFileSync(formalPath, 'utf8')
    await send(f.trustedEvent, '请改图后取消')
    expect(readFileSync(formalPath, 'utf8')).toBe(saved)
    await expect(f.configure('fixture', {
      scene: 'assistant', userId, workspaceRoot: f.dir, skillsDirs: [exampleDir],
    })).rejects.toThrow(/重合/)
  } finally {
    f.cleanup()
  }
})

it('preserves allowed host actions when result validation is active in drawing mode', async () => {
  const action = { kind: 'host-action.import-module', schemaVersion: 1, payload: { hint: '巡检' } }
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    return {
      sessionId: options.sessionId,
      getState: () => ({ lifecycle: 'ready', sessionId: options.sessionId, sessionInstanceId: 'instance', persistence: { mode: 'disabled' } }),
      send: async () => {
        const runId = 'import-module'
        const event = { sessionId: options.sessionId!, sessionInstanceId: 'instance', runId, timestamp: Date.now() }
        options.onEvent({ ...event, sequence: 1, type: 'run.state', status: 'started' })
        const validate = (data: unknown, filesCount = 0) => options.validateSubmittedResult!({
          runId, data, filesCount, signal: new AbortController().signal,
        })
        expect(await validate({ kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '另一个项目' } }))
          .toMatchObject({ ok: false })
        expect(await validate(action, 1)).toMatchObject({ ok: false })
        expect(await validate(action)).toEqual({ ok: true })
        options.onEvent({ ...event, sequence: 2, type: 'run.completed', result: {
          runId, status: 'completed', text: '', data: action, files: [], referenceFiles: [], invokedSkills: [],
        } })
        return { runId }
      },
      dispose: async () => {},
    }
  })
  try {
    const workspace = join(f.dir, 'drawing-workspace')
    mkdirSync(workspace)
    await f.configure('fixture', { scene: 'drawing', workspaceRoot: workspace })
    await f.handlers.get('agent:send')!(f.trustedEvent, '导入模组')
    expect(f.sentEvents.map(item => item.event)).toContainEqual(expect.objectContaining({
      type: 'run.completed', hostActions: action, diagram: undefined, diagramError: undefined,
    }))
  } finally {
    f.cleanup()
  }
})

it('saves final project designs and binds changes to the proposal shown in the question', async () => {
  let requestCount = 0
  let contextPath: string
  const runPaths: string[] = []
  let answer: (apply: boolean) => Promise<void> = async () => {}
  const deniedApprovals: string[] = []
  const f = await fixture(async (input) => {
    const options = input as SessionOptions
    expect(options.permissionMode).toBe('default')
    const hostContext = /<host_drawing_context>\n(.+)\n<\/host_drawing_context>/.exec(options.instructions!)![1]
    contextPath = JSON.parse(hostContext).contextPath
    expect(options.workspaceRoot).toBe(dirname(contextPath))
    expect(basename(options.workspaceRoot)).toMatch(/^\.loom-drawing-session-/)
    expect(existsSync(contextPath)).toBe(false)
    return {
      sessionId: options.sessionId,
      getState: () => ({ lifecycle: 'ready', sessionId: options.sessionId, sessionInstanceId: 'instance', persistence: { mode: 'disabled' } }),
      send: async (request: RunInput) => {
        const runId = `design-${++requestCount}`
        expect(request.skill).toBeUndefined()
        const { currentDesignPath, proposalPath, baseRevision, catalogPath, previousSaveError } = JSON.parse(readFileSync(contextPath, 'utf8'))
        expect(dirname(catalogPath)).toBe(dirname(currentDesignPath))
        expect(readFileSync(catalogPath, 'utf8')).toBe(readFileSync(join(options.domainKnowledgeDir!, 'cethik_skills_cascade.json'), 'utf8'))
        expect(runPaths).not.toContain(currentDesignPath)
        runPaths.push(currentDesignPath)
        const current = JSON.parse(readFileSync(currentDesignPath, 'utf8'))
        expect(baseRevision).toBe(current.revision)
        expect(baseRevision).toBe([null, '1', '2', '2'][requestCount - 1])
        if (requestCount === 4) expect(previousSaveError).toContain('与本轮用户确认不一致')
        const data = diagramMock.mockDrawingResult(current, requestCount === 2)
        const eventBase = { sessionId: options.sessionId!, sessionInstanceId: 'instance', runId, timestamp: Date.now() }
        options.onEvent({ ...eventBase, sequence: 1, type: 'run.state', status: 'started' })
        const validate = (candidate: unknown) => options.validateSubmittedResult!({
          runId, data: candidate, filesCount: 0, signal: new AbortController().signal,
        })
        if (requestCount <= 2) expect(await validate(data)).toEqual({ ok: true })
        if (requestCount === 2) await expect(Promise.resolve(validate({ ...data, baseRevision: null })))
          .resolves.toMatchObject({ ok: false, error: expect.stringContaining('基线版本') })
        const complete = () => {
          options.onEvent({
            ...eventBase, sequence: 5, type: 'run.completed',
            result: { runId, status: 'completed', text: '', data, files: [], referenceFiles: [],
              invokedSkills: [] },
          })
        }
        if (requestCount === 1) {
          for (const toolName of ['Write', 'Edit', 'Bash']) {
            options.onEvent({ ...eventBase, sequence: 2, type: 'interaction.requested',
              interaction: { interactionId: toolName, runId, kind: 'approval', toolName, toolUseId: toolName, input: {} } })
          }
          complete()
        } else if (requestCount === 2) {
          complete()
        } else {
          const goal = { ...data.goals[0], acceptance: '人工确认后才派单' }
          data.goals = [goal]
          if (requestCount === 3) {
            // 模型提交了未取得用户确认的目标。
            complete()
          } else {
            const question = '是否将验收条件改为人工确认后才派单？'
            const proposal = { baseRevision: current.revision, question, options: [
              { label: '调整目标', changes: [{ goalId: goal.id, after: goal }] },
              { label: '保留目标', changes: [] },
            ] }
            writeFileSync(proposalPath, JSON.stringify(proposal))
            options.onEvent({ ...eventBase, sequence: 2, type: 'interaction.requested',
              interaction: { interactionId: 'goal-change', runId, kind: 'question', questions: [
                { id: 'goal', question, options: proposal.options.map(({ label }) => ({ label })) },
              ] } })
            writeFileSync(proposalPath, JSON.stringify({ ...proposal, options: [
              { label: '调整目标', changes: [{ goalId: goal.id, after: null }] },
              proposal.options[1],
            ] }))
            answer = async (apply) => {
              options.onEvent({ ...eventBase, sequence: 3, type: 'interaction.resolved',
                interactionId: 'goal-change', resolution: apply ? 'responded' : 'cancelled' })
              complete()
            }
          }
        }
        return { runId }
      },
      respond: async (response: { interactionId: string; decision?: string; answers?: Record<string, string> }) => {
        if (response.decision === 'deny') deniedApprovals.push(response.interactionId)
        else await answer(response.answers?.goal === '调整目标')
        return { status: 'applied', interactionId: response.interactionId }
      },
      dispose: async () => {},
    }
  })
  try {
    const workspace = join(f.dir, 'drawing-workspace')
    mkdirSync(workspace)
    await f.configure('fixture', { scene: 'drawing', workspaceRoot: workspace, permissionMode: 'bypassPermissions' })
    const send = f.handlers.get('agent:send')!
    const respond = f.handlers.get('agent:respond')!
    await send(f.trustedEvent, '生成报修设计')
    expect(existsSync(contextPath!)).toBe(false)
    expect(deniedApprovals).toEqual(['Write', 'Edit', 'Bash'])
    await expect(respond(f.trustedEvent, { interactionId: 'Write', kind: 'approval', decision: 'allow' }))
      .rejects.toThrow('项目绘图不允许开启额外工具权限')
    await send(f.trustedEvent, '改派单步骤的说明')
    await send(f.trustedEvent, '改验收要求')
    await send(f.trustedEvent, '改验收要求，先确认')
    expect(f.sentEvents.map(item => item.event)).toContainEqual(expect.objectContaining({
      type: 'interaction.requested',
      interaction: expect.objectContaining({
        questions: [expect.objectContaining({ question: '是否将验收条件改为人工确认后才派单？' })],
        goalChangeDetails: [{ label: '调整目标', changes: [{
          before: { id: 'dispatch-complete', condition: '报修信息完整', source: '报修信息完整后自动派单', acceptance: '结束前经过派单任务' },
          after: { id: 'dispatch-complete', condition: '报修信息完整', source: '报修信息完整后自动派单', acceptance: '人工确认后才派单' },
        }] }],
      }),
    }))
    await respond(f.trustedEvent, { interactionId: 'goal-change', kind: 'question', answers: { goal: '调整目标' } })
    const completed = f.sentEvents.map(item => item.event).filter(event => (event as { type: string }).type === 'run.completed')
    expect(completed).toEqual([
      expect.objectContaining({ diagram: expect.any(Object) }),
      expect.objectContaining({ diagram: expect.any(Object) }),
      expect.objectContaining({
        diagram: undefined,
        diagramError: expect.stringContaining('与本轮用户确认不一致'),
        result: expect.objectContaining({ status: 'completed' }),
      }),
      expect.objectContaining({ diagram: expect.any(Object) }),
    ])
    const store = new projectDesign.ProjectDesignStore(join(projectDesign.projectDesignStorageRoot(f.dir, f.dir), 'accounts', accountDirectoryName()))
    expect(store.read()).toMatchObject({ revision: '3', goals: [{ acceptance: '人工确认后才派单' }] })
    expect(existsSync(contextPath!)).toBe(false)
    expect(runPaths.every(path => !existsSync(path))).toBe(true)
  } finally {
    f.cleanup()
  }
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

it('keeps the latest Bash output and final state in the same card across renderer bootstrap', async () => {
  const base = { sessionId: 'test', sessionInstanceId: 'instance', runId: 'fixture-run', toolUseId: 'fixture-bash', toolName: 'Bash' }
  let onEvent!: SessionOptions['onEvent']
  const f = await fixture(async (input) => {
    onEvent = (input as SessionOptions).onEvent
    return {
      getState: () => ({ lifecycle: 'ready', sessionId: base.sessionId, sessionInstanceId: base.sessionInstanceId }),
      dispose: async () => {},
    }
  })
  try {
    await f.configure('fixture')
    onEvent({ ...base, sequence: 1, timestamp: 10, type: 'tool.started', input: { command: 'colcon build' } })
    onEvent({ ...base, sequence: 2, timestamp: 20, type: 'tool.progress', outputDelta: 'first\n' })
    expect((await f.bootstrap()).history).toEqual([expect.objectContaining({
      toolActivity: expect.objectContaining({ status: 'running', outputPreview: 'first\n', lastOutputAt: 20 }),
    })])
    onEvent({ ...base, sequence: 3, timestamp: 50, type: 'tool.completed', isError: true, execution: { exitCode: null, timedOut: true }, outputPreview: 'first\n' })
    expect((await f.bootstrap()).history).toEqual([expect.objectContaining({
      toolActivity: expect.objectContaining({ status: 'timed_out', outputPreview: 'first\n', durationMs: 40 }),
    })])
  } finally {
    f.cleanup()
  }
})

it('uses the Docker profile budget and pauses it while waiting for interaction', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const runId = 'fixture-run'
  const eventBase = { sessionId: 'docker-test', sessionInstanceId: 'docker-instance', runId, timestamp: 0 }
  let onEvent: SessionOptions['onEvent']
  const send = vi.fn(async () => ({ runId }))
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
      send,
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
    expect((await f.bootstrap()).defaults).toMatchObject({
      scene: 'hardware-skill-development', workspaceRoot: '/ros2_ws', dockerContainer: 'tb3-demo',
    })
    await expect(f.configure('fixture', { scene: 'drawing' })).rejects.toThrow('应用绘图仅支持本机工作区')
    await expect(f.configure('fixture', { scene: 'assistant' })).rejects.toThrow('Docker 工作区用于开发模组技能')
    await expect(f.configure('fixture', {
      sessionId: 'drawing-00000000-0000-4000-8000-000000000000', persistence: 'resume_only',
    })).rejects.toThrow('应用绘图仅支持本机工作区')
    expect(create).not.toHaveBeenCalled()
    await expect(f.configure('fixture')).resolves.toMatchObject({
      scene: 'hardware-skill-development', workspaceRoot: '/ros2_ws', history: [],
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: '/ros2_ws',
      outputDir: '/ros2_ws/delivery',
      executionTarget: expect.objectContaining({ kind: 'docker', containerId: 'b'.repeat(64) }),
      instructions: expect.stringContaining('当前场景为开发模组技能'),
      model: expect.objectContaining({ requestTimeoutMs: 120_000 }),
    }))
    expect(create.mock.calls[0][0].instructions).not.toContain('host-action.delete-project')
    expect(() => f.handlers.get('demo:resolveProject')!(f.trustedEvent, { projectName: '示例' }))
      .toThrow('当前场景不允许进入项目')
    await expect(f.handlers.get('agent:send')!(f.trustedEvent, { text: '画图', skill: appDesign.APP_DESIGN_SKILL }))
      .rejects.toThrow('应用绘图仅支持本机工作区')
    expect(send).not.toHaveBeenCalled()
    await f.handlers.get('agent:send')!(f.trustedEvent, 'fixture run')
    expect(send).toHaveBeenCalledWith({ text: 'fixture run' })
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
