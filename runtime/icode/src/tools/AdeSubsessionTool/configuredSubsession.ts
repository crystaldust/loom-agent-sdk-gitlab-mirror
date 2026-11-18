import { sanitizeErrorText } from '@loom/host-protocol'
import { logInfo } from '../../sessionLogger.js'
import { shouldCapturePayloadFor, traceIdHeaderValue } from '../../utils/traceableHttp.js'
import { ADE_SUBSESSION_TOOL_NAME } from './constants.js'
import { readSubsessionEnv } from './env.js'
import { httpCreateSession } from './httpCreate.js'
import {
  runAcpSubsession,
  buildConnectUrl,
  type AcpSocketFactory,
  type SubsessionActivity,
  type SubsessionInitializeObservation,
} from './acpClient.js'
import { prodSocketFactory } from './socketFactory.js'
import type { AdeSubsessionResult, InitializeGuard, SubsessionEnv, SubsessionRunMeta } from './types.js'

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000
const DEFAULT_IDLE_TIMEOUT_MS = 90_000
const DEFAULT_ABSOLUTE_TIMEOUT_MS = 600_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000
let CONNECT_TIMEOUT_MS = DEFAULT_CONNECT_TIMEOUT_MS
let IDLE_TIMEOUT_MS = DEFAULT_IDLE_TIMEOUT_MS
let ABSOLUTE_TIMEOUT_MS = DEFAULT_ABSOLUTE_TIMEOUT_MS
let socketFactory: AcpSocketFactory = prodSocketFactory
const BUDGET_CHARS = 16_000

/** 未触达 ACP 帧交互的 early-return 路径（env/前置校验失败）：meta 计数恒零 */
const ZERO_META: SubsessionRunMeta = { updateFrames: 0, unknownUpdates: 0, activityDropped: 0, foreignFrames: 0, idleResets: 0, heartbeatsSent: 0 }

export type ConfiguredSubsessionOptions = {
  environment?: SubsessionEnv
  socketFactory?: AcpSocketFactory
  onActivity?: (activity: SubsessionActivity) => void
  extraPromptBlocks?: unknown[]
  promptMeta?: Record<string, unknown>
  delegatedSubagent?: string
  delegatedPrompt?: string
  initializeGuard?: InitializeGuard
  deleteOnClose?: boolean
  caller?: string
}

/** 端到端 trace 关联 id：UUID v4 去横线（32 位小写 hex，企业 trace 规范统一格式，2026-07-10 定）。 */
export function buildTraceId(): string {
  return crypto.randomUUID().replace(/-/g, '')
}

/** 测试注入钩子（默认生产工厂）。 */
export function __setSocketFactoryForTest(f: AcpSocketFactory | null): void {
  socketFactory = f ?? prodSocketFactory
}

/** 测试注入钩子：统一覆盖 connect/idle/absolute 三超时为小值（生产恒常量）。 */
export function __setTimeoutMsForTest(ms: number | null): void {
  CONNECT_TIMEOUT_MS = ms ?? DEFAULT_CONNECT_TIMEOUT_MS
  IDLE_TIMEOUT_MS = ms ?? DEFAULT_IDLE_TIMEOUT_MS
  ABSOLUTE_TIMEOUT_MS = ms ?? DEFAULT_ABSOLUTE_TIMEOUT_MS
}

/** 测试注入缝：teardown 事件断言走捕获而非真实落盘。 */
let subsessionLogOverride: typeof logInfo | null = null
export function __setTeardownLogForTest(f: typeof logInfo | null): void {
  subsessionLogOverride = f
}

const MAX_INITIALIZE_PREVIEW_CHARS = 16_384
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return ''
  }
}

function serializeForDiagnostic(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '[unserializable]'
  }
}

function buildInitializePreview(rawResponse: string, maxBytes: number): { text: string; truncated: boolean } {
  const sanitized = sanitizeErrorText(rawResponse, MAX_INITIALIZE_PREVIEW_CHARS)
  const bytes = textEncoder.encode(sanitized)
  if (bytes.byteLength <= maxBytes) {
    return {
      text: sanitized,
      truncated: rawResponse.length > MAX_INITIALIZE_PREVIEW_CHARS,
    }
  }

  let end = maxBytes
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
  return { text: textDecoder.decode(bytes.subarray(0, end)), truncated: true }
}

export async function runConfiguredSubsession(
  input: { prompt: string; title?: string; process_mode?: string },
  signal: AbortSignal,
  options: ConfiguredSubsessionOptions = {},
): Promise<{ result: AdeSubsessionResult; meta: SubsessionRunMeta }> {
  const envResult = options.environment
    ? { ok: true as const, env: options.environment }
    : readSubsessionEnv()
  if (!envResult.ok) {
    return {
      result: {
        content: '',
        truncated: false,
        error: { code: 'unavailable', message: envResult.message, retryable: false },
      },
      meta: { ...ZERO_META },
    }
  }
  return runWithResolvedEnvironment(input, signal, envResult.env, options)
}

async function runWithResolvedEnvironment(
  input: { prompt: string; title?: string; process_mode?: string },
  signal: AbortSignal,
  env: SubsessionEnv,
  options: ConfiguredSubsessionOptions,
): Promise<{ result: AdeSubsessionResult; meta: SubsessionRunMeta }> {
  const traceId = buildTraceId()
  // X-Trace-Id 的显式业务注入也必须服从统一紧急关闭开关；ACP `_meta.traceId` 保持原协议语义。
  const transportTraceId = traceIdHeaderValue(traceId)
  const failMeta: SubsessionRunMeta = { ...ZERO_META, traceId }
  const processMode = input.process_mode ?? 'default'
  let externalSessionId: string | undefined
  const logSink = subsessionLogOverride ?? logInfo
  const capture = shouldCapturePayloadFor(endpointHost(env.endpoint))

  const logInitialize = (observation: SubsessionInitializeObservation): void => {
    try {
      // summary/off 只记结构化字段，不序列化外部响应正文；debug 预览严格按 UTF-8 bytes 限额。
      const rawResponse = capture?.policy === 'debug'
        ? serializeForDiagnostic(observation.response)
        : undefined
      const responsePreview = rawResponse === undefined
        ? undefined
        : buildInitializePreview(rawResponse, Math.min(capture.maxBytes, MAX_INITIALIZE_PREVIEW_CHARS))
      const guardDiagnostics = observation.guardDiagnostics
      const droppedIssues = (guardDiagnostics?.droppedIssues ?? []).slice(0, 100).map(issue => ({
        index: issue.index,
        name: issue.name === null ? null : sanitizeErrorText(issue.name, 80),
        reason: sanitizeErrorText(issue.reason, 80),
      }))
      logSink('subsession_initialize', {
        tool: options.caller ?? ADE_SUBSESSION_TOOL_NAME,
        trace: traceId,
        userSessionId: observation.sessionId,
        protocolVersion:
          typeof observation.protocolVersion === 'number' ? observation.protocolVersion : null,
        protocolVersionType: typeof observation.protocolVersion,
        dialect: observation.dialect,
        outcome: observation.outcome,
        delegation: observation.delegation,
        delegationError: observation.delegationError
          ? sanitizeErrorText(observation.delegationError, 512)
          : null,
        errorCode: observation.errorCode ?? null,
        errorReason: observation.errorReason
          ? sanitizeErrorText(observation.errorReason, 512)
          : null,
        validCount: guardDiagnostics?.validCount ?? null,
        droppedCount: guardDiagnostics?.droppedCount ?? null,
        droppedIssues,
        targetPresent: guardDiagnostics?.targetPresent ?? null,
        capturePolicy: capture?.policy ?? 'off',
        responseChars: rawResponse?.length ?? null,
        responseTruncated: responsePreview?.truncated ?? false,
        ...(responsePreview !== undefined ? { responsePreview: responsePreview.text } : {}),
      })
    } catch {
      /* 日志副作用 fail-safe：不得改变 initialize 结果 */
    }
  }

  const finish = (
    result: AdeSubsessionResult,
    meta: SubsessionRunMeta,
  ): { result: AdeSubsessionResult; meta: SubsessionRunMeta } => {
    const finalMeta = { ...meta, traceId }
    const teardownFailed = finalMeta.deleteOutcome === 'failed'
      || (!!options.deleteOnClose && finalMeta.closeOutcome === 'failed')
    const failureStage = finalMeta.failureStage
      ?? (!result.error && teardownFailed ? 'teardown' : null)
    try {
      logSink('subsession_teardown', {
        tool: options.caller ?? ADE_SUBSESSION_TOOL_NAME,
        createMode: env.createMode,
        delegation: finalMeta.delegation ?? 'off',
        delegationError: finalMeta.delegationError
          ? sanitizeErrorText(finalMeta.delegationError, 512)
          : null,
        close: finalMeta.closeOutcome ?? null,
        delete: finalMeta.deleteOutcome ?? null,
        cleanupVerification: finalMeta.cleanupVerification ?? 'not_requested',
        userSessionId: result.user_session_id ?? externalSessionId ?? null,
        transportError: result.error?.code ?? null,
        transportErrorDetail: result.error?.message
          ? sanitizeErrorText(result.error.message, 512)
          : null,
        failureStage,
        rpcCode: finalMeta.rpcCode ?? null,
        rpcData: finalMeta.rpcData ?? null,
        rawError: finalMeta.rawError ?? null,
        timeoutPhase: finalMeta.timeoutPhase ?? null,
        updateFrames: finalMeta.updateFrames,
        unknownUpdates: finalMeta.unknownUpdates,
        updateKindCounts: finalMeta.updateKindCounts ?? null,
        trace: traceId,
      })
    } catch {
      /* 日志副作用 fail-safe：不得吞掉已算好的 result */
    }
    return { result, meta: finalMeta }
  }

  if (env.createMode === 'http') {
    // 前置缺失（Bearer / serverUrl / resourceId）是 fail-closed 配置问题 → unavailable（spec §5.5）。
    if (!env.bearer || !env.serverUrl || !env.adeResourceId) {
      return finish(
        { content: '', truncated: false, error: { code: 'unavailable', message: 'http create preconditions missing (bearer/serverUrl/resourceId)', retryable: false } },
        { ...failMeta, failureStage: 'configuration' },
      )
    }
  }

  // http 模式：REST create 先行。create 成功后 connect 失败留下的孤儿会话由服务端生命周期清理。
  if (env.createMode === 'http') {
    const createController = new AbortController()
    const onUpstreamAbort = () => createController.abort()
    signal.addEventListener('abort', onUpstreamAbort, { once: true })
    if (signal.aborted) createController.abort()
    const budgetTimer = setTimeout(() => createController.abort(), CONNECT_TIMEOUT_MS)
    let created: Awaited<ReturnType<typeof httpCreateSession>>
    try {
      created = await httpCreateSession({ env, title: input.title, processMode, signal: createController.signal, traceId: transportTraceId })
    } finally {
      clearTimeout(budgetTimer)
      signal.removeEventListener('abort', onUpstreamAbort)
    }
    if (!created.ok) {
      if (signal.aborted) {
        return finish(
          { content: '', truncated: false, error: { code: 'cancelled', message: 'cancelled', retryable: false } },
          { ...failMeta, failureStage: 'session_create' },
        )
      }
      if (createController.signal.aborted) {
        return finish(
          { content: '', truncated: false, error: { code: 'timeout', message: 'session create timed out', retryable: true } },
          { ...failMeta, failureStage: 'session_create' },
        )
      }
      return finish(
        { content: '', truncated: false, error: { code: 'backend_error', message: created.message, retryable: false } },
        { ...failMeta, failureStage: 'session_create' },
      )
    }
    externalSessionId = created.user_session_id
  }

  const createViaSessionNew = env.createMode === 'acp'
  if (createViaSessionNew && !env.identity.ade_role) {
    return finish(
      { content: '', truncated: false, error: { code: 'unavailable', message: 'acp create preconditions missing (LOOM_ADE_ROLE)', retryable: false } },
      { ...failMeta, failureStage: 'configuration' },
    )
  }

  const { result, meta } = await runAcpSubsession({
    factory: options.socketFactory ?? socketFactory,
    endpoint: buildConnectUrl(env.endpoint, externalSessionId ?? '', env.identity.user_id),
    identity: env.identity,
    prompt: input.prompt,
    title: input.title,
    processMode,
    externalSessionId,
    createViaSessionNew,
    signal,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    absoluteTimeoutMs: ABSOLUTE_TIMEOUT_MS,
    heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
    budgetChars: BUDGET_CHARS,
    onActivity: options.onActivity,
    extraPromptBlocks: options.extraPromptBlocks,
    promptMeta: options.promptMeta,
    delegatedSubagent: options.delegatedSubagent,
    delegatedPrompt: options.delegatedPrompt,
    initializeGuard: options.initializeGuard,
    // 只记录需要 child 能力复验的 IntegrationTool：普通 ade_subsession/知识库子会话不额外放大日志量。
    onInitializeResponse: options.initializeGuard || options.delegatedSubagent ? logInitialize : undefined,
    deleteOnClose: options.deleteOnClose,
    traceId,
    connectHeaders: env.bearer || transportTraceId
      ? {
          ...(env.bearer ? { Authorization: `Bearer ${env.bearer}` } : {}),
          ...(transportTraceId ? { 'X-Trace-Id': transportTraceId } : {}),
        }
      : undefined,
  })
  return finish(result, meta)
}
