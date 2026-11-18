export { AgentSdkError } from './errors.js'
export { APP_SERVER_PROTOCOL_VERSION } from './protocol/v1.js'
export type {
  AgentErrorCode,
  AgentEvent,
  AgentSession,
  AgentSessionManager,
  ArtifactFileRef,
  DomainKnowledgeStatus,
  EventBase,
  HistoryRunStatus,
  InteractionResponse,
  ModelConfig,
  PendingInteraction,
  PersistedMessage,
  PersistedSessionSummary,
  PersistedTurn,
  QuestionItem,
  QuestionOption,
  ResponseReceipt,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  RunResult,
  RunStatus,
  SessionOptions,
  SessionPermissionMode,
  SessionPersistenceMode,
  SessionPersistenceState,
  SessionState,
} from './types.js'

import {
  deletePersistedSessionState,
  SessionOwner,
} from './sessionOwner.js'
import { SessionManager } from './sessionManager.js'
import {
  hasPersistedSessionState,
  listPersistedSessions,
  readSessionMessages,
} from './sessionStore.js'
import type {
  AgentSession,
  AgentSessionManager,
  PersistedSessionSummary,
  PersistedTurn,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  SessionOptions,
} from './types.js'

export async function createAgentSession(options: SessionOptions): Promise<AgentSession> {
  return SessionOwner.create(options)
}

export async function resumeAgentSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
  return SessionOwner.resume(options)
}

export function createSessionManager(): AgentSessionManager {
  return new SessionManager()
}

export async function listSessions(options?: {
  limit?: number
  cursor?: string
  userId?: string
}): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> {
  return listPersistedSessions(options)
}

export async function getSessionMessages(options: {
  sessionId: string
  userId?: string
  before?: string
  limitTurns?: number
}): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }> {
  return readSessionMessages(options)
}

export async function hasPersistedSession(options: {
  sessionId: string
  userId?: string
}): Promise<boolean> {
  return hasPersistedSessionState(options)
}

export async function deletePersistedSession(options: {
  sessionId: string
  userId?: string
}): Promise<boolean> {
  return deletePersistedSessionState(options)
}
