import { contextBridge, ipcRenderer } from 'electron'
import type {
  AttachmentSelection,
  ConfiguredSessionState,
  DemoAgentEvent,
  DemoStartupProgress,
  QuestionResponseMeta,
  SessionStartInput,
  SettingsUpdate,
} from './main'
import type { DemoTurn, StoredDiagram } from './result-history'
import type { DiagramView } from './app-design'
import type { DialogAction, ProjectLocator } from './host-actions'
import type { HardwareProjectInfo } from './hardware-project'
import type { HostActionPreview, ProjectResolution } from './host-catalog'
import type {
  InteractionResponse,
  PersistedSessionSummary,
  ResponseReceipt,
  RunInput,
  RunResult,
  SessionState,
  SkillsStatus,
} from '@loom/agent-sdk'

contextBridge.exposeInMainWorld('agentChat', {
  bootstrap: () => ipcRenderer.invoke('agent:bootstrap'),
  importHardwareZip: (): Promise<HardwareProjectInfo | undefined> => ipcRenderer.invoke('hardware:importZip'),
  importHardwareDirectory: (): Promise<HardwareProjectInfo | undefined> => ipcRenderer.invoke('hardware:importDirectory'),
  listHardwareDockerContexts: (): Promise<{ names: string[]; current?: string }> =>
    ipcRenderer.invoke('hardware:listDockerContexts'),
  prepareHardwareDocker: (context: string): Promise<{ containerId: string; context: string }> =>
    ipcRenderer.invoke('hardware:prepareDocker', context),
  saveSettings: (config: SettingsUpdate):
    Promise<{ hasSavedApiKey: boolean; apiKeyMask: string }> =>
    ipcRenderer.invoke('agent:saveSettings', config),
  configure: (config: SessionStartInput): Promise<ConfiguredSessionState> =>
    ipcRenderer.invoke('agent:configure', config),
  listSkills: (skillsDirs: string[]): Promise<SkillsStatus> => ipcRenderer.invoke('agent:listSkills', skillsDirs),
  selectAttachments: (instanceId: string): Promise<AttachmentSelection[]> => ipcRenderer.invoke('agent:selectAttachments', instanceId),
  removeAttachment: (id: string): Promise<void> => ipcRenderer.invoke('agent:removeAttachment', id),
  send: (input: string | Omit<RunInput, 'attachments'>, attachmentIds?: string[]): Promise<{ runId: string }> =>
    ipcRenderer.invoke('agent:send', input, attachmentIds),
  copyMessage: (text: string): Promise<void> => ipcRenderer.invoke('agent:copyMessage', text),
  resolveProject: (locator: ProjectLocator, userId?: string): Promise<ProjectResolution> =>
    ipcRenderer.invoke('demo:resolveProject', locator, userId),
  previewHostAction: (action: DialogAction, userId?: string): Promise<HostActionPreview> =>
    ipcRenderer.invoke('demo:previewHostAction', action, userId),
  saveDiagramPng: (view: DiagramView, png: Uint8Array): Promise<boolean> => ipcRenderer.invoke('agent:saveDiagramPng', view, png),
  run: (input: string | Omit<RunInput, 'attachments'>): Promise<RunResult> => ipcRenderer.invoke('agent:run', input),
  respond: (response: InteractionResponse, meta?: QuestionResponseMeta): Promise<ResponseReceipt> =>
    ipcRenderer.invoke('agent:respond', response, meta),
  cancel: (): Promise<{ confirmed: boolean }> => ipcRenderer.invoke('agent:cancel'),
  getState: (): Promise<SessionState | null> => ipcRenderer.invoke('agent:getState'),
  readAccountDesign: (options: { sessionId: string; userId?: string }): Promise<StoredDiagram> =>
    ipcRenderer.invoke('agent:readAccountDesign', options),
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
  }): Promise<{ turns: DemoTurn[]; nextCursor: string | null }> =>
    ipcRenderer.invoke('agent:getSessionMessages', options),
  hasPersistedSession: (options: { sessionId: string; userId?: string }): Promise<boolean> =>
    ipcRenderer.invoke('agent:hasPersistedSession', options),
  deletePersistedSession: (options: { sessionId: string; userId?: string }): Promise<boolean> =>
    ipcRenderer.invoke('agent:deletePersistedSession', options),
  onEvent: (listener: (event: DemoAgentEvent) => void): (() => void) => {
    const handler = (_evt: unknown, event: DemoAgentEvent) => listener(event)
    ipcRenderer.on('agent:event', handler)
    return () => ipcRenderer.removeListener('agent:event', handler)
  },
  onStartupProgress: (listener: (event: DemoStartupProgress) => void): (() => void) => {
    const handler = (_evt: unknown, event: DemoStartupProgress) => listener(event)
    ipcRenderer.on('agent:startup-progress', handler)
    return () => ipcRenderer.removeListener('agent:startup-progress', handler)
  },
})
