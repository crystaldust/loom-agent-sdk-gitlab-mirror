import { runConfiguredSubsession } from '../../tools/AdeSubsessionTool/configuredSubsession.js'
import type { AcpSocketFactory } from '../../tools/AdeSubsessionTool/acpClient.js'
import type { InitializeGuard, InitializeGuardDiagnostics } from '../../tools/AdeSubsessionTool/types.js'
import { getInitialSettings } from '../../utils/settings/settings.js'
import { resolveIntegrationDelegationPolicy } from './delegationPolicy.js'
import {
  ADE_INTEGRATION_CAPABILITIES_KEY,
  buildIntegrationPromptPayload,
  parseAdeIntegrationCapabilities,
} from './protocol.js'
import type {
  AdeSubsessionErrorCode,
  AdeTurnResult,
  IntegrationToolInput,
  RemoteIntegrationInvoker,
  SubsessionActivity,
  SubsessionEnv,
} from './types.js'

type ActiveChild = {
  controller: AbortController
  done: Promise<AdeTurnResult>
}

type InvokeOptions = {
  signal: AbortSignal
  onActivity?: (activity: SubsessionActivity) => void
}

// adeworker dc2afca: react_agent/agent_engine.py 的单 Agent create_subagent 不传
// loaded_mcp_tools.subagents，多 Agent create_subagents 才传；服务端补齐后移除此排除项。
const NON_DELEGATABLE_INTEGRATIONS = new Set(['teambition-subagent'])

export class IntegrationSubsessionInvocationError extends Error {
  constructor(
    public readonly code: AdeSubsessionErrorCode | 'outcome_unknown',
    public readonly retryable: boolean,
    public readonly requestId: string,
    public readonly userSessionId?: string,
  ) {
    super(code === 'outcome_unknown'
      ? `integration outcome unknown (requestId=${requestId}, sessionId=${userSessionId ?? 'unknown'}). Do not resubmit; verify the original operation before retrying.`
      : `integration invocation failed: ${code} (requestId=${requestId})`)
    this.name = 'IntegrationSubsessionInvocationError'
  }
}

/**
 * 业务 IntegrationTool 的逐次 child 所有者。目录控制面与本类分离：禁用只拒绝新调用，
 * 已派发 child 保留独立连接直到自然结束或 runtime dispose。
 */
export class IntegrationSubsessionInvoker implements RemoteIntegrationInvoker {
  private accepting = true
  private disposed = false
  private disposePromise: Promise<void> | undefined
  private readonly active = new Set<ActiveChild>()
  private readonly idleWaiters = new Set<() => void>()

  constructor(private readonly options: {
    environment: SubsessionEnv
    socketFactory?: AcpSocketFactory
    integrationSubsessionDelegation?: boolean
  }) {}

  disable(): void {
    this.accepting = false
  }

  invoke(
    capabilityName: string,
    requestId: string,
    input: IntegrationToolInput,
    options: InvokeOptions,
  ): Promise<AdeTurnResult> {
    if (this.disposed) return Promise.reject(new Error('integration invoker disposed'))
    if (!this.accepting) return Promise.reject(new Error('integration invoker disabled'))

    const controller = new AbortController()
    const abortFromCaller = () => controller.abort()
    options.signal.addEventListener('abort', abortFromCaller, { once: true })
    if (options.signal.aborted) controller.abort()

    const child: ActiveChild = {
      controller,
      done: Promise.resolve({ content: '', truncated: false }),
    }
    this.active.add(child)
    child.done = this.invokeChild(
      capabilityName,
      requestId,
      input,
      controller.signal,
      options.onActivity,
    ).finally(() => {
      options.signal.removeEventListener('abort', abortFromCaller)
      this.active.delete(child)
      this.resolveIdleWaiters()
    })
    return child.done
  }

  waitForIdle(): Promise<void> {
    if (this.active.size === 0) return Promise.resolve()
    return new Promise(resolve => this.idleWaiters.add(resolve))
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.accepting = false
    this.disposed = true
    this.disposePromise = this.disposeActiveChildren()
    return this.disposePromise
  }

  private async disposeActiveChildren(): Promise<void> {
    for (const child of this.active) child.controller.abort()
    await Promise.all([...this.active].map(child => child.done.catch(() => {})))
  }

  private resolveIdleWaiters(): void {
    if (this.active.size > 0) return
    for (const resolve of this.idleWaiters) resolve()
    this.idleWaiters.clear()
  }

  private async invokeChild(
    capabilityName: string,
    requestId: string,
    input: IntegrationToolInput,
    signal: AbortSignal,
    onActivity: ((activity: SubsessionActivity) => void) | undefined,
  ): Promise<AdeTurnResult> {
    const payload = buildIntegrationPromptPayload(capabilityName, requestId, input)
    const { result, meta } = await runConfiguredSubsession(
      {
        prompt: payload.prompt,
        title: `Integration: ${capabilityName}`,
        process_mode: 'default',
      },
      signal,
      {
        environment: this.options.environment,
        socketFactory: this.options.socketFactory,
        onActivity,
        promptMeta: payload.promptMeta,
        delegatedPrompt: payload.delegatedPrompt,
        delegatedSubagent: resolveIntegrationDelegationPolicy(
          getInitialSettings().integrationSubsessionDelegation,
          this.options.integrationSubsessionDelegation,
        ).effective
          && !NON_DELEGATABLE_INTEGRATIONS.has(capabilityName)
          ? capabilityName
          : undefined,
        initializeGuard: capabilityGuard(capabilityName),
        deleteOnClose: true,
        caller: 'integration_subsession',
      },
    )
    if (result.error) {
      const outcomeUnknown = meta.failureStage === 'prompt'
        && (result.error.code === 'timeout' || result.error.code === 'unavailable')
      throw new IntegrationSubsessionInvocationError(
        outcomeUnknown ? 'outcome_unknown' : result.error.code,
        outcomeUnknown ? false : result.error.retryable,
        requestId,
        result.user_session_id,
      )
    }
    return {
      content: result.content,
      truncated: result.truncated,
      ...(result.stop_reason ? { stopReason: result.stop_reason } : {}),
    }
  }
}

function capabilityGuard(name: string): InitializeGuard {
  return response => {
    const agentCapabilities = asRecord(asRecord(response)?.agentCapabilities)
    if (!agentCapabilities) {
      return {
        ok: false,
        code: 'protocol_error',
        message: 'child initialize missing agentCapabilities',
      }
    }
    if (!Object.prototype.hasOwnProperty.call(agentCapabilities, ADE_INTEGRATION_CAPABILITIES_KEY)) {
      return {
        ok: false,
        code: 'unavailable',
        message: `integration capability is no longer available: ${name}`,
      }
    }
    if (!Array.isArray(agentCapabilities[ADE_INTEGRATION_CAPABILITIES_KEY])) {
      return {
        ok: false,
        code: 'protocol_error',
        message: 'child integration capability catalog must be an array',
      }
    }
    const parsed = parseAdeIntegrationCapabilities(agentCapabilities)
    const targetPresent = parsed.capabilities.some(capability => capability.name === name)
    const diagnostics: InitializeGuardDiagnostics = {
      validCount: parsed.capabilities.length,
      droppedCount: parsed.droppedItems,
      droppedIssues: parsed.droppedIssues ?? [],
      targetPresent,
    }
    if (parsed.rejectedReason) {
      return {
        ok: false,
        code: 'protocol_error',
        message: `child capability catalog rejected: ${parsed.rejectedReason}`,
        diagnostics,
      }
    }
    return targetPresent
      ? { ok: true, diagnostics }
      : {
          ok: false,
          code: 'unavailable',
          message: `integration capability is no longer available: ${name}`,
          diagnostics,
        }
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
