import { contextBridge, ipcRenderer } from 'electron'
import type { ConfiguredSessionState, SessionStartInput } from './main'
import type {
  AgentEvent,
  InteractionResponse,
  PersistedSessionSummary,
  PersistedTurn,
  ResponseReceipt,
  RunInput,
  RunResult,
  SessionState,
  SkillsStatus,
} from '@loom/agent-sdk'

contextBridge.exposeInMainWorld('agentChat', {
  bootstrap: () => ipcRenderer.invoke('agent:bootstrap'),
  saveSettings: (config: Partial<Pick<SessionStartInput, 'baseUrl' | 'model' | 'apiKey' | 'workspaceRoot' | 'domainKnowledgeDir' | 'skillsDirs'>>):
    Promise<{ hasSavedApiKey: boolean; apiKeyMask: string }> =>
    ipcRenderer.invoke('agent:saveSettings', config),
  configure: (config: SessionStartInput): Promise<ConfiguredSessionState> =>
    ipcRenderer.invoke('agent:configure', config),
  listSkills: (skillsDirs: string[]): Promise<SkillsStatus> => ipcRenderer.invoke('agent:listSkills', skillsDirs),
  send: (input: string | RunInput): Promise<{ runId: string }> => ipcRenderer.invoke('agent:send', input),
  copyMessage: (text: string): Promise<void> => ipcRenderer.invoke('agent:copyMessage', text),
  run: (input: string | RunInput): Promise<RunResult> => ipcRenderer.invoke('agent:run', input),
  respond: (response: InteractionResponse): Promise<ResponseReceipt> =>
    ipcRenderer.invoke('agent:respond', response),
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
