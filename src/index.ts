export { AgentSdkError, isRetryableErrorCode } from './errors.js'
export { APP_SERVER_PROTOCOL_VERSION } from './protocol/v1.js'
export type { WebToolsOptions, WebToolFailure, WebSearchInput, WebSearchHit, WebFetchInput, WebFetchPage } from './webTools.js'
export type {
  AgentErrorCode,
  AgentEvent,
  AgentEventType,
  AgentSession,
  AgentSessionManager,
  ArtifactFileRef,
  AttachmentDescriptor,
  AttachmentInput,
  CompactionPhase,
  CompactionReason,
  CompactionSummary,
  CompactionTrigger,
  CompactionUsage,
  ContainerDirectoryMount,
  ContainerMountPlanOptions,
  ContainerMountSpec,
  ContainerNetworkMode,
  ContextWarningLevel,
  DockerExecutionTarget,
  DockerWorkspaceCheckOptions,
  DockerWorkspaceCheckResult,
  DomainKnowledgeMode,
  DomainKnowledgeStatus,
  EventBase,
  ExecutionTarget,
  HistoryRunStatus,
  HostExecutionTarget,
  InteractionResponse,
  InvokedSkillRef,
  ModelConfig,
  ModelTimeouts,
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
  RuntimeTimeoutDetails,
  RuntimeTimeoutPhase,
  SessionLifecycle,
  SessionOptions,
  SessionPermissionMode,
  SessionPersistenceMode,
  SessionPersistenceState,
  SessionRuntimeTimeouts,
  SessionStartupProgress,
  SessionState,
  SessionUsageSnapshot,
  SkillInvocationInput,
  SkillsStatus,
  SkillSummary,
  SkillWarning,
  SkillWarningCode,
  SubmittedResultValidationInput,
  SubmittedResultValidationOutcome,
  ThinkingBlock,
  TokenUsageCounters,
  ToolExecutionOutcome,
  UsageUpdatePhase,
} from './types.js'

import {
  checkDockerWorkspaceOnTarget,
  ContainerSessionProxy,
  deleteContainerPersistedSession,
  getContainerOrHostSessionMessages,
  hasContainerOrHostPersistedSession,
  listContainerOrHostSessions,
  listContainerSkills,
} from './container/containerSessionProxy.js'
import { getContainerMountSpecs as buildContainerMountSpecs } from './container/mountUtils.js'
import { AgentSdkError } from './errors.js'
import { validateOptionalExecutionTarget } from './executionTarget.js'
import {
  deletePersistedSessionState,
  SessionOwner,
} from './sessionOwner.js'
import { SessionManager } from './sessionManager.js'
import { scanSkillCatalog } from './skillCatalog.js'
import type {
  AgentSession,
  AgentSessionManager,
  ContainerMountPlanOptions,
  ContainerMountSpec,
  DockerExecutionTarget,
  DockerWorkspaceCheckOptions,
  DockerWorkspaceCheckResult,
  PersistedSessionSummary,
  PersistedTurn,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  SessionOptions,
  SkillsStatus,
} from './types.js'

export async function createAgentSession(options: SessionOptions): Promise<AgentSession> {
  const dockerTarget = validateOptionalExecutionTarget(options?.executionTarget)
  if (dockerTarget) {
    return ContainerSessionProxy.create(options)
  }
  return SessionOwner.create(options)
}

export async function resumeAgentSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
  const dockerTarget = validateOptionalExecutionTarget(options?.executionTarget)
  if (dockerTarget) {
    return ContainerSessionProxy.resume(options)
  }
  return SessionOwner.resume(options)
}

export function createSessionManager(): AgentSessionManager {
  return new SessionManager()
}

export function getContainerMountSpecs(options?: ContainerMountPlanOptions): ContainerMountSpec[] {
  return buildContainerMountSpecs(options)
}

export function checkDockerWorkspace(options: DockerWorkspaceCheckOptions): Promise<DockerWorkspaceCheckResult> {
  return checkDockerWorkspaceOnTarget(options)
}

export async function listSessions(options?: {
  limit?: number
  cursor?: string
  userId?: string
  hostStateDir?: string
  executionTarget?: DockerExecutionTarget
  workspaceRoot?: string
}): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> {
  if (options?.executionTarget !== undefined) validateOptionalExecutionTarget(options.executionTarget)
  return listContainerOrHostSessions(options)
}

export async function getSessionMessages(options: {
  sessionId: string
  userId?: string
  before?: string
  limitTurns?: number
  hostStateDir?: string
  executionTarget?: DockerExecutionTarget
  workspaceRoot?: string
}): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }> {
  if (options?.executionTarget !== undefined) validateOptionalExecutionTarget(options.executionTarget)
  return getContainerOrHostSessionMessages(options)
}

export async function hasPersistedSession(options: {
  sessionId: string
  userId?: string
  hostStateDir?: string
  executionTarget?: DockerExecutionTarget
  workspaceRoot?: string
}): Promise<boolean> {
  if (options?.executionTarget !== undefined) validateOptionalExecutionTarget(options.executionTarget)
  return hasContainerOrHostPersistedSession(options)
}

export async function deletePersistedSession(options: {
  sessionId: string
  userId?: string
  executionTarget?: DockerExecutionTarget
  workspaceRoot?: string
}): Promise<boolean> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'options with sessionId are required')
  }
  const dockerTarget = validateOptionalExecutionTarget(options.executionTarget)
  if (dockerTarget) {
    return deleteContainerPersistedSession({
      sessionId: options.sessionId,
      userId: options.userId,
      executionTarget: dockerTarget,
      workspaceRoot: options.workspaceRoot,
    })
  }
  return deletePersistedSessionState(options)
}

export async function listSkills(options: {
  skillsDirs: string[]
  signal?: AbortSignal
  executionTarget?: DockerExecutionTarget
}): Promise<SkillsStatus> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return scanSkillCatalog(options)
  }
  const dockerTarget = validateOptionalExecutionTarget(options.executionTarget)
  if (dockerTarget) {
    return listContainerSkills({
      skillsDirs: options.skillsDirs,
      signal: options.signal,
      executionTarget: dockerTarget,
    })
  }
  return scanSkillCatalog(options)
}
