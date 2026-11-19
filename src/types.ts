export type AgentErrorCode =
  | 'invalid_config'
  | 'runtime_unavailable'
  | 'protocol_mismatch'
  | 'domain_knowledge_unavailable'
  | 'skills_unavailable'
  | 'session_busy'
  | 'session_closed'
  | 'session_not_found'
  | 'session_recovery_failed'
  | 'session_persistence_failed'
  | 'model_auth_error'
  | 'model_rate_limited'
  | 'model_timeout'
  | 'model_request_error'
  | 'stream_interrupted'
  | 'tool_execution_error'
  | 'invalid_result_submission'
  | 'runtime_crashed'

export type SessionPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'

export interface SessionPersistenceState {
  mode: SessionPersistenceMode
  restored: boolean
  restoredMessageCount: number
}

export type SessionPermissionMode = 'default' | 'bypassPermissions'

export interface ModelConfig {
  protocol: 'anthropic-messages'
  baseUrl: string
  model: string
  apiKey: string
  maxContextTokens: number
  maxOutputTokens: number
  requestTimeoutMs?: number
}

export interface SessionOptions {
  workspaceRoot: string
  outputDir?: string
  model: ModelConfig
  instructions?: string
  domainKnowledgeDir?: string
  skillsDirs?: string[]
  sessionId?: string
  userId?: string
  persistence?: SessionPersistenceMode
  permissionMode?: SessionPermissionMode
  onEvent: (event: AgentEvent) => void
}

export interface SkillInvocationInput {
  name: string
  args?: string
}

export interface RunInput {
  text: string
  skill?: string | SkillInvocationInput
}

export interface AgentSession {
  readonly sessionId: string

  send(input: RunInput): Promise<{ runId: string }>
  run(input: RunInput): Promise<RunResult>
  getState(): SessionState
  respond(input: InteractionResponse): Promise<ResponseReceipt>
  cancel(): Promise<{ confirmed: boolean }>
  dispose(): Promise<void>
}

export interface QuestionOption {
  label: string
  description?: string
}

export interface QuestionItem {
  id: string
  header?: string
  question: string
  options?: QuestionOption[]
  multiSelect?: boolean
}

export type PendingInteraction =
  | {
      interactionId: string
      runId: string
      kind: 'question'
      questions: QuestionItem[]
    }
  | {
      interactionId: string
      runId: string
      kind: 'approval'
      toolName: string
      toolUseId: string
      input: Record<string, unknown>
      reason?: string
    }

export type InteractionResponse =
  | {
      interactionId: string
      kind: 'question'
      answers: Record<string, string | string[]>
    }
  | {
      interactionId: string
      kind: 'approval'
      decision: 'allow' | 'deny'
      reason?: string
    }

export interface ResponseReceipt {
  interactionId: string
  status: 'applied' | 'duplicate' | 'expired' | 'not_found'
}

export interface EventBase {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  runId?: string
  timestamp: number
}

export type RunStatus =
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface DomainKnowledgeStatus {
  directory: string
  status: 'loaded' | 'empty' | 'error'
  entryFiles: string[]
  totalMarkdownFiles: number
  truncated: boolean
  errorMessage?: string
}

export type SkillWarningCode =
  | 'duplicate_skill'
  | 'invalid_skill'
  | 'unsupported_frontmatter'
  | 'inline_shell_disabled'
  | 'truncated'

export interface SkillWarning {
  code: SkillWarningCode
  message: string
  skillName?: string
  path?: string
}

export interface SkillSummary {
  name: string
  description: string
  sourceDir: string
  skillDir: string
  skillFile: string
  userInvocable: boolean
  disableModelInvocation: boolean
  whenToUse?: string
  argumentHint?: string
  version?: string
}

export interface SkillsStatus {
  directories: string[]
  status: 'loaded' | 'empty' | 'error'
  skills: SkillSummary[]
  totalSkills: number
  truncated: boolean
  warnings: SkillWarning[]
  errorMessage?: string
}

export interface InvokedSkillRef {
  name: string
  skillDir: string
  skillFile: string
  trigger: 'model' | 'explicit'
}

export interface ArtifactFileRef {
  path: string
  name: string
  mimeType?: string
}

export interface RunResult {
  runId: string
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
  text: string
  data?: unknown
  files: ArtifactFileRef[]
  referenceFiles: string[]
  invokedSkills: InvokedSkillRef[]
  error?: {
    code: AgentErrorCode
    message: string
  }
}

export type AgentEvent =
  | (EventBase & {
      type: 'session.state'
      state: 'ready' | 'closed' | 'unavailable'
      error?: { code: AgentErrorCode; message: string }
    })
  | (EventBase & {
      type: 'run.state'
      runId: string
      status: 'started' | 'waiting_input' | 'waiting_approval' | 'cancelling'
      userMessage?: { messageId: string; text: string }
    })
  | (EventBase & {
      type: 'run.completed'
      runId: string
      result: RunResult
    })
  | (EventBase & {
      type: 'message.delta'
      runId: string
      messageId: string
      delta: string
    })
  | (EventBase & {
      type: 'message.completed'
      runId: string
      messageId: string
      text: string
    })
  | (EventBase & {
      type: 'tool.started'
      runId: string
      toolUseId: string
      toolName: string
      input: Record<string, unknown>
    })
  | (EventBase & {
      type: 'tool.progress'
      runId: string
      toolUseId: string
      toolName: string
      outputDelta: string
    })
  | (EventBase & {
      type: 'tool.completed'
      runId: string
      toolUseId: string
      toolName: string
      isError: boolean
      outputPreview: string
    })
  | (EventBase & {
      type: 'interaction.requested'
      runId: string
      interaction: PendingInteraction
    })
  | (EventBase & {
      type: 'interaction.resolved'
      runId: string
      interactionId: string
      resolution: 'responded' | 'cancelled'
      reason?: string
    })
  | (EventBase & {
      type: 'context.domain_knowledge'
      runId: string
      knowledge: DomainKnowledgeStatus
    })
  | (EventBase & {
      type: 'context.skills'
      runId: string
      skills: SkillsStatus
    })
  | (EventBase & {
      type: 'context.compaction'
      runId: string
      compacting: boolean
    })
  | (EventBase & {
      type: 'usage.updated'
      runId: string
      inputTokens: number
      outputTokens: number
      estimatedContextTokens: number
      maxContextTokens: number
    })
  | (EventBase & {
      type: 'diagnostic'
      level: 'info' | 'warn' | 'error'
      code?: AgentErrorCode
      message: string
    })

export interface SessionState {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  lifecycle: 'ready' | 'closed' | 'unavailable'
  permissionMode: SessionPermissionMode
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
    userMessage?: { messageId: string; text: string }
    assistantMessages: Array<{ messageId: string; text: string }>
    activeTools: Array<{
      toolUseId: string
      toolName: string
      input: Record<string, unknown>
      progressPreview: string
    }>
    pendingInteraction?: PendingInteraction
    pendingInteractions: PendingInteraction[]
    invokedSkills: InvokedSkillRef[]
    compacting: boolean
  } | null
  persistence: SessionPersistenceState
  domainKnowledge?: DomainKnowledgeStatus
  skills?: SkillsStatus
  lastResult?: RunResult
}

export type HistoryRunStatus = 'pending' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface PersistedSessionSummary {
  sessionId: string
  workspaceRoot: string
  createdAt: number
  updatedAt: number
}

export interface PersistedMessage {
  messageId: string
  role: 'user' | 'assistant'
  text: string
  timestamp: number
}

export interface PersistedTurn {
  runId: string
  status: HistoryRunStatus
  messages: PersistedMessage[]
}

export interface ResumeAgentSessionOptions extends Omit<SessionOptions, 'persistence' | 'sessionId'> {
  sessionId: string
  historyLimitTurns?: number
}

export interface ResumedAgentSession {
  session: AgentSession
  turns: PersistedTurn[]
  nextCursor: string | null
}

export interface AgentSessionManager {
  replaceSession(options: SessionOptions): Promise<AgentSession>
  resumeSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession>
  getSession(): AgentSession | undefined
  closeSession(): Promise<void>
  dispose(): Promise<void>
}
