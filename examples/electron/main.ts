import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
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
  type AttachmentDescriptor,
  type DockerExecutionTarget,
  type InteractionResponse,
  type PendingInteraction,
  type RunInput,
  type SessionOptions,
  type SessionPermissionMode,
  type SessionPersistenceMode,
  type SessionStartupProgress,
  type SessionState,
  type SkillsStatus,
} from '@loom/agent-sdk'
import { isContextTokenLimit, isSkillDirectoryList, loadSettings, saveSettingsFile, writePrivateJsonFile, type SavedSettings } from './settings'
import { checkDocumentUpload, documentSmokeReply } from './document-smoke'
import { checkSkillsDemo } from './skills-smoke'
import { APP_DESIGN_SKILL } from './app-design'
import { readDiagramCatalog } from './diagram-availability'
import { assertProjectDesignIsolation, legacyProjectDesignDirectory, ProjectDesignStore, projectDesignStorageRoot, readLegacyDesignDraft } from './project-design'
import { DrawingSessionWorkspace, type DrawingRun } from './drawing-run'
import { activatesDrawingRequest, completeDrawingResult, storedDiagramFromDesign, validateDrawingSubmission } from './drawing-result'
import { accountDirectoryName, ResultHistory, type DemoTurn, type ResolvedQuestionRecord, type StoredDiagram } from './result-history'
import { dialogActionSchema, projectLocatorSchema, type HostActionResult } from './host-actions'
import { previewDemoAction, resolveDemoProject } from './host-catalog'
import { exampleKnowledgeOptions, loadHostActionGuide, loadSceneInstructions, type ExampleScene } from './platform-knowledge'
import { mockDesignToolIdPrefix, mockDrawingTurn, mockMessageText } from './diagram-mock'
import { checkDiagramDemo } from './diagram-smoke'
import { mockProjectNavigation, mockProjectToolIdPrefix } from './project-navigation-mock'
import { checkProjectNavigation } from './project-navigation-smoke'
import { createTimingLog, ToolActivityTracker, type ToolActivity } from './tool-activity'
import { RunBudget } from './run-budget'
import { hardwareWorkspaceBinding, pinDockerTarget, readDockerProfile, type DockerProfile } from './docker-profile'
import { importHardwareProject, restoreHardwareProject, type HardwareProject, type HardwareProjectSource } from './hardware-project'
import { listHardwareDockerContexts, prepareHardwareDocker } from './hardware-docker'

export type DemoAgentEvent = AgentEvent & {
  toolActivities?: ToolActivity[]
  diagram?: StoredDiagram
  savedProject?: boolean
  diagramError?: string
  hostActions?: HostActionResult
  executionBudgetMessage?: string
}

export type DemoStartupProgress = SessionStartupProgress & { requestId: string }

interface ChatRecord {
  id: string
  role: 'user' | 'assistant' | 'system' | 'thinking'
  text: string
  timestamp?: number
  thinkingFinishedAt?: number
  runId?: string
  status?: string
  toolActivity?: ToolActivity
  diagram?: StoredDiagram
  hostActions?: HostActionResult
  resolvedQuestion?: ResolvedQuestionRecord
  attachments?: AttachmentDescriptor[]
}

export type AttachmentSelection = { id: string; name: string }

export interface SessionStartInput {
  baseUrl: string
  model: string
  apiKey: string
  workspaceRoot: string
  scene?: ExampleScene
  domainKnowledgeDir?: string
  skillsDirs?: string[]
  instructions?: string
  sessionId?: string
  userId?: string
  permissionMode?: SessionPermissionMode
  thinking?: boolean
  inputCapabilities?: { images?: boolean; nativePdf?: boolean }
  persistence?: SessionPersistenceMode
  maxContextTokens?: number | null
  maxOutputTokens?: number
  startupRequestId?: string
}

export type SettingsUpdate = Partial<Pick<SessionStartInput,
  'baseUrl' | 'model' | 'apiKey' | 'workspaceRoot' | 'domainKnowledgeDir' | 'skillsDirs' | 'maxContextTokens'
>>

interface SessionView {
  sessionState: SessionState | null
  history: ChatRecord[]
  streamingTimestamps?: Record<string, number>
  thinkingEnabled?: boolean
  inputCapabilities?: SessionStartInput['inputCapabilities']
  attachmentDrafts?: AttachmentSelection[]
  nextCursor: string | null
  userId?: string
  initialSkills?: SkillsStatus
  scene?: ExampleScene
}

export type ConfiguredSessionState = SessionView & { sessionState: SessionState; workspaceRoot: string; savedApiKeyMask?: string }

let mainWindow: BrowserWindow | null = null
const manager = createSessionManager()
const startupShutdown = new AbortController()
let liveChat: Omit<SessionView, 'sessionState' | 'history' | 'streamingTimestamps'> & {
  session: AgentSession
  sessionInstanceId: string
  workspaceRoot: string
  attachmentSelections: Map<string, string>
  history: Map<string, ChatRecord>
  streamingTimestamps: Map<string, number>
  allowedHostActions: ReadonlySet<string>
  knowledgeDir?: string
  projectDesign?: ProjectDesignStore
  drawingWorkspace?: DrawingSessionWorkspace
  drawingRun?: DrawingRun
  drawingRequested?: boolean
  drawingError?: string
  toolActivity: ToolActivityTracker
  pendingQuestions: Map<string, {
    runId: string
    interaction: Extract<PendingInteraction, { kind: 'question' }> & {
      goalChangeDetails?: ResolvedQuestionRecord['goalChangeDetails']
    }
    submittedAnswers?: Record<string, string>
  }>
  runBudget?: RunBudget
} | undefined
let mockServer: Server | null = null
let mockServerUrl: string | null = null
let releaseSmokeStream: (() => void) | undefined
let beforeSmokeBootstrapReply: ((view: SessionView) => Promise<void>) | undefined
let smokeHistoryPageReads = 0
let quitting = false
let quitCode = 0
const diagramSmokeMode = process.argv.includes('--smoke-diagram')
const smokeMode = diagramSmokeMode || process.argv.includes('--smoke') || process.env.LOOM_ELECTRON_SMOKE === '1'
const smokeReloadPrompt = 'Reload an active Electron turn'
const smokePartialText = '## Reload check\n\nThe assistant is **stream'
const smokeFullText = smokePartialText + 'ing before reload.**\n\n| Status |\n| --- |\n| Ready |\n\nSee the note.[^reply]\n\n[^reply]: The original text is copyable.'
const smokeThinkingPrompt = '读取工作区文件并验证模型思考。'
const smokeThinkingPartial = '我先读取工作区文件。'
const smokeThinkingFull = smokeThinkingPartial + '然后核对返回内容。'
const smokeThinkingAfterRead = ['文件内容已核对。', '现在可以回答。'] as const
const smokeThinkingSignature = 'smoke-thinking-signature'
const smokeThinkingTool = 'smoke_read_for_thinking'
const smokeThinkingFile = 'thinking-smoke.txt'
const smokeThinkingFileData = 'read-verified-by-electron'
const smokeThinkingAnswer = '已读到文件内容。'
const useMock = smokeMode || process.argv.includes('--mock') || process.env.LOOM_DEMO_MOCK_SSE === '1'
const hardwareImportMode = process.argv.at(-1) === '--docker' && process.argv.indexOf('--docker') === process.argv.length - 1
let dockerProfile = (() => {
  try {
    const profile = hardwareImportMode ? undefined : readDockerProfile(process.argv)
    if ((profile || hardwareImportMode) && useMock) throw new Error('Docker mode cannot be combined with mock or smoke mode')
    return profile
  } catch (err) {
    console.error('ELECTRON_START_FAILED:', err instanceof Error ? err.message : 'Invalid Docker profile')
    // Exit before Electron can turn a module load error into a blocking dialog.
    process.exit(1)
  }
})()
const dockerMode = hardwareImportMode || Boolean(dockerProfile)
let hardwareProject: HardwareProject | undefined
let hardwareDockerContext: string | undefined
let hardwareRestoreError: string | undefined
let hardwareOperation: Promise<unknown> | undefined

function hardwareProjectsHome() {
  return join(app.getPath('userData'), 'hardware-projects')
}

function hardwareSelectionPath() {
  return join(app.getPath('userData'), 'hardware-selection.json')
}

function saveHardwareSelection(project: HardwareProject, context?: string) {
  writePrivateJsonFile(hardwareSelectionPath(), { id: project.id, profile: project.info.profile, profileNaming: 'product-id', context })
}

async function restoreHardwareSelection() {
  try {
    let selection: string
    try {
      selection = readFileSync(hardwareSelectionPath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const saved = assertPlainRecord(JSON.parse(selection), 'hardware selection')
    if (typeof saved.id !== 'string' || typeof saved.profile !== 'string') throw new Error('无效的硬件项目选择')
    const home = hardwareProjectsHome()
    selectHardwareProject(await (saved.profileNaming === 'product-id'
      ? restoreHardwareProject(home, saved.id, saved.profile)
      : restoreHardwareProject(home, saved.id, saved.profile, { preferLegacyName: true })))
    if (typeof saved.context === 'string') hardwareDockerContext = saved.context
  } catch (error) {
    hardwareRestoreError = '无法恢复上次选择的项目，请重新导入原项目并选择相同的 Profile。'
    console.error('HARDWARE_SELECTION_RESTORE_FAILED:', error)
  }
}

function offlineHardwareHistory(project: HardwareProject) {
  const { workspaceRoot } = project.info
  // Read-only history uses the host state directory and workspace binding without contacting Docker.
  const executionTarget: DockerExecutionTarget = {
    kind: 'docker', containerId: project.id,
    ...hardwareWorkspaceBinding(realpathSync(project.root), project.id, workspaceRoot),
  }
  return { executionTarget, workspaceRoot }
}

function selectHardwareProject(project: HardwareProject) {
  resultHistory = createResultHistory(offlineHardwareHistory(project))
  hardwareProject = project
  hardwareRestoreError = undefined
}

function targetOptions() {
  const executionTarget = dockerProfile?.executionTarget
  if (dockerMode && !executionTarget) throw new Error('请先导入项目并准备 Docker 环境')
  return executionTarget ? { executionTarget } : {}
}

function historyOptions() {
  if (dockerProfile) return { executionTarget: dockerProfile.executionTarget, workspaceRoot: dockerProfile.workspaceRoot }
  return hardwareProject ? offlineHardwareHistory(hardwareProject) : targetOptions()
}

function requestHardwareSetup<T>(operation: () => Promise<T>): Promise<T> {
  if (!hardwareImportMode || dockerProfile || quitting) throw new Error('当前窗口无法导入或准备新的容器项目')
  if (hardwareOperation) throw new Error('正在处理硬件项目，请稍后再试')
  const pending = operation().finally(() => { hardwareOperation = undefined })
  hardwareOperation = pending
  return pending
}

async function requestHardwareImport(evt: IpcMainInvokeEvent, kind: HardwareProjectSource) {
  assertTrustedIpcSender(evt)
  return requestHardwareSetup(async () => {
    const { canceled, filePaths: [path] } = await dialog.showOpenDialog(mainWindow!, kind === 'zip' ? {
      title: '导入硬件项目 ZIP',
      properties: ['openFile'],
      filters: [{ name: '硬件项目 ZIP', extensions: ['zip'] }],
    } : {
      title: '导入硬件项目目录',
      properties: ['openDirectory'],
    })
    if (canceled || !path || quitting) return undefined
    const project = await importHardwareProject(path, hardwareProjectsHome(), kind, async profiles => {
      if (quitting) return undefined
      const { response } = await dialog.showMessageBox(mainWindow!, {
        type: 'question',
        message: '选择开发用的 QYWX Profile',
        buttons: [...profiles, '取消'],
        cancelId: profiles.length,
        noLink: true,
      })
      return quitting ? undefined : profiles[response]
    })
    if (quitting || !project) return undefined
    saveHardwareSelection(project, hardwareDockerContext)
    selectHardwareProject(project)
    return project.info
  })
}
const DEFAULT_MODEL = 'deepseek-flash'
const DEFAULT_MAX_CONTEXT_TOKENS = 1024_000
const DEFAULT_MAX_OUTPUT_TOKENS = 384_000
const executionBudgetMs = () => dockerProfile?.runTimeoutMs ?? 5 * 60_000
const defaultMaxContextTokens = readDefaultMaxContextTokens()
const demoSkillsDir = join(__dirname, '..', 'skills')
const bundledDomainKnowledgeDir = join(__dirname, '..', 'domainKnowledge')
const hostActionGuide = loadHostActionGuide(join(__dirname, '..', 'host-actions.md'))
const sceneInstructions = loadSceneInstructions(join(__dirname, '..', 'scene-instructions.md'))
const defaultScene = dockerMode ? 'hardware-skill-development' : 'assistant'
const defaultAllowedHostActions = exampleKnowledgeOptions(hostActionGuide, defaultScene, sceneInstructions).allowedHostActions

function assistantDomainKnowledgeDir(configured?: string): string {
  const directory = configured?.trim() || process.env.LOOM_DOMAIN_KNOWLEDGE_DIR?.trim()
  // Saved settings may still point at the former built-in knowledge directory.
  return directory && resolve(directory) !== join(__dirname, 'knowledge-views', 'assistant')
    ? directory : bundledDomainKnowledgeDir
}
const mockOutlineToolIdPrefix = 'mock_demo_outline_'
const drawingSessionIdPattern = /^drawing-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const smokeDirectory = smokeMode ? process.env.LOOM_ELECTRON_SMOKE_DIR : undefined
if (smokeMode && !smokeDirectory) {
  throw new Error('Launch the isolated smoke profile with npm run start:smoke or npm run start:smoke:diagram')
}
if (smokeDirectory) {
  app.setPath('userData', smokeDirectory)
  const smokeHomeDir = join(smokeDirectory, 'home')
  mkdirSync(smokeHomeDir, { recursive: true })
  process.env.HOME = smokeHomeDir
  if (process.platform === 'win32') process.env.USERPROFILE = smokeHomeDir
}
const timingLog = createTimingLog(join(app.getPath('userData'), 'agent-timing.jsonl'))
// Keep the existing storage directory and diagram format so older diagrams can still be restored.
const resultDirectory = join(app.getPath('userData'), 'diagram-results')
function createResultHistory(profile?: Pick<DockerProfile, 'executionTarget' | 'workspaceRoot'>) {
  if (!profile) return new ResultHistory(resultDirectory)
  const { hostStateDir, workspaceId } = profile.executionTarget
  const id = createHash('sha256').update(JSON.stringify([hostStateDir, workspaceId, profile.workspaceRoot])).digest('hex')
  return new ResultHistory(join(resultDirectory, 'docker', id))
}
let resultHistory = createResultHistory(dockerProfile)

const mockDomainPrefix = /^<domain_knowledge_reference>\n[\s\S]*?<\/domain_knowledge_reference>\n\n/

function mockSystemText(system: unknown): string {
  if (typeof system === 'string') return system
  if (!Array.isArray(system)) return ''
  return system
    .filter((block): block is { type?: string; text?: string } => typeof block === 'object' && block !== null)
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text!)
    .join('\n\n')
}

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
          system?: unknown
          thinking?: { type?: string }
          messages?: Array<{ role: string; content: unknown }>
          tools?: Array<{ name: string }>
        }
        const messages = body.messages ?? []
        const lastMsg = messages.at(-1)
        const blocks = Array.isArray(lastMsg?.content)
          ? lastMsg.content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>
          : undefined
        const modelInput = mockMessageText(lastMsg?.content)
        const legacyPrefix = mockDomainPrefix.exec(modelInput)?.[0] ?? ''
        const systemText = mockSystemText(body.system)
        const textPreview = modelInput.slice(legacyPrefix.length)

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
        const sendTextDelta = (text: string, index = 0) => sendEvt('content_block_delta', {
          index, delta: { type: 'text_delta', text },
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
            id: `msg_${randomUUID()}`,
            type: 'message',
            role: 'assistant',
            content: [],
            model: DEFAULT_MODEL,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 42, output_tokens: 1 },
          },
        })
        const attachmentReply = smokeDirectory && documentSmokeReply(messages)
        if (attachmentReply) {
          if (attachmentReply.input) {
            sendToolUse(0, attachmentReply.id, 'Read', attachmentReply.input)
            finish('tool_use')
          } else {
            sendEvt('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
            sendTextDelta(attachmentReply.text)
            sendEvt('content_block_stop', { index: 0 })
            finish('end_turn')
          }
          return
        }
        const thinkingReadResult = blocks?.find(block => block.type === 'tool_result' && block.tool_use_id === smokeThinkingTool)
        if (smokeDirectory && (textPreview === smokeThinkingPrompt || thinkingReadResult)) {
          const sendThinkingDelta = (text: string, index = 0) => sendEvt('content_block_delta', {
            index, delta: { type: 'thinking_delta', thinking: text },
          })
          const finishThinking = (index = 0) => {
            sendEvt('content_block_delta', { index, delta: { type: 'signature_delta', signature: smokeThinkingSignature } })
            sendEvt('content_block_stop', { index })
          }
          const priorAssistant = messages.at(-2)?.content as Array<{ type?: string; thinking?: string; signature?: string; id?: string }> | undefined
          const valid = body.thinking?.type === 'enabled' && (!thinkingReadResult || (
            !thinkingReadResult.is_error && JSON.stringify(thinkingReadResult.content ?? '').includes(smokeThinkingFileData)
            && priorAssistant?.[0]?.type === 'thinking' && priorAssistant[0].thinking === smokeThinkingFull
            && priorAssistant[0].signature === smokeThinkingSignature && priorAssistant[1]?.id === smokeThinkingTool
          ))
          if (!valid || thinkingReadResult) {
            if (valid) {
              for (const [index, text] of smokeThinkingAfterRead.entries()) {
                sendEvt('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
                sendThinkingDelta(text, index)
                finishThinking(index)
              }
            }
            const textIndex = valid ? 2 : 0
            sendEvt('content_block_start', { index: textIndex, content_block: { type: 'text', text: '' } })
            sendTextDelta(valid ? smokeThinkingAnswer : '思考配置或工具回填校验失败。', textIndex)
            sendEvt('content_block_stop', { index: textIndex })
            finish('end_turn')
            return
          }
          sendEvt('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
          sendThinkingDelta(smokeThinkingPartial)
          // 保持 SSE 未完成，等待渲染进程重载并恢复在途思考。
          const release = () => {
            releaseSmokeStream = undefined
            if (res.destroyed) return
            sendThinkingDelta(smokeThinkingFull.slice(smokeThinkingPartial.length))
            finishThinking()
            sendToolUse(1, smokeThinkingTool, 'Read', { file_path: join(smokeDirectory, 'workspace', smokeThinkingFile) })
            finish('tool_use')
          }
          releaseSmokeStream = release
          res.once('close', () => {
            if (releaseSmokeStream === release) releaseSmokeStream = undefined
          })
          return
        }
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
        const diagramResult = blocks?.find(
          block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockDesignToolIdPrefix),
        )
        const projectActionResult = blocks?.find(
          block => block.type === 'tool_result' && block.tool_use_id?.startsWith(mockProjectToolIdPrefix),
        )
        const actionPrompt = textPreview.replace(/^<invoked_skill [\s\S]*?<\/invoked_skill>\s*/, '').trim()
        const guide = /<host_action_guide>\n([\s\S]*?)\n<\/host_action_guide>/.exec(systemText)?.[1] ?? ''
        const drawingProjectManagement = systemText.includes(sceneInstructions.drawing)
          && ['列出项目', '删除项目', '删除这个项目'].includes(actionPrompt)
        const platformProjectManagement = systemText.includes(sceneInstructions.project)
          && ['列出项目', '删除项目', '删除群衍万象里的湖区巡检项目。'].includes(actionPrompt)
        if (drawingProjectManagement || platformProjectManagement) {
          sendTextDelta(drawingProjectManagement ? '绘图场景无法管理业务项目。' : '当前场景不支持平台项目管理，请回到常驻助手。')
          sendEvt('content_block_stop', { index: 0 })
          finish('end_turn')
          return
        }
        const navigation = !projectActionResult && mockProjectNavigation(actionPrompt, messages, smokeMode)
        if (navigation) {
          const { data } = navigation
          const actions = 'actions' in data && data.actions ? data.actions : [data]
          if (!('invalidFixture' in navigation) && !actions.every(action => guide.includes(action.kind))) {
            sendTextDelta('当前场景没有可用的对应宿主入口。')
            sendEvt('content_block_stop', { index: 0 })
            finish('end_turn')
            return
          }
          if (body.tools?.some(tool => tool.name === 'submit_result')) {
            sendTextDelta(navigation.text)
            sendEvt('content_block_stop', { index: 0 })
            sendToolUse(1, mockProjectToolIdPrefix + randomUUID(), 'submit_result', { data })
            finish('tool_use')
            return
          }
        }
        const drawing = mockDrawingTurn({
          text: textPreview, systemText, messages, blocks, tools: body.tools, submitted: Boolean(diagramResult),
          dedicated: systemText.includes(sceneInstructions.drawing), allowModelDrawing: smokeMode,
          probeProjectRoot: smokeMode ? projectDesignRoot : undefined,
        })
        if (drawing) {
          if (drawing.text) sendTextDelta(drawing.text)
          sendEvt('content_block_stop', { index: 0 })
          if (drawing.tool) sendToolUse(1, drawing.tool.id, drawing.tool.name, drawing.tool.input)
          finish(drawing.tool ? 'tool_use' : 'end_turn')
          return
        }
        if (!outlineResult && textPreview.trim() === '用 demo-outline 技能生成交付检查提纲'
          && body.tools?.some(tool => tool.name === 'Skill')) {
          sendTextDelta('正在读取提纲技能。')
          sendEvt('content_block_stop', { index: 0 })
          sendToolUse(1, mockOutlineToolIdPrefix + randomUUID(), 'Skill', { skill: 'demo-outline' })
          finish('tool_use')
          return
        }
        let reply = `[Mock DeepSeek via @loom/agent-sdk] 已收到消息：${textPreview}`
        if (diagramResult) {
          reply = diagramResult.is_error ? '应用设计提交失败。' : '已提交流程图和系统概要设计。'
        } else if (outlineResult) {
          reply = outlineResult.is_error ? 'Mock 模型未能读取 demo-outline。' : '交付检查提纲：构建产物、校验完整性、验证运行。'
        } else if (projectActionResult) {
          reply = projectActionResult.is_error ? '此次未能提供页面入口。' : '还可以继续向我了解项目准备工作。'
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

function stopRunBudget(chat: NonNullable<typeof liveChat>): void {
  chat.runBudget?.finish()
  chat.runBudget = undefined
}

function drawingCatalogDirectory(scene?: ExampleScene, knowledgeDir?: string): string {
  if (scene === 'assistant' && knowledgeDir && knowledgeDir !== bundledDomainKnowledgeDir) return knowledgeDir
  const fixture = smokeDirectory && join(smokeDirectory, 'diagram-smoke-catalog')
  return fixture && existsSync(fixture) ? fixture : bundledDomainKnowledgeDir
}

function projectDesignRoot(): string {
  return projectDesignStorageRoot(homedir(), app.getPath('userData'))
}

async function openProjectDesignStore(
  root: string, userId: string | undefined, allowDraftImport: boolean,
): Promise<{ store: ProjectDesignStore; warning?: string }> {
  const accountKey = accountDirectoryName(userId)
  const directory = join(root, 'accounts', accountKey)
  const userData = realpathSync(app.getPath('userData'))
  const oldWorkspace = join(userData, 'drawing-workspaces', accountKey)
  const oldStore = join(userData, 'project-designs')
  const legacyDirectories = [root, oldStore]
    .map(base => legacyProjectDesignDirectory(base, oldWorkspace, userId))
  const store = new ProjectDesignStore(directory)
  try {
    store.migrate(legacyDirectories, join(oldStore, accountKey, 'app-design.json'))
  } catch (error) {
    return { store, warning: error instanceof Error ? error.message : String(error) }
  }
  if (existsSync(store.path) || !allowDraftImport || !mainWindow) return { store }

  let draft
  let warning: string | undefined
  // 旧版助手在哈希目录保存图稿，工作区中的迁移来源仍保留。
  for (const source of [...legacyDirectories, oldWorkspace]) {
    try {
      draft = readLegacyDesignDraft(join(source, 'app-design.json'))
      if (draft) break
    } catch (error) {
      warning ??= `旧账户图稿无法读取，原文件已保留。${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (!draft?.design) return { store, warning }
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    message: '是否从此账户的旧图稿开始？',
    detail: draft.design.title,
    buttons: ['使用旧图稿', '暂不导入'],
    defaultId: 1,
    cancelId: 1,
  })
  return { store: response === 0 ? new ProjectDesignStore(directory, draft) : store, warning }
}

function targetsProjectDesign(workspace: string, file: string): boolean {
  const root = projectDesignRoot()
  const path = resolve(workspace, file)
  const candidates = [path]
  try {
    candidates.push(realpathSync(path))
  } catch {
    try {
      candidates.push(join(realpathSync(dirname(path)), basename(path)))
    } catch {
      // Runtime validates missing parents before handling an approved write.
    }
  }
  const normalize = (value: string) => process.platform === 'linux' ? value : value.toLowerCase()
  return candidates.some(candidate => normalize(candidate) === normalize(root) || normalize(candidate).startsWith(normalize(root) + sep))
}

function blocksDrawingApproval(chat: NonNullable<typeof liveChat>, interaction?: PendingInteraction): boolean {
  return chat.scene === 'drawing' || chat.drawingRequested === true || Boolean(chat.projectDesign
    && interaction?.kind === 'approval' && (interaction.toolName === 'Write' || interaction.toolName === 'Edit')
    && typeof interaction.input.file_path === 'string' && targetsProjectDesign(chat.workspaceRoot, interaction.input.file_path))
}

function setAccountDesignCard(history: Map<string, ChatRecord>, diagram: StoredDiagram): void {
  history.set('design-workspace', { id: 'design-workspace', role: 'system', text: '', runId: 'workspace', diagram })
}

function prepareDrawingInput(input: RunInput, chat: NonNullable<typeof liveChat>): RunInput {
  const skillName = typeof input.skill === 'string' ? input.skill : input.skill?.name
  const explicit = skillName?.trim() === APP_DESIGN_SKILL
  if (explicit && dockerMode) throw new Error('应用绘图仅支持本机工作区')
  if (!chat.projectDesign || !chat.drawingWorkspace) {
    if (explicit) throw new Error('当前会话没有可用的绘图工作区')
    return input
  }
  try {
    const catalog = readDiagramCatalog(drawingCatalogDirectory(chat.scene, chat.knowledgeDir))
    chat.drawingRun = chat.drawingWorkspace.start(chat.projectDesign, catalog ?? null, chat.drawingError)
  } catch (error) {
    if (explicit || chat.scene === 'drawing') throw error
    chat.drawingError = error instanceof Error ? error.message : String(error)
  }
  chat.drawingRequested = explicit
  return explicit ? { ...input, skill: APP_DESIGN_SKILL } : input
}

function finishDrawingRun(chat: NonNullable<typeof liveChat>): void {
  const drawing = chat.drawingRun
  chat.drawingRun = undefined
  chat.drawingRequested = undefined
  try {
    drawing?.dispose()
  } catch (error) {
    console.warn('ELECTRON_DRAWING_CLEANUP_FAILED:', (error as NodeJS.ErrnoException).code ?? 'cleanup failed')
  }
}

function disposeDrawingWorkspace(workspace: DrawingSessionWorkspace | undefined): void {
  try {
    workspace?.dispose()
  } catch (error) {
    console.warn('ELECTRON_DRAWING_WORKSPACE_CLEANUP_FAILED:', (error as NodeJS.ErrnoException).code ?? 'cleanup failed')
  }
}

async function runWithBudget<Result>(input: RunInput, submit: (session: AgentSession, input: RunInput) => Promise<Result>): Promise<Result> {
  const session = requireSession()
  const chat = liveChat
  if (!chat || chat.session !== session) throw new Error('当前会话尚未就绪')
  if (chat.runBudget || session.getState().activeRun) {
    if (chat.drawingWorkspace) throw new Error('当前绘图仍在进行，请等待本轮结束')
    return submit(session, input)
  }
  const prepared = prepareDrawingInput(input, chat)
  const budget = new RunBudget(executionBudgetMs(), () => {
    if (liveChat !== chat || chat.runBudget !== budget) return
    void session.cancel().then(async ({ confirmed }) => {
      if (!confirmed && liveChat === chat && chat.runBudget === budget) await session.dispose()
    }).catch(() => console.warn('ELECTRON_RUN_BUDGET_CLEANUP_FAILED'))
  })
  chat.runBudget = budget
  try {
    return await submit(session, prepared)
  } catch (error) {
    if (chat.runBudget === budget) {
      stopRunBudget(chat)
      finishDrawingRun(chat)
    }
    throw error
  }
}

function forwardEventToRenderer(event: AgentEvent): void {
  if (!liveChat || event.sessionInstanceId !== liveChat.sessionInstanceId) return
  let uiSource: AgentEvent = event
  const { projectDesign, drawingRun } = liveChat
  if (drawingRun && event.type === 'run.state' && event.status === 'started') drawingRun.runId ??= event.runId
  if (liveChat.drawingWorkspace && liveChat.runBudget
    && activatesDrawingRequest(event, liveChat.workspaceRoot, liveChat.drawingWorkspace)) {
    liveChat.drawingRequested = true
  }
  if (event.type === 'interaction.requested') {
    const { interaction } = event
    if (interaction.kind === 'approval' && blocksDrawingApproval(liveChat, interaction)) {
      // 绘图工具可以读取当前设计。拒绝额外的 Bash 和正式目录写入审批。
      const chat = liveChat
      const { session } = chat
      void session.respond({
        kind: 'approval', interactionId: event.interaction.interactionId, decision: 'deny',
        reason: '项目绘图通过 submit_result 交付，正式版本由宿主保存',
      }).catch(async () => {
        if (liveChat !== chat || session.getState().activeRun?.runId !== event.runId) return
        console.warn('ELECTRON_DRAWING_APPROVAL_DENY_FAILED')
        const { confirmed } = await session.cancel()
        if (!confirmed && liveChat === chat) await session.dispose()
      }).catch(() => console.warn('ELECTRON_DRAWING_APPROVAL_CLEANUP_FAILED'))
      return
    }
    if (interaction.kind === 'question') {
      const displayed = drawingRun?.runId === event.runId ? drawingRun.captureQuestion(interaction) : interaction
      uiSource = { ...event, interaction: displayed }
      liveChat.pendingQuestions.set(interaction.interactionId, { runId: event.runId, interaction: displayed })
    }
  }
  if (event.type === 'interaction.resolved') {
    if (drawingRun && drawingRun.runId === event.runId) {
      drawingRun.resolve(event.interactionId, event.resolution)
    }
    const trackedQuestion = liveChat.pendingQuestions.get(event.interactionId)
    liveChat.pendingQuestions.delete(event.interactionId)
    if (trackedQuestion && event.resolution === 'responded' && trackedQuestion.submittedAnswers) {
      const resolvedQuestion: ResolvedQuestionRecord = {
        interactionId: event.interactionId,
        questions: trackedQuestion.interaction.questions.map(q => ({
          id: q.id,
          ...(q.header !== undefined ? { header: q.header } : {}),
          question: q.question,
          ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
          ...(q.options !== undefined ? {
            options: q.options.map(o => ({ label: o.label, ...(o.description !== undefined ? { description: o.description } : {}) })),
          } : {}),
        })),
        answers: trackedQuestion.submittedAnswers,
        ...(trackedQuestion.interaction.goalChangeDetails?.length
          ? { goalChangeDetails: trackedQuestion.interaction.goalChangeDetails }
          : {}),
        timestamp: event.timestamp,
      }
      const recordId = `resolved-question-${event.interactionId}`
      liveChat.history.set(recordId, {
        id: recordId,
        role: 'system',
        text: '',
        runId: event.runId,
        timestamp: event.timestamp,
        resolvedQuestion,
      })
      const state = liveChat.session.getState()
      if (state.persistence && state.persistence.mode !== 'disabled') {
        resultHistory.save(event.sessionId, liveChat.userId, event.runId, { resolvedQuestion })
      }
    }
  }
  const toolActivities = liveChat.toolActivity.observe(event)
  let executionBudgetMessage: string | undefined
  if (event.type === 'run.state' && event.status === 'cancelling') {
    // Cancellation revokes pending interactions, but the run still owns the budget until it settles.
    liveChat.runBudget?.resume()
  } else if (event.type === 'run.phase') {
    if (event.phase === 'waiting_interaction') liveChat.runBudget?.pause()
    else liveChat.runBudget?.resume()
  }
  let diagram: StoredDiagram | undefined
  let savedProject = false
  let diagramError: string | undefined
  let hostActions: HostActionResult | undefined
  for (const toolActivity of toolActivities ?? []) {
    liveChat.history.set(toolActivity.id, { id: toolActivity.id, role: 'system', text: '', runId: event.runId, toolActivity })
  }
  if (event.type === 'run.state' && event.status === 'started' && event.userMessage) {
    const { messageId: id, text, attachments } = event.userMessage
    liveChat.history.set(id, { id, role: 'user', text, runId: event.runId, timestamp: event.timestamp,
      ...(attachments?.length ? { attachments } : {}),
    })
  } else if (event.type === 'thinking.delta' || event.type === 'thinking.completed') {
    // 只在打开的会话中保留显示副本，随普通消息保持顺序供窗口重载。
    const { blockId: id, runId } = event
    const completed = event.type === 'thinking.completed'
    if (completed || event.delta) {
      const previous = liveChat.history.get(id)
      const text = completed ? event.text : (previous?.text ?? '') + event.delta
      liveChat.history.set(id, {
        id, role: 'thinking', text, runId, status: completed ? 'completed' : 'streaming',
        timestamp: previous?.timestamp ?? event.timestamp,
      })
    }
  } else if (event.type === 'thinking.discarded') {
    for (const id of event.blockIds) liveChat.history.delete(id)
  } else if (event.type === 'message.delta') {
    if (!liveChat.streamingTimestamps.has(event.messageId)) {
      liveChat.streamingTimestamps.set(event.messageId, event.timestamp)
    }
  } else if (event.type === 'message.completed') {
    liveChat.streamingTimestamps.delete(event.messageId)
    liveChat.history.set(event.messageId, {
      id: event.messageId,
      role: 'assistant',
      text: event.text,
      runId: event.runId,
      timestamp: event.timestamp,
    })
  } else if (event.type === 'message.discarded') {
    for (const id of event.messageIds) {
      liveChat.streamingTimestamps.delete(id)
      liveChat.history.delete(id)
    }
  } else if (event.type === 'run.completed') {
    for (const [qid, entry] of liveChat.pendingQuestions) {
      if (entry.runId === event.runId) liveChat.pendingQuestions.delete(qid)
    }
    for (const [id, record] of liveChat.history) {
      if (record.runId !== event.runId) continue
      if (record.role === 'thinking') {
        if (record.status === 'streaming') liveChat.history.delete(id)
        else record.thinkingFinishedAt = event.timestamp
      }
      if (record.attachments && event.result.status !== 'completed') {
        record.attachments = record.attachments.map(attachment => ({ ...attachment, available: false }))
      }
    }
    if (liveChat.runBudget?.exceeded) {
      executionBudgetMessage = `本轮执行达到 ${executionBudgetMs() / 1_000} 秒预算，已停止。`
    }
    stopRunBudget(liveChat)
    liveChat.streamingTimestamps.clear()
    const { status, data, files } = event.result
    if (status === 'completed' && (data !== undefined || files.length)) {
      try {
        const state = liveChat.session.getState()
        const knowledgeDir = !dockerProfile && state.domainKnowledge?.status !== 'error' ? state.domainKnowledge?.directory ?? liveChat.knowledgeDir : undefined
        const drawing = completeDrawingResult(event, liveChat, { docker: Boolean(dockerProfile), knowledgeDir })
        if (drawing && 'hostActions' in drawing) {
          hostActions = drawing.hostActions
          const id = `ui-action-${event.runId}`
          liveChat.history.set(id, { id, role: 'system', text: '', runId: event.runId, hostActions })
          if (state.persistence && state.persistence.mode !== 'disabled') {
            resultHistory.save(event.sessionId, liveChat.userId, event.runId, { hostActions })
          }
        } else if (drawing) {
          diagram = drawing.diagram
          savedProject = drawing.savedProject
          if (savedProject) {
            liveChat.drawingError = undefined
            setAccountDesignCard(liveChat.history, diagram)
          }
          const id = `design-${event.runId}`
          liveChat.history.set(id, { id, role: 'system', text: '', runId: event.runId, diagram })
          if (state.persistence.mode !== 'disabled') resultHistory.save(event.sessionId, liveChat.userId, event.runId, diagram)
        }
      } catch (error) {
        diagramError = `设计结果无法绘制：${error instanceof Error ? error.message : String(error)}`
        if (projectDesign && drawingRun?.runId === event.runId) liveChat.drawingError = diagramError
        const id = `design-error-${event.runId}`
        liveChat.history.set(id, { id, role: 'system', text: diagramError, runId: event.runId })
      }
    }
    if (status !== 'completed') {
      liveChat.history.set(`status-${event.runId}`, {
        id: `status-${event.runId}`,
        role: 'system',
        text: executionBudgetMessage
          ?? `Run ${event.result.status}${event.result.error ? `: [${event.result.error.code}] ${event.result.error.message}` : ''}`,
        runId: event.runId,
        status: event.result.status,
      })
    }
    if (drawingRun?.runId === event.runId) finishDrawingRun(liveChat)
  } else if (event.type === 'session.state' && event.state === 'closed') {
    stopRunBudget(liveChat)
    finishDrawingRun(liveChat)
    disposeDrawingWorkspace(liveChat.drawingWorkspace)
    liveChat = undefined
  } else if (event.type === 'session.state' && event.state !== 'ready') {
    liveChat.runBudget?.pause()
  }

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === trustedUiUrl) {
    const uiEvent: DemoAgentEvent = toolActivities || diagram || diagramError || hostActions || executionBudgetMessage
      ? { ...uiSource, toolActivities, diagram, ...(savedProject && { savedProject }), diagramError, hostActions,
        ...(executionBudgetMessage && { executionBudgetMessage }) }
      : uiSource
    mainWindow.webContents.send('agent:event', uiEvent)
  }
}

function getSessionViewState(): SessionState | null {
  const session = manager.getSession()
  const state = (session ?? liveChat?.session)?.getState()
  if (!state || (!session && state.lifecycle !== 'unavailable')) return null
  const chat = liveChat
  if (!chat?.projectDesign || !state.activeRun) return state
  const drawing = chat.drawingRun
  const pendingInteractions = state.activeRun.pendingInteractions
    .filter(item => item.kind !== 'approval' || !blocksDrawingApproval(chat, item))
    .map(item => drawing?.display(item) ?? item)
  return { ...state, activeRun: { ...state.activeRun, pendingInteractions, pendingInteraction: pendingInteractions[0] } }
}

function captureSessionView(): SessionView {
  const sessionState = getSessionViewState()
  if (!sessionState || !liveChat || liveChat.sessionInstanceId !== sessionState.sessionInstanceId) {
    return { sessionState: null, history: [], nextCursor: null }
  }
  return {
    sessionState,
    history: [...liveChat.history.values()],
    streamingTimestamps: Object.fromEntries(liveChat.streamingTimestamps),
    thinkingEnabled: liveChat.thinkingEnabled,
    inputCapabilities: liveChat.inputCapabilities,
    attachmentDrafts: [...liveChat.attachmentSelections].map(([id, path]) => ({ id, name: basename(path) })),
    nextCursor: liveChat.nextCursor,
    userId: liveChat.userId,
    initialSkills: liveChat.initialSkills,
    scene: liveChat.scene,
  }
}

function historyRecords(turns: DemoTurn[]): Map<string, ChatRecord> {
  const records = new Map<string, ChatRecord>()
  for (const { runId, status, messages, error, diagram, hostActions, resolvedQuestions } of turns) {
    const pendingQs = [...(resolvedQuestions ?? [])]
    let qIdx = 0
    const flushQuestionsBefore = (msgTimestamp?: number) => {
      while (qIdx < pendingQs.length) {
        const q = pendingQs[qIdx]
        if (msgTimestamp !== undefined && (q.timestamp === undefined || q.timestamp > msgTimestamp)) break
        const qId = `resolved-question-${q.interactionId}`
        records.set(qId, { id: qId, role: 'system', text: '', runId, timestamp: q.timestamp, resolvedQuestion: q })
        qIdx++
      }
    }
    for (const { messageId: id, role, text, timestamp, attachments } of messages) {
      if (role !== 'user') flushQuestionsBefore(timestamp)
      records.set(id, { id, role, text, runId, timestamp, ...(attachments?.length ? { attachments } : {}) })
    }
    flushQuestionsBefore(undefined)
    if (status !== 'completed') {
      const id = `status-${runId}`
      const detail = error ? ` ([${error.code}] ${error.message})` : ''
      records.set(id, { id, role: 'system', text: `历史轮次状态: ${status}${detail}`, runId, status })
    }
    if (diagram) {
      const id = `design-${runId}`
      records.set(id, { id, role: 'system', text: '', runId, diagram })
    }
    if (hostActions) {
      const id = `ui-action-${runId}`
      records.set(id, { id, role: 'system', text: '', runId, hostActions })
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

function readDefaultMaxContextTokens(): number {
  const raw = process.env.LOOM_MAX_CONTEXT_TOKENS?.trim()
  if (!raw) return DEFAULT_MAX_CONTEXT_TOKENS
  const value = Number(raw)
  if (/^\d+$/.test(raw) && isContextTokenLimit(value) && value > DEFAULT_MAX_OUTPUT_TOKENS) return value
  console.warn(`LOOM_MAX_CONTEXT_TOKENS 必须为大于 ${DEFAULT_MAX_OUTPUT_TOKENS} 的整数，使用默认值 ${DEFAULT_MAX_CONTEXT_TOKENS}`)
  return DEFAULT_MAX_CONTEXT_TOKENS
}

function readMaxContextTokens(value: unknown, maxOutputTokens: number): number {
  if (!isContextTokenLimit(value) || value <= maxOutputTokens) {
    throw new Error(`上下文长度必须为大于 ${maxOutputTokens} 的整数`)
  }
  return value
}

async function configureSession(config: SessionStartInput, persistSettings: boolean): Promise<ConfiguredSessionState> {
  assertOptionalUserIdInput(config.userId)
  assertOptionalSessionIdInput(config.sessionId)
  const { userId } = config
  // The host records the drawing profile in the ID it allocates. Resuming
  // a session always reuses that profile, regardless of the new-session selector.
  const existingDrawingSession = config.sessionId !== undefined && drawingSessionIdPattern.test(config.sessionId)
  if (dockerMode && (existingDrawingSession || config.scene === 'drawing')) {
    throw new Error('应用绘图仅支持本机工作区')
  }
  if (dockerMode && config.scene === 'assistant') throw new Error('Docker 工作区用于开发模组技能')
  if (!dockerMode && config.scene === 'hardware-skill-development') throw new Error('开发模组技能需使用 Docker 配置启动')
  if (config.scene === 'drawing' && config.sessionId !== undefined && !existingDrawingSession) {
    throw new Error('应用绘图需新建会话，或继续已有的绘图会话')
  }
  const scene = existingDrawingSession || config.scene === 'drawing' ? 'drawing' : defaultScene
  if (scene !== 'drawing' && (typeof config.workspaceRoot !== 'string' || !config.workspaceRoot.trim())) {
    throw new Error('请填写有效的工作区目录')
  }
  const sessionId = config.sessionId ?? (scene === 'drawing' ? 'drawing-' + randomUUID() : undefined)
  const knowledge = exampleKnowledgeOptions(hostActionGuide, scene, sceneInstructions)
  const domainKnowledgeDir = hardwareImportMode ? dockerProfile?.domainKnowledgeDir
    : dockerProfile ? (config.domainKnowledgeDir ?? dockerProfile.domainKnowledgeDir)?.trim() || undefined
    : scene === 'drawing' ? bundledDomainKnowledgeDir : assistantDomainKnowledgeDir(config.domainKnowledgeDir)
  const configuredSkills = hardwareImportMode ? dockerProfile?.skillsDirs
    : scene === 'drawing' ? [demoSkillsDir] : config.skillsDirs ?? dockerProfile?.skillsDirs
  const skillsDirs = configuredSkills?.length ? configuredSkills : undefined
  const configuredWorkspace = dockerProfile?.workspaceRoot ?? config.workspaceRoot
  const designRoot = dockerMode ? undefined : projectDesignRoot()
  const checkedToolRoots = designRoot ? assertProjectDesignIsolation(designRoot, [
    ...(skillsDirs ?? []), ...(domainKnowledgeDir ? [domainKnowledgeDir] : []),
  ]) : undefined
  if (designRoot && checkedToolRoots && scene === 'assistant') {
    const workspace = assertProjectDesignIsolation(designRoot, [configuredWorkspace], configuredWorkspace)
    checkedToolRoots.set(configuredWorkspace, workspace.get(configuredWorkspace)!)
  }
  const sessionToolPath = (path: string) => {
    if (!checkedToolRoots) return path
    const checked = checkedToolRoots.get(path)
    if (!checked) throw new Error(`绘图工具目录未经校验：${path}`)
    return checked.sessionPath
  }
  const effectiveSkillsDirs = skillsDirs?.map(sessionToolPath)
  const effectiveKnowledgeDir = domainKnowledgeDir && sessionToolPath(domainKnowledgeDir)
  const { executionTarget } = targetOptions()
  const sessionTarget = executionTarget ? { executionTarget: await pinDockerTarget(executionTarget, startupShutdown.signal) } : {}
  const initialSkills = effectiveSkillsDirs
    ? await listSkills({ skillsDirs: effectiveSkillsDirs, ...sessionTarget, signal: startupShutdown.signal })
    : undefined
  const drawingEnabled = scene === 'drawing' || (scene === 'assistant'
    && initialSkills?.skills.some(skill => skill.name === APP_DESIGN_SKILL))
  const openedDesign = designRoot ? await openProjectDesignStore(designRoot, userId, Boolean(drawingEnabled)) : undefined
  const projectDesign = openedDesign?.store
  const maxOutputTokens = config.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS
  const maxContextTokens = readMaxContextTokens(config.maxContextTokens ?? defaultMaxContextTokens, maxOutputTokens)
  const requestId = config.startupRequestId ?? randomUUID()
  const configuredInitializeMs = process.env.LOOM_DEMO_INITIALIZE_TIMEOUT_MS
  const initializeMs = configuredInitializeMs === undefined ? undefined : Number(configuredInitializeMs)
  if (initializeMs !== undefined && (!Number.isInteger(initializeMs) || initializeMs < 1 || initializeMs > 2_147_483_647)) {
    throw new Error('LOOM_DEMO_INITIALIZE_TIMEOUT_MS 必须是有效的正整数毫秒数')
  }
  let drawingWorkspace: DrawingSessionWorkspace | undefined
  let session: AgentSession | undefined
  try {
    if (drawingEnabled && designRoot && checkedToolRoots) {
      drawingWorkspace = new DrawingSessionWorkspace(
        app.getPath('temp'), join(demoSkillsDir, APP_DESIGN_SKILL, 'references', 'authoring.md'),
      )
      const directory = drawingWorkspace.directory
      checkedToolRoots.set(directory, { sessionPath: directory, realPath: directory })
    }
    const workspaceRoot = scene === 'drawing' && drawingWorkspace ? drawingWorkspace.directory : configuredWorkspace
    const options: SessionOptions = {
      workspaceRoot: sessionToolPath(workspaceRoot),
      outputDir: scene === 'assistant' ? drawingWorkspace?.directory : dockerProfile?.outputDir,
      ...sessionTarget,
      domainKnowledgeDir: effectiveKnowledgeDir,
      skillsDirs: effectiveSkillsDirs,
      instructions: [
        knowledge.instructions,
        config.instructions?.trim(),
        config.thinking === true
          ? '请用简体中文输出每轮的思考过程和最终回答。调用 Read 等工具前后的分析也用简体中文。代码、文件路径和工具名保留原文。'
          : undefined,
        drawingWorkspace && `<host_drawing_context>\n${JSON.stringify({
          contextPath: drawingWorkspace.contextPath,
        })}\n</host_drawing_context>`,
      ].filter(Boolean).join('\n\n'),
      sessionId,
      userId,
      permissionMode: drawingEnabled ? 'default' : config.permissionMode,
      ...(drawingEnabled && projectDesign && { validateSubmittedResult: submission => validateDrawingSubmission(projectDesign, liveChat, submission) }),
      model: {
        protocol: 'anthropic-messages',
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey,
        maxContextTokens,
        maxOutputTokens,
        thinking: config.thinking,
        inputCapabilities: config.inputCapabilities,
        requestTimeoutMs: 120_000,
        timeouts: {
          responseHeadersMs: 120_000,
          firstContentMs: 120_000,
          streamIdleMs: 90_000,
          retryBudgetMs: 180_000,
        },
      },
      ...(initializeMs !== undefined && { runtimeTimeouts: { initializeMs } }),
      signal: startupShutdown.signal,
      onStartupProgress(progress) {
        timingLog.append({ type: 'session.startup', timestamp: Date.now(), requestId, ...progress })
        if (config.startupRequestId && mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === trustedUiUrl) {
          mainWindow.webContents.send('agent:startup-progress', { requestId, ...progress } satisfies DemoStartupProgress)
        }
      },
      onEvent: forwardEventToRenderer,
    }
    const persistence = config.persistence ?? (smokeMode ? 'disabled' : 'create_or_resume')
    if (persistence === 'resume_only' && config.sessionId === undefined) {
      throw new Error('持久化续聊须提供 sessionId')
    }
    if (designRoot && checkedToolRoots) {
      // 技能扫描和迁移确认可能等待用户，启动前复核实际传入 SDK 的目录。
      const expectedRoots = new Map([...checkedToolRoots.values()].map(({ sessionPath, realPath }) => [sessionPath, realPath]))
      const workspaceAncestor = !drawingEnabled && scene === 'assistant' ? sessionToolPath(configuredWorkspace) : undefined
      for (const [path, { realPath }] of assertProjectDesignIsolation(designRoot, [...expectedRoots.keys()], workspaceAncestor)) {
        if (realPath !== expectedRoots.get(path)) throw new Error(`绘图工具目录已变化：${path}`)
      }
    }
    const resumed = persistence === 'resume_only'
      ? await manager.resumeSession({ ...options, sessionId: sessionId!, historyLimitTurns: 50 })
      : undefined
    session = resumed?.session ?? await manager.replaceSession({ ...options, persistence })
    // A normal create_or_resume call can also open an existing journal. Explicit resume
    // already supplied this page while holding the journal lock.
    const page = resumed ?? (session.getState().persistence?.restored
      ? await getSessionMessages({ sessionId: session.sessionId, userId, limitTurns: 50, ...historyOptions() }).catch(() => ({ turns: [], nextCursor: null }))
      : { turns: [], nextCursor: null })
    if (quitting || manager.getSession() !== session) throw new Error('会话配置已失效')
    const sessionState = session.getState()
    const history = historyRecords(resultHistory.withResults(session.sessionId, userId, page.turns))
    if (openedDesign?.warning) {
      const id = 'design-migration-warning'
      history.set(id, { id, role: 'system', text: openedDesign.warning })
    } else if (projectDesign) {
      try {
        const design = projectDesign.readSaved()?.design
        if (design) setAccountDesignCard(history, storedDiagramFromDesign(design, drawingCatalogDirectory(scene, effectiveKnowledgeDir)))
      } catch (error) {
        const text = `读取账户设计失败：${error instanceof Error ? error.message : String(error)}`
        history.set('design-workspace-error', { id: 'design-workspace-error', role: 'system', text })
      }
    }
    const saved = persistSettings && saveSettings({
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.apiKey,
      workspaceRoot: scene === 'drawing' ? undefined : workspaceRoot,
      domainKnowledgeDir: config.domainKnowledgeDir,
      skillsDirs: config.skillsDirs,
      maxContextTokens: config.maxContextTokens,
    }, { allowEphemeralKey: true })
    liveChat = {
      session, sessionInstanceId: sessionState.sessionInstanceId, history, nextCursor: page.nextCursor, userId, initialSkills, scene,
      workspaceRoot: options.workspaceRoot, allowedHostActions: knowledge.allowedHostActions, projectDesign, drawingWorkspace,
      attachmentSelections: new Map(),
      knowledgeDir: !dockerProfile ? effectiveKnowledgeDir : undefined,
      streamingTimestamps: new Map(),
      thinkingEnabled: config.thinking === true,
      inputCapabilities: config.inputCapabilities,
      toolActivity: new ToolActivityTracker(config.apiKey, persistence === 'disabled' ? undefined : timingLog.append),
      pendingQuestions: new Map(),
    }
    return {
      sessionState, history: [...history.values()], nextCursor: page.nextCursor, userId, initialSkills, scene, workspaceRoot,
      thinkingEnabled: liveChat.thinkingEnabled,
      inputCapabilities: liveChat.inputCapabilities,
      ...(saved ? { savedApiKeyMask: maskApiKey(config.apiKey) } : {}),
    }
  } catch (err) {
    disposeDrawingWorkspace(drawingWorkspace)
    if (session && !quitting && manager.getSession() === session) await manager.closeSession()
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

function saveSettings(next: SettingsUpdate, { allowEphemeralKey = false } = {}): boolean {
  if (smokeMode) return false
  const path = getSettingsPath()
  const prev = loadSettings(path)
  const merged: SavedSettings = {
    baseUrl: next.baseUrl?.trim() || prev.baseUrl,
    model: next.model?.trim() || prev.model,
    apiKey: next.apiKey?.trim() || prev.apiKey,
    encryptedApiKey: prev.encryptedApiKey,
    workspaceRoot: (!dockerMode && next.workspaceRoot?.trim()) || prev.workspaceRoot,
    domainKnowledgeDir:
      !dockerMode && next.domainKnowledgeDir !== undefined ? next.domainKnowledgeDir.trim() : prev.domainKnowledgeDir,
    skillsDirs: dockerMode ? prev.skillsDirs : next.skillsDirs ?? prev.skillsDirs,
    maxContextTokens: next.maxContextTokens === null ? undefined : next.maxContextTokens ?? prev.maxContextTokens,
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
    if (hardwareOperation) await hardwareOperation.catch(() => undefined)
    const saved = loadSavedSettings()
    const project = hardwareProject?.info
    const defaultWorkspace = dockerMode ? project?.workspaceRoot ?? dockerProfile?.workspaceRoot ?? '' :
      (smokeDirectory ? join(smokeDirectory, 'workspace') : undefined) ||
      saved.workspaceRoot || process.env.LOOM_WORKSPACE_ROOT || join(app.getPath('temp'), 'loom-electron-chat-ws')
    if (!dockerMode) mkdirSync(defaultWorkspace, { recursive: true })
    const baseUrl = useMock
      ? await ensureMockSseServer()
      : saved.baseUrl || process.env.DEEPSEEK_ANTHROPIC_BASE_URL || 'https://api.deepseek.com/anthropic'
    const presetKey = saved.apiKey || process.env.DEEPSEEK_API_KEY || ''

    const view = {
      defaults: {
        baseUrl,
        model: saved.model || process.env.DEEPSEEK_MODEL || DEFAULT_MODEL,
        maxContextTokens: defaultMaxContextTokens,
        savedMaxContextTokens: saved.maxContextTokens,
        hasSavedApiKey: Boolean(saved.apiKey),
        apiKeyMask: maskApiKey(presetKey),
        hasPresetKey: useMock || Boolean(presetKey),
        workspaceRoot: defaultWorkspace,
        scene: defaultScene,
        domainKnowledgeDir: dockerMode
          ? project?.domainKnowledgeDir ?? dockerProfile?.domainKnowledgeDir ?? ''
          : assistantDomainKnowledgeDir(saved.domainKnowledgeDir),
        skillsDirs: (dockerMode ? project?.skillsDirs ?? dockerProfile?.skillsDirs : saved.skillsDirs) ?? [],
        demoSkillsDir: dockerMode ? '' : demoSkillsDir,
        dockerContainer: dockerProfile?.executionTarget.containerId,
        hardwareImportMode,
        hardwareProject: project,
        hardwareDockerContext,
        hardwareRestoreError,
        hardwareChecks: dockerProfile?.hardwareChecks,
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

  ipcMain.handle('hardware:importZip', evt => requestHardwareImport(evt, 'zip'))
  ipcMain.handle('hardware:importDirectory', evt => requestHardwareImport(evt, 'directory'))

  ipcMain.handle('hardware:listDockerContexts', async (evt) => {
    assertTrustedIpcSender(evt)
    if (!hardwareImportMode) throw new Error('当前窗口不支持选择 Docker context')
    return listHardwareDockerContexts(startupShutdown.signal)
  })

  ipcMain.handle('hardware:prepareDocker', async (evt, context: unknown) => {
    assertTrustedIpcSender(evt)
    return requestHardwareSetup(async () => {
      if (!hardwareProject) throw new Error('请先导入硬件项目')
      if (typeof context !== 'string' || !context.trim()) throw new Error('请选择 Docker context')
      const profile = await prepareHardwareDocker(hardwareProject, context, startupShutdown.signal)
      startupShutdown.signal.throwIfAborted()
      saveHardwareSelection(hardwareProject, context)
      resultHistory = createResultHistory(profile)
      dockerProfile = profile
      hardwareDockerContext = context
      return { containerId: profile.executionTarget.containerId, context,
        ...(profile.hardwareChecks && { checks: profile.hardwareChecks }) }
    })
  })

  ipcMain.handle('agent:saveSettings', async (evt, input: SettingsUpdate) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(input, 'settings payload')
    assertOptionalStringFields(raw, ['baseUrl', 'model', 'apiKey', 'workspaceRoot', 'domainKnowledgeDir'])
    const maxContextTokens = raw.maxContextTokens == null
      ? raw.maxContextTokens
      : readMaxContextTokens(raw.maxContextTokens, DEFAULT_MAX_OUTPUT_TOKENS)
    saveSettings({ ...raw, skillsDirs: readSkillsDirs(raw.skillsDirs), maxContextTokens } as SettingsUpdate)
    const saved = loadSavedSettings()
    return {
      hasSavedApiKey: Boolean(saved.apiKey),
      apiKeyMask: maskApiKey(saved.apiKey),
    }
  })

  ipcMain.handle('agent:listSkills', async (evt, paths: unknown) => {
    assertTrustedIpcSender(evt)
    const target = targetOptions()
    const skillsDirs = hardwareImportMode ? dockerProfile?.skillsDirs : readSkillsDirs(paths)
    if (!skillsDirs?.length) throw new Error('请至少填写一个技能目录')
    return listSkills({ skillsDirs, ...target })
  })

  ipcMain.handle('agent:copyMessage', (evt, text: unknown) => {
    assertTrustedIpcSender(evt)
    if (typeof text !== 'string') throw new Error('复制内容必须是文本')
    clipboard.writeText(text)
  })

  ipcMain.handle('agent:saveDiagramPng', async (evt, view: unknown, bytes: unknown) => {
    assertTrustedIpcSender(evt)
    if (view !== 'workflow' && view !== 'systemDesign') throw new Error('无效的图类型')
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > 64 * 1024 * 1024) {
      throw new Error('无效的 PNG 数据')
    }
    const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an) throw new Error('无效的 PNG 数据')
    const fileName = view === 'workflow' ? '流程图.png' : '系统概要设计图.png'
    let defaultPath = fileName
    try {
      defaultPath = join(app.getPath('documents'), fileName)
    } catch {
      // An isolated or redirected profile can lack a Documents path.
    }
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: '导出 PNG',
      defaultPath,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })
    if (canceled || !filePath) return false
    await writeFile(filePath, png)
    return true
  })

  ipcMain.handle('agent:configure', async (evt, input: SessionStartInput) => {
    assertTrustedIpcSender(evt)
    if (dockerMode && !dockerProfile) throw new Error('请先导入项目并准备 Docker 环境')
    const raw = assertPlainRecord(input, 'configure payload')
    if (raw.startupRequestId !== undefined &&
      (typeof raw.startupRequestId !== 'string' || !/^[a-f0-9-]{36}$/.test(raw.startupRequestId))) {
      throw new Error('Invalid startup request identifier')
    }
    if (typeof raw.model !== 'string' || !raw.model.trim()) {
      throw new Error('请填写有效的 Model')
    }
    if (raw.scene !== undefined && raw.scene !== 'assistant' && raw.scene !== 'drawing'
      && raw.scene !== 'hardware-skill-development') {
      throw new Error('无效的会话场景')
    }
    const permissionMode = raw.permissionMode
    if (permissionMode !== undefined && permissionMode !== 'default' && permissionMode !== 'bypassPermissions') {
      throw new Error('permissionMode 必须为 default 或 bypassPermissions')
    }
    if (raw.thinking !== undefined && typeof raw.thinking !== 'boolean') {
      throw new Error('thinking 必须是布尔值')
    }
    if (raw.inputCapabilities !== undefined) {
      const capabilities = assertPlainRecord(raw.inputCapabilities, 'model inputCapabilities')
      if (Object.entries(capabilities).some(([name, enabled]) =>
        (name !== 'images' && name !== 'nativePdf') || typeof enabled !== 'boolean')) {
        throw new Error('模型输入能力只接受 images 和 nativePdf 布尔配置')
      }
    }
    const typedInput = raw as unknown as SessionStartInput
    const saved = loadSavedSettings()
    const resolvedBaseUrl =
      typeof typedInput.baseUrl === 'string' && typedInput.baseUrl.trim()
        ? typedInput.baseUrl.trim()
        : useMock
          ? await ensureMockSseServer()
          : saved.baseUrl || 'https://api.deepseek.com/anthropic'
    const inputKey = typeof typedInput.apiKey === 'string' ? typedInput.apiKey.trim() : ''
    const resolvedKey =
      inputKey ||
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
      maxContextTokens: typedInput.maxContextTokens === undefined ? saved.maxContextTokens : typedInput.maxContextTokens,
      permissionMode,
    }, !useMock && (!dockerProfile || Boolean(inputKey || saved.apiKey)))
  })

  ipcMain.handle('demo:resolveProject', (evt, input: unknown, userId?: string) => {
    assertTrustedIpcSender(evt)
    assertOptionalUserIdInput(userId)
    if (!(liveChat?.allowedHostActions ?? defaultAllowedHostActions).has('host-action.enter-project')) throw new Error('当前场景不允许进入项目')
    const locator = projectLocatorSchema.safeParse(input)
    if (!locator.success) throw new Error('无效的项目定位信息')
    return resolveDemoProject(locator.data, userId)
  })

  ipcMain.handle('demo:previewHostAction', (evt, input: unknown, userId?: string) => {
    assertTrustedIpcSender(evt)
    assertOptionalUserIdInput(userId)
    const action = dialogActionSchema.safeParse(input)
    if (!action.success || !(liveChat?.allowedHostActions ?? defaultAllowedHostActions).has(action.data.kind)) throw new Error('无效或超出当前场景的宿主动作')
    return previewDemoAction(action.data, userId)
  })

  ipcMain.handle('agent:selectAttachments', async (evt, instanceId: unknown): Promise<AttachmentSelection[]> => {
    assertTrustedIpcSender(evt)
    const chat = liveChat
    if (!chat || instanceId !== chat.sessionInstanceId) throw new Error('会话已变化')
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择附件',
      filters: [{ name: '文档和图片', extensions: ['pdf', 'docx', 'png', 'jpg', 'jpeg', 'gif', 'webp'] }],
      properties: ['openFile', 'multiSelections'],
    })
    if (liveChat !== chat || manager.getSession() !== chat.session) throw new Error('会话已变化')
    if (result.canceled) return []
    return result.filePaths.map(path => {
      const id = randomUUID()
      chat.attachmentSelections.set(id, path)
      return { id, name: basename(path) }
    })
  })

  ipcMain.handle('agent:removeAttachment', (evt, id: unknown) => {
    assertTrustedIpcSender(evt)
    if (typeof id === 'string') liveChat?.attachmentSelections.delete(id)
  })

  ipcMain.handle('agent:send', async (evt, input: unknown, attachmentIds?: unknown) => {
    assertTrustedIpcSender(evt)
    const run = readRunInput(input)
    if (attachmentIds === undefined) return runWithBudget(run, (session, runInput) => session.send(runInput))
    if (!Array.isArray(attachmentIds) || !attachmentIds.every(id => typeof id === 'string')
      || new Set(attachmentIds).size !== attachmentIds.length) throw new Error('附件选择无效，请重新选择')
    const chat = liveChat
    if (!chat || manager.getSession() !== chat.session) throw new Error('当前会话尚未就绪')
    const attachments = attachmentIds.map(id => {
      const path = chat.attachmentSelections.get(id)
      if (!path) throw new Error('附件选择已失效，请重新选择')
      return { kind: 'file' as const, path, name: basename(path) }
    })
    const result = await runWithBudget({ ...run, ...(attachments.length ? { attachments } : {}) },
      (session, runInput) => session.send(runInput))
    for (const id of attachmentIds) chat.attachmentSelections.delete(id)
    return result
  })

  ipcMain.handle('agent:run', async (evt, input: unknown) => {
    assertTrustedIpcSender(evt)
    return runWithBudget(readRunInput(input), (session, runInput) => session.run(runInput))
  })

  ipcMain.handle('agent:respond', async (evt, response: InteractionResponse) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(response, 'interaction response')
    if (typeof raw.interactionId !== 'string' || (raw.kind !== 'approval' && raw.kind !== 'question')) {
      throw new Error('Invalid interaction response payload')
    }
    const session = requireSession()
    if (liveChat && response.kind === 'approval' && response.decision !== 'deny') {
      const pending = session.getState().activeRun?.pendingInteractions.find(item => item.interactionId === response.interactionId)
      if (blocksDrawingApproval(liveChat, pending)) throw new Error('项目绘图不允许开启额外工具权限')
    }
    const drawing = liveChat?.drawingRun
    let trackedQuestion = liveChat && response.kind === 'question'
      ? liveChat.pendingQuestions.get(response.interactionId)
      : undefined
    if (liveChat && response.kind === 'question' && !trackedQuestion) {
      const activeRun = session.getState().activeRun
      const rawPending = activeRun?.pendingInteractions.find(
        (item): item is Extract<PendingInteraction, { kind: 'question' }> =>
          item.kind === 'question' && item.interactionId === response.interactionId,
      )
      if (activeRun && rawPending) {
        const displayed = (drawing?.display(rawPending) ?? rawPending) as Extract<PendingInteraction, { kind: 'question' }> & {
          goalChangeDetails?: ResolvedQuestionRecord['goalChangeDetails']
        }
        trackedQuestion = { runId: activeRun.runId, interaction: displayed }
        liveChat.pendingQuestions.set(response.interactionId, trackedQuestion)
      }
    }
    if (trackedQuestion && response.kind === 'question') {
      const normalizedAnswers: Record<string, string> = {}
      for (const [key, value] of Object.entries(response.answers ?? {})) {
        if (typeof value === 'string') normalizedAnswers[key] = value
      }
      trackedQuestion.submittedAnswers = normalizedAnswers
    }
    try {
      const receipt = await (drawing ? drawing.respond(response, () => session.respond(response)) : session.respond(response))
      if (trackedQuestion && receipt.status !== 'applied' && receipt.status !== 'duplicate'
        && liveChat?.pendingQuestions.get(response.interactionId) === trackedQuestion) {
        trackedQuestion.submittedAnswers = undefined
      }
      return receipt
    } catch (error) {
      if (trackedQuestion && liveChat?.pendingQuestions.get(response.interactionId) === trackedQuestion) {
        trackedQuestion.submittedAnswers = undefined
      }
      throw error
    }
  })

  ipcMain.handle('agent:cancel', async (evt) => {
    assertTrustedIpcSender(evt)
    return manager.getSession()?.cancel() ?? { confirmed: true }
  })

  ipcMain.handle('agent:getState', async (evt) => {
    assertTrustedIpcSender(evt)
    return getSessionViewState()
  })

  ipcMain.handle('agent:readAccountDesign', (evt, options: unknown) => {
    assertTrustedIpcSender(evt)
    const { sessionId, userId } = assertPlainRecord(options, 'readAccountDesign options')
    assertOptionalUserIdInput(userId)
    const chat = liveChat
    if (!chat?.projectDesign || manager.getSession() !== chat.session ||
      chat.session.sessionId !== sessionId || chat.userId !== userId) {
      throw new Error('找不到当前账户的绘图会话')
    }
    const design = chat.projectDesign.readSaved()?.design
    if (!design) throw new Error('当前账户还没有保存双图')
    return storedDiagramFromDesign(design, drawingCatalogDirectory(chat.scene, chat.knowledgeDir))
  })

  ipcMain.handle('agent:listSessions', async (evt, options?: { limit?: number; cursor?: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    if (options !== undefined) assertPlainRecord(options, 'listSessions options')
    if (hardwareImportMode && !hardwareProject) return { sessions: [], nextCursor: null }
    return listSessions({ limit: options?.limit, cursor: options?.cursor, userId: options?.userId, ...historyOptions() })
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
      const { sessionId, userId, before, limitTurns } = options
      const results = resultHistory
      const page = await getSessionMessages({ sessionId, userId, before, limitTurns, ...historyOptions() })
      return { ...page, turns: results.withResults(sessionId, userId, page.turns) }
    },
  )

  ipcMain.handle('agent:hasPersistedSession', async (evt, options: { sessionId: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'hasPersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      throw new Error('Expected non-empty sessionId')
    }
    return hasPersistedSession({ sessionId: options.sessionId, userId: options.userId, ...historyOptions() })
  })

  ipcMain.handle('agent:deletePersistedSession', async (evt, options: { sessionId: string; userId?: string }) => {
    assertTrustedIpcSender(evt)
    const raw = assertPlainRecord(options, 'deletePersistedSession options')
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      throw new Error('Expected non-empty sessionId')
    }
    if (hardwareImportMode && !dockerProfile) throw new Error('请先准备 Docker 再删除历史会话')
    const deleted = await deletePersistedSession({ sessionId: options.sessionId, userId: options.userId, ...historyOptions() })
    if (deleted) resultHistory.delete(options.sessionId, options.userId)
    return deleted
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
    model: DEFAULT_MODEL,
    apiKey: 'sk-electron-smoke',
    sessionId: 'smoke-reload',
    persistence: 'disabled',
  }
  const reload = () => window.loadFile(join(__dirname, 'index.html'))
  const countText = (selector: string, text: string) =>
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(node => node.textContent === ${JSON.stringify(text)}).length`
  const singleUser = countText('#messages .msg.user .msg-text', smokeReloadPrompt) + ' === 1'
  const partialAssistant = countText('#messages .msg.assistant .msg-text:not(.markdown)', smokePartialText) + ' === 1'
  const fullAssistant = `Array.from(document.querySelectorAll('#messages .msg.assistant .msg-text.markdown'))
    .filter(node => node.querySelector('h2')?.textContent === 'Reload check'
      && node.querySelector('strong')?.textContent === 'streaming before reload.'
      && node.querySelector('tbody td')?.textContent === 'Ready').length === 1`
  const running = '!document.getElementById("cancelBtn").disabled'
  const pendingTwo = 'document.querySelectorAll("#messages [data-interaction-id]").length === 2'
  const messageTimesVisible = `(() => {
    const messages = Array.from(document.querySelectorAll('#messages .msg.user, #messages .msg.assistant'))
    return messages.length >= 2 && messages.every(node => node.querySelector('time.msg-time[datetime]:not([hidden])'))
  })()`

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
    await waitForSmokeUi(window, [singleUser, partialAssistant, messageTimesVisible, running].join(' && '), 'first in-flight delta and message times')
    const runId = session.getState().activeRun?.runId
    if (!releaseSmokeStream || !runId) throw new Error('Stream never reached the reload checkpoint')
    await reload()
    await waitForSmokeUi(window, [singleUser, partialAssistant, messageTimesVisible, running].join(' && '), 'partial text and message times restored after reload')
    releaseSmokeStream()
    await waitForSmokeUi(window, [fullAssistant, pendingTwo].join(' && '), 'two concurrent questions')
    await reload()
    const twoTools = `Array.from(document.querySelectorAll('#messages [data-tool-status="running"]'))
      .filter(node => node.querySelector('.tool-name')?.textContent === 'AskUserQuestion' && node.querySelector('time.tool-start[datetime]')
        && node.textContent.includes('向用户提问（1 项）')).length === 2`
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
    const twoCompletedTools = `Array.from(document.querySelectorAll('#messages [data-tool-status="succeeded"]'))
      .filter(node => node.querySelector('.tool-name')?.textContent === 'AskUserQuestion'
        && node.querySelector('time.tool-start[datetime]') && node.querySelector('time.tool-end[datetime]')
        && /[0-9]/.test(node.querySelector('.tool-duration')?.textContent)).length === 2`
    await waitForSmokeUi(window, [singleUser, fullAssistant, messageTimesVisible, twoCompletedTools, '!document.getElementById("sendBtn").disabled'].join(' && '), 'completed history and tool timings visible after reload')

    const footnoteNavigation = await window.webContents.executeJavaScript(`
      (async () => {
        const footnote = document.querySelector('.msg.assistant [data-footnote-ref]');
        if (!footnote) throw new Error('Markdown footnote was not rendered');
        footnote.click();
        await new Promise(resolve => setTimeout(resolve, 25));
        return { hasFragment: Boolean(location.hash), ipcAvailable: Boolean(await window.agentChat.getState()) };
      })()
    `)
    if (footnoteNavigation.hasFragment || !footnoteNavigation.ipcAvailable) {
      throw new Error('Markdown navigation changed the chat page identity')
    }

    const writeClipboard = clipboard.writeText
    let copiedReply: string | undefined
    clipboard.writeText = (text) => { copiedReply = text }
    try {
      await window.webContents.executeJavaScript(`
        [...document.querySelectorAll('#messages .msg.assistant')]
          .find(node => node.querySelector('h2')?.textContent === 'Reload check')
          .querySelector('.msg-copy').click()
      `)
      await waitForSmokeUi(window, 'Boolean(document.querySelector(".msg-copy[data-state=copied]"))', 'Markdown reply copied')
      if (copiedReply !== smokeFullText) throw new Error('Copying the rendered reply lost its original Markdown')
    } finally {
      clipboard.writeText = writeClipboard
    }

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

async function checkThinkingReload(window: BrowserWindow, workspaceRoot: string): Promise<void> {
  await writeFile(join(workspaceRoot, smokeThinkingFile), smokeThinkingFileData)
  const reload = () => window.loadFile(join(__dirname, 'index.html'))
  const thinkingCard = 'document.querySelector("#messages details.model-thinking")'
  const thinkingDuration = `${thinkingCard}?.querySelector("summary > time.model-thinking-duration:last-child")`
  const durationSeconds = `Number(${thinkingDuration}?.dateTime.slice(2, -1))`
  const partialRendered = `${thinkingCard}?.querySelector("p").textContent === ${JSON.stringify(smokeThinkingPartial)}`
  const collapsedWithClock = `${partialRendered} && !${thinkingCard}.open && ${thinkingDuration}?.getClientRects().length > 0`
  const finalVisible = `document.querySelectorAll("#messages details.model-thinking").length === 1
    && Array.from(document.querySelectorAll("#messages .model-thinking[data-thinking-status=completed] .model-thinking-flow > *"))
      .map(node => node.matches('.tool-step[data-tool-status=succeeded]') ? node.querySelector('.tool-name').textContent : node.textContent)
      .join("|") === ${JSON.stringify([smokeThinkingFull, 'Read', ...smokeThinkingAfterRead].join('|'))}
    && document.querySelectorAll("#messages .tool-step").length === 1
    && document.querySelector("#messages .tool-target")?.textContent === ${JSON.stringify(smokeThinkingFile)}
    && Array.from(document.querySelectorAll("#messages .msg.assistant .msg-text")).some(node => node.textContent === ${JSON.stringify(smokeThinkingAnswer)})`
  const canSend = '!document.getElementById("sendBtn").disabled'
  await reload()
  await waitForSmokeUi(window, '!document.getElementById("startFromSettingsBtn").disabled', 'settings ready')
  await window.webContents.executeJavaScript(`(() => {
    const thinking = document.getElementById('thinkingCheckbox');
    if (thinking.checked) throw new Error('Thinking must default to off');
    thinking.click();
    document.getElementById('ephemeralCheckbox').checked = true;
    document.getElementById('startFromSettingsBtn').click();
  })()`)
  await waitForSmokeUi(window, canSend, 'thinking session ready')
  try {
    await window.webContents.executeJavaScript(`(() => {
      const prompt = document.getElementById('promptInput');
      prompt.value = ${JSON.stringify(smokeThinkingPrompt)};
      prompt.dispatchEvent(new Event('input'));
      document.getElementById('sendBtn').click();
    })()`)
    await waitForSmokeUi(window, collapsedWithClock, 'live thinking starts collapsed with visible duration')
    const initialSeconds = await window.webContents.executeJavaScript(durationSeconds)
    await waitForSmokeUi(window, `${collapsedWithClock} && ${durationSeconds} === ${initialSeconds + 1}`, 'collapsed thinking duration ticks')
    const blocks = requireSession().getState().activeRun?.thinkingBlocks
    if (blocks?.length !== 1 || blocks[0]?.text !== smokeThinkingPartial || blocks[0].completed) {
      throw new Error('SDK did not include the in-flight thinking block in its snapshot')
    }
    await reload()
    await waitForSmokeUi(window,
      `${collapsedWithClock} && ${durationSeconds} >= ${initialSeconds + 1} && document.getElementById("thinkingCheckbox").checked
      && document.querySelectorAll("#messages details.model-thinking").length === 1`, 'thinking delta and elapsed time restored')
    const restoredSeconds = await window.webContents.executeJavaScript(durationSeconds)
    await waitForSmokeUi(window, `${collapsedWithClock} && ${durationSeconds} === ${restoredSeconds + 1}`, 'restored thinking duration continues ticking')
    await window.webContents.executeJavaScript(`(() => {
      const details = ${thinkingCard};
      const summary = details.querySelector('summary');
      summary.click();
      if (!details.open) throw new Error('Thinking did not expand');
      summary.click();
      if (details.open) throw new Error('Thinking did not collapse');
      summary.click();

      const messages = document.getElementById('messages');
      const layout = document.createElement('style');
      layout.textContent = '#messages { max-height: 144px; overflow-anchor: none; }'
        + '#messages .model-thinking-text { min-height: 96px; }';
      document.head.append(layout);
      // Measure immediately after the renderer consumes each delta, before the final answer scrolls the timeline.
      const scroll = window.smokeThinkingScroll = {};
      let beforeFollowing;
      const unsubscribe = window.agentChat.onEvent(event => {
        if (event.type === 'tool.completed' && event.toolName === 'Read') {
          details.open = true;
          messages.scrollTop = 0;
        } else if (event.type === 'thinking.delta' && event.delta === ${JSON.stringify(smokeThinkingAfterRead[0])}) {
          scroll.keptReadingPosition = messages.scrollTop === 0 && messages.scrollHeight - messages.clientHeight >= 24;
          messages.scrollTop = messages.scrollHeight;
          beforeFollowing = messages.scrollTop;
        } else if (event.type === 'thinking.delta' && event.delta === ${JSON.stringify(smokeThinkingAfterRead[1])}) {
          scroll.followedAtBottom = messages.scrollTop > beforeFollowing
            && messages.scrollHeight - messages.clientHeight - messages.scrollTop < 1;
          unsubscribe();
        }
      });
    })()`)
    if (!releaseSmokeStream) throw new Error('Thinking stream did not reach the reload checkpoint')
    releaseSmokeStream()
    await waitForSmokeUi(window, `${finalVisible} && ${canSend} && ${thinkingCard}.open`, 'interleaved thoughts, Read step and merged thinking')
    const scroll = await window.webContents.executeJavaScript('window.smokeThinkingScroll')
    if (!scroll?.keptReadingPosition || !scroll.followedAtBottom) {
      throw new Error('Thinking scroll did not keep reading position or follow the bottom: ' + JSON.stringify(scroll))
    }
    if (requireSession().getState().lastResult?.text !== smokeThinkingAnswer) {
      throw new Error('Thinking leaked into the final response')
    }
    const finalSeconds = await window.webContents.executeJavaScript(durationSeconds)
    await window.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 1100))')
    if (finalSeconds < restoredSeconds + 1 || await window.webContents.executeJavaScript(durationSeconds) !== finalSeconds) {
      throw new Error('Thinking duration did not freeze on completion')
    }
    await reload()
    await waitForSmokeUi(window, `${finalVisible} && !${thinkingCard}.open && ${durationSeconds} === ${finalSeconds}`,
      'restored process, tool step and final duration')
    await window.webContents.executeJavaScript(`(() => {
      const process = ${thinkingCard};
      process.querySelector('summary').click();
      const tool = process.querySelector('.tool-step');
      if (tool.open) throw new Error('Tool details should start collapsed');
      tool.querySelector('summary').click();
      if (!tool.open || !tool.querySelector('time.tool-start[datetime]') || !tool.querySelector('time.tool-end[datetime]')) {
        throw new Error('Tool details did not show its timing');
      }
    })()`)
    console.log('ELECTRON_THINKING_RESULT:', JSON.stringify({
      defaultOff: true, streamed: true, collapsedAndExpanded: true, pendingReload: true,
      completedReload: true, readToolRoundTrip: true, mergedThinking: true, toolCardsVisible: true,
      interleavedToolSteps: true, toolDetailsExpandable: true,
      defaultCollapsed: true, durationTicks: true, durationRestored: true, durationFrozen: true,
      scroll,
    }))
  } finally {
    releaseSmokeStream?.()
  }
}

async function runAutomatedSmokeCheck(): Promise<void> {
  if (!mainWindow) return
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
        if (firstRun.usage?.maxContextTokens !== boot.defaults.maxContextTokens) {
          throw new Error('The default context length did not reach the session');
        }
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
        const contextInput = document.getElementById('maxContextTokensInput');
        if (contextInput.value !== '' || contextInput.placeholder !== String(boot.defaults.maxContextTokens)) {
          throw new Error('The settings drawer did not show the default context length');
        }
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
        const allChatMessages = () => [...document.querySelectorAll('#messages .msg.user, #messages .msg.assistant')];
        const historyTimesVisible = (messages) => messages.every(message => allChatMessages().some(node =>
          node.querySelector('.msg-text').textContent === message.text &&
          node.querySelector('time.msg-time:not([hidden])')?.dateTime === new Date(message.timestamp).toISOString()
        ));
        const previewTimesVisible = historyTimesVisible([...pageOlder.turns, ...pageLatest.turns].flatMap(turn => turn.messages));
        const previousInstance = (await window.agentChat.getState()).sessionInstanceId;
        const resumeButton = Array.from(document.querySelectorAll('.preview-banner button'))
          .find((button) => button.textContent === '继续该会话');
        const candidateContextTokens = ${DEFAULT_MAX_OUTPUT_TOKENS + 128_000};
        const customContextTokens = boot.defaults.maxContextTokens === candidateContextTokens
          ? candidateContextTokens + 128000 : candidateContextTokens;
        document.getElementById('toggleCfgBtn').click();
        contextInput.value = String(customContextTokens);
        document.getElementById('closeCfgBtn').click();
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
        const imeConfirmEnter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
        prompt.dispatchEvent(imeConfirmEnter);
        const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true });
        prompt.dispatchEvent(imeEnter);
        const imeKeptDraft = !composingEnter.defaultPrevented && !imeConfirmEnter.defaultPrevented && !imeEnter.defaultPrevented && prompt.value === 'hello';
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
          previewTimesVisible,
          resumedTimesVisible: historyTimesVisible(resumed.history) &&
            allChatMessages().every(node => node.querySelector('time.msg-time[datetime]:not([hidden])')),
          imeSafe: imeKeptDraft && regularEnter.defaultPrevented,
          continuedFromPreview: continuedState.persistence.mode === 'resume_only' &&
            continuedState.sessionInstanceId !== previousInstance,
          resumedPageShownOnce: messageTexts.length === expectedTexts.length &&
            expectedTexts.every((text, index) => messageTexts[index] === text),
        };
        const resumedContextRun = await runTurn('Verify context length after resume');
        if (resumedContextRun.status !== 'completed' || resumedContextRun.usage?.maxContextTokens !== customContextTokens) {
          throw new Error('The context length from the settings drawer did not reach the resumed session');
        }
        await waitForDom(() => !removeUser.disabled, 'account controls ready after the resumed turn');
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
          contextTokens: { default: firstRun.usage.maxContextTokens, resumed: resumedContextRun.usage.maxContextTokens },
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
    !ui.previewTimesVisible ||
    !ui.resumedTimesVisible ||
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
    await checkThinkingReload(mainWindow, join(smokeDirectory, 'workspace'))
    await manager.closeSession()
    await mainWindow.loadFile(join(__dirname, 'index.html'))
    await checkSkillsDemo(mainWindow)
    await manager.closeSession()
    await mainWindow.loadFile(join(__dirname, 'index.html'))
    await checkDiagramDemo(mainWindow, () => manager.closeSession())
    await manager.closeSession()
    await mainWindow.loadFile(join(__dirname, 'index.html'))
    await checkProjectNavigation(mainWindow, () => manager.closeSession())
    await manager.closeSession()
    await mainWindow.loadFile(join(__dirname, 'index.html'))
    await checkDocumentUpload(mainWindow, (condition, label) => waitForSmokeUi(mainWindow!, condition, label))
  }
  app.quit()
}

app.whenReady().then(async () => {
  // 同一 userData 的正式图由唯一宿主执行同步的版本检查和原子写入。
  if (!dockerMode && !app.requestSingleInstanceLock()) {
    app.exit(0)
    return
  }
  if (hardwareImportMode) await restoreHardwareSelection()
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
  if (diagramSmokeMode) {
    await checkDiagramDemo(mainWindow, () => manager.closeSession())
    app.quit()
  } else if (smokeMode) {
    await runAutomatedSmokeCheck()
  }
}).catch((err) => {
  console.error(smokeMode ? 'ELECTRON_SMOKE_FAILED:' : 'ELECTRON_START_FAILED:', err)
  quitCode = 1
  app.quit()
})

app.on('window-all-closed', () => {
  if (!dockerMode || process.platform !== 'darwin' || smokeMode) {
    app.quit()
  }
})

app.on('second-instance', () => {
  if (mainWindow?.isMinimized()) mainWindow.restore()
  mainWindow?.focus()
})

app.on('before-quit', async (event) => {
  event.preventDefault()
  if (quitting) return
  quitting = true
  startupShutdown.abort()
  try {
    await hardwareOperation?.catch(() => undefined)
    await manager.dispose()
  } catch (err) {
    quitCode = 1
    console.error('ELECTRON_DISPOSE_FAILED:', err instanceof Error ? err.message : 'Unknown shutdown error')
  } finally {
    try {
      await timingLog.flush()
      const server = mockServer
      if (server) {
        await new Promise<void>((resolveClose, rejectClose) => {
          server.close((err) => err ? rejectClose(err) : resolveClose())
          server.closeAllConnections()
        })
        mockServer = null
      }
    } catch (err) {
      quitCode ||= 1
      console.error('ELECTRON_CLEANUP_FAILED:', err instanceof Error ? err.message : 'Unknown cleanup error')
    } finally {
      app.exit(quitCode)
    }
  }
})
