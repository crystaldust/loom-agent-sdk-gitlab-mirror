import type { WebToolsOptions } from './webTools.js'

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
  | 'context_length_exceeded'
  | 'content_filtered'
  | 'max_output_tokens_exceeded'
  | 'stream_repetition_detected'
  | 'stream_interrupted'
  | 'tool_execution_error'
  | 'invalid_result_submission'
  | 'runtime_crashed'

export type SessionLifecycle = 'ready' | 'closing' | 'closed' | 'unavailable'

export type SessionPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'

export interface SessionPersistenceState {
  mode: SessionPersistenceMode
  restored: boolean
  restoredMessageCount: number
  locked: boolean
  error?: {
    code: 'session_persistence_failed'
    message: string
  }
}

export type SessionPermissionMode = 'default' | 'bypassPermissions'

export type DomainKnowledgeMode = 'hybrid' | 'strict'

export interface ModelTimeouts {
  responseHeadersMs?: number
  firstContentMs?: number
  streamIdleMs?: number
  retryBudgetMs?: number
}

export interface ModelConfig {
  protocol: 'anthropic-messages'
  baseUrl: string
  model: string
  apiKey: string
  maxContextTokens: number
  maxOutputTokens: number
  /** 为支持 DeepSeek Anthropic 思考协议的端点开启思考，默认关闭。 */
  thinking?: boolean
  inputCapabilities?: { images?: boolean; nativePdf?: boolean }
  requestTimeoutMs?: number
  timeouts?: ModelTimeouts
}

export interface SessionRuntimeTimeouts {
  initializeMs?: number
  threadStartMs?: number
  resumeMs?: number
}

export interface SessionStartupProgress {
  phase: 'spawn' | 'initialize' | 'thread_start' | 'restore' | 'ready'
  status: 'started' | 'slow' | 'completed'
  elapsedMs: number
}

export type RuntimeTimeoutPhase = Exclude<SessionStartupProgress['phase'], 'ready'>
  | 'turn_admission' | 'turn_ack' | 'permission_respond' | 'artifact_verify' | 'web_tool' | 'session_delete'
  | 'thread_stop' | 'turn_interrupt'

export type ContainerNetworkMode = 'host-proxy' | 'direct'

export interface ContainerDirectoryMount {
  hostPath: string
  containerPath: string
  readOnly?: boolean
}

export interface HostExecutionTarget {
  kind: 'host'
}

export interface DockerExecutionTarget {
  kind: 'docker'
  workspaceId?: string
  allowWorkspaceRebind?: boolean
  containerId: string
  mounts: ContainerDirectoryMount[]
  workingDirectory?: string
  bundleMountPath?: string
  hostStateDir?: string
  stateHomeDir?: string
  setupScript?: string
  networkMode?: ContainerNetworkMode
  assumeSandbox?: boolean
  user?: string
  env?: Record<string, string>
  dockerBinary?: string
}

export type ExecutionTarget = HostExecutionTarget | DockerExecutionTarget

export interface DockerWorkspaceCheckOptions {
  executionTarget: DockerExecutionTarget
  workspaceRoot?: string
  outputDir?: string
  signal?: AbortSignal
}

export interface DockerWorkspaceCheckResult {
  containerId: string
  sdkVersion: string
}

export interface ContainerMountSpec {
  source: string
  target: string
  readOnly: boolean
  purpose: 'sdk-bundle' | 'sdk-state'
}

export interface ContainerMountPlanOptions {
  targetArch?: 'x64' | 'arm64'
  bundleMountPath?: string
  hostStateDir?: string
  stateHomeDir?: string
}

export interface ToolExecutionOutcome {
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  cancelled?: boolean
}

export interface RuntimeTimeoutDetails {
  phase: RuntimeTimeoutPhase
  elapsedMs: number
  budgetMs: number
}

export interface SubmittedResultValidationInput {
  runId: string
  data?: unknown
  filesCount: number
  signal: AbortSignal
}

export type SubmittedResultValidationOutcome = { ok: true } | { ok: false; error: string }

export interface SessionOptions {
  workspaceRoot: string
  outputDir?: string
  model: ModelConfig
  instructions?: string
  domainKnowledgeDir?: string
  domainKnowledgeMode?: DomainKnowledgeMode
  skillsDirs?: string[]
  webTools?: WebToolsOptions
  sessionId?: string
  userId?: string
  persistence?: SessionPersistenceMode
  permissionMode?: SessionPermissionMode
  executionTarget?: ExecutionTarget
  runtimeTimeouts?: SessionRuntimeTimeouts
  signal?: AbortSignal
  onStartupProgress?: (progress: SessionStartupProgress) => void
  /** 本机会话的业务校验。Runtime 在 submit_result 返回模型之前等待判定，拒绝结果允许同轮修正。 */
  validateSubmittedResult?: (input: SubmittedResultValidationInput) =>
    SubmittedResultValidationOutcome | Promise<SubmittedResultValidationOutcome>
  onEvent: (event: AgentEvent) => void
}

export interface SkillInvocationInput {
  name: string
  args?: string
}

export interface RunInput {
  text: string
  skill?: string | SkillInvocationInput
  attachments?: readonly AttachmentInput[]
}

export type AttachmentInput =
  | { kind: 'file'; path: string; name?: string }
  | { kind: 'bytes'; bytes: Uint8Array; name: string }

export interface AttachmentDescriptor {
  id: string
  name: string
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'application/pdf'
    | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  size: number
  available?: boolean
}

export interface RunOptions {
  signal?: AbortSignal
}

export interface AgentSession {
  readonly sessionId: string

  send(input: RunInput, options?: RunOptions): Promise<{ runId: string }>
  run(input: RunInput, options?: RunOptions): Promise<RunResult>
  subscribe(listener: (event: AgentEvent) => void): () => void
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
  | 'admitting'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type RunPhase =
  | 'admitting'
  | 'preparing_context'
  | 'waiting_model'
  | 'streaming_text'
  | 'preparing_tool'
  | 'executing_tools'
  | 'compacting'
  | 'retrying_model'
  | 'recovering_output'
  | 'waiting_interaction'
  | 'committing'

export interface RunPhaseDetail {
  toolUseId?: string
  toolName?: string
  inputBytes?: number
  attempt?: number
  maxAttempts?: number
}

export type CompactionPhase = 'started' | 'completed' | 'failed' | 'skipped'
export type CompactionTrigger = 'auto' | 'manual'
export type CompactionReason = 'circuit_breaker_open' | 'not_enough_messages' | 'cancelled'

export interface CompactionUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
}

export interface CompactionSummary {
  phase: Exclude<CompactionPhase, 'started'>
  trigger: CompactionTrigger
  timestamp: number
  preTokens?: number
  postTokens?: number
  ptlTruncatedAttempts?: number
  usage?: CompactionUsage
  reason?: CompactionReason
  error?: {
    code: AgentErrorCode
    message: string
  }
  consecutiveFailures?: number
  circuitBroken?: boolean
}

export type ContextWarningLevel = 'none' | 'approaching' | 'critical'
export type UsageUpdatePhase = 'pre_call' | 'message_stop' | 'post_compact' | 'turn_end'

export interface TokenUsageCounters {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export interface SessionUsageSnapshot {
  run: TokenUsageCounters
  session: TokenUsageCounters
  estimatedContextTokens: number
  maxContextTokens: number
  autoCompactThresholdTokens?: number
  contextWarning: ContextWarningLevel
  updatedAt: number
}

export interface RunRetryState {
  attempt: number
  maxRetries?: number
  retryDelayMs?: number
  errorStatus?: number | null
  errorCode?: AgentErrorCode
  errorCategory?: string
  message: string
  timestamp: number
}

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
  containerPath?: string
}

export interface RunResult {
  runId: string
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
  text: string
  data?: unknown
  files: ArtifactFileRef[]
  referenceFiles: string[]
  invokedSkills: InvokedSkillRef[]
  usage?: SessionUsageSnapshot
  persistenceError?: {
    code: 'session_persistence_failed'
    message: string
  }
  error?: {
    code: AgentErrorCode
    message: string
  }
}

export interface ThinkingBlock {
  blockId: string
  text: string
  completed: boolean
}

export type AgentEvent =
  | (EventBase & {
      type: 'session.state'
      state: SessionLifecycle
      error?: { code: AgentErrorCode; message: string }
    })
  | (EventBase & {
      type: 'session.persistence'
      locked: boolean
      error?: { code: 'session_persistence_failed'; message: string }
    })
  | (EventBase & {
      type: 'run.state'
      runId: string
      status: 'started' | 'running' | 'waiting_input' | 'waiting_approval' | 'cancelling'
      userMessage?: { messageId: string; text: string; attachments?: AttachmentDescriptor[] }
    })
  | (EventBase & {
      type: 'run.phase'
      runId: string
      phase: RunPhase
      detail?: RunPhaseDetail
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
      type: 'message.discarded'
      runId: string
      messageIds: string[]
      reason: 'stream_retry' | 'content_refusal'
    })
  | (EventBase & {
      type: 'thinking.delta'
      runId: string
      blockId: string
      delta: string
    })
  | (EventBase & {
      type: 'thinking.completed'
      runId: string
      blockId: string
      text: string
    })
  | (EventBase & {
      type: 'thinking.discarded'
      runId: string
      blockIds: string[]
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
      execution?: ToolExecutionOutcome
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
      type: 'context.skill_invoked'
      runId: string
      skill: InvokedSkillRef
    })
  | (EventBase & {
      type: 'context.compaction'
      runId: string
      compacting: boolean
      phase: CompactionPhase
      trigger: CompactionTrigger
      preTokens?: number
      postTokens?: number
      ptlTruncatedAttempts?: number
      usage?: CompactionUsage
      reason?: CompactionReason
      error?: { code: AgentErrorCode; message: string }
      consecutiveFailures?: number
      circuitBroken?: boolean
    })
  | (EventBase & {
      type: 'model.retry'
      runId: string
      attempt: number
      maxRetries?: number
      retryDelayMs?: number
      errorStatus?: number | null
      errorCode?: AgentErrorCode
      errorCategory?: string
      message: string
    })
  | (EventBase & {
      type: 'usage.updated'
      runId: string
      inputTokens: number
      outputTokens: number
      cacheReadInputTokens: number
      cacheCreationInputTokens: number
      estimatedContextTokens: number
      maxContextTokens: number
      autoCompactThresholdTokens?: number
      contextWarning: ContextWarningLevel
      phase?: UsageUpdatePhase
      sessionTotals: TokenUsageCounters
    })
  | (EventBase & {
      type: 'diagnostic'
      level: 'info' | 'warn' | 'error'
      code?: AgentErrorCode
      message: string
      details?: Record<string, unknown>
    })

export type AgentEventType = AgentEvent['type']

export interface SessionState {
  sessionId: string
  sessionInstanceId: string
  sequence: number
  lifecycle: SessionLifecycle
  error?: { code: AgentErrorCode; message: string }
  permissionMode: SessionPermissionMode
  activeRun: {
    runId: string
    status: Exclude<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>
    phase: RunPhase
    phaseDetail?: RunPhaseDetail
    userMessage?: { messageId: string; text: string; attachments?: AttachmentDescriptor[] }
    assistantMessages: Array<{ messageId: string; text: string }>
    /** 当前轮次仍可展示的思考块，独立于正文和最终结果。 */
    thinkingBlocks?: ThinkingBlock[]
    activeTools: Array<{
      toolUseId: string
      toolName: string
      input: Record<string, unknown>
      progressPreview: string
    }>
    pendingInteraction?: PendingInteraction
    pendingInteractions: PendingInteraction[]
    referenceFiles: string[]
    invokedSkills: InvokedSkillRef[]
    compacting: boolean
    retry?: RunRetryState
    usage?: SessionUsageSnapshot
  } | null
  persistence: SessionPersistenceState
  usage?: SessionUsageSnapshot
  lastCompaction?: CompactionSummary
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
  attachments?: AttachmentDescriptor[]
  timestamp: number
}

export interface PersistedTurn {
  runId: string
  status: HistoryRunStatus
  messages: PersistedMessage[]
  error?: {
    code: AgentErrorCode
    message: string
  }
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
