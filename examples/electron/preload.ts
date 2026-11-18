import { contextBridge, ipcRenderer } from 'electron'
import type { ConfiguredSessionState } from './main'
import type {
  AgentEvent,
  InteractionResponse,
  PersistedSessionSummary,
  PersistedTurn,
  ResponseReceipt,
  RunResult,
  SessionPersistenceMode,
  SessionState,
} from '@loom/agent-sdk'

contextBridge.exposeInMainWorld('agentChat', {
  bootstrap: () => ipcRenderer.invoke('agent:bootstrap'),
  saveSettings: (config: {
    baseUrl?: string
    model?: string
    apiKey?: string
    workspaceRoot?: string
    domainKnowledgeDir?: string
  }): Promise<{ hasSavedApiKey: boolean; apiKeyMask: string }> =>
    ipcRenderer.invoke('agent:saveSettings', config),
  configure: (config: {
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
  }): Promise<ConfiguredSessionState> => ipcRenderer.invoke('agent:configure', config),
  send: (text: string): Promise<{ runId: string }> => ipcRenderer.invoke('agent:send', text),
  run: (text: string): Promise<RunResult> => ipcRenderer.invoke('agent:run', text),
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
