export { AgentSdkError, isRetryableErrorCode } from './errors.js'
export { APP_SERVER_PROTOCOL_VERSION } from './protocol/v1.js'
export type {
  AgentErrorCode,
  AgentEvent,
  AgentEventType,
  AgentSession,
  AgentSessionManager,
  ArtifactFileRef,
  CompactionPhase,
  CompactionReason,
  CompactionSummary,
  CompactionTrigger,
  CompactionUsage,
  ContextWarningLevel,
  DomainKnowledgeStatus,
  EventBase,
  HistoryRunStatus,
  InteractionResponse,
  InvokedSkillRef,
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
  RunInput,
  RunOptions,
  RunPhase,
  RunPhaseDetail,
  RunResult,
  RunRetryState,
  RunStatus,
  SessionLifecycle,
  SessionOptions,
  SessionPermissionMode,
  SessionPersistenceMode,
  SessionPersistenceState,
  SessionState,
  SessionUsageSnapshot,
  SkillInvocationInput,
  SkillsStatus,
  SkillSummary,
  SkillWarning,
  SkillWarningCode,
  TokenUsageCounters,
  UsageUpdatePhase,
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
import { listLocalSkills } from './skillsStore.js'
import type {
  AgentSession,
  AgentSessionManager,
  PersistedSessionSummary,
  PersistedTurn,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  SessionOptions,
  SkillsStatus,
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

export async function listSkills(options: {
  skillsDirs: string[]
}): Promise<SkillsStatus> {
  return listLocalSkills(options)
}
