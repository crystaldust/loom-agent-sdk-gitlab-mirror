import { AppServerV1 } from '@loom/host-protocol'
import type { RunnerDaemonAdapter } from './daemonSupervisor.js'
import { DirectoryRunnerError } from './directoryErrors.js'

export const INTEGRATION_DELEGATION_POLICY_CAPABILITY = 'integration-delegation-policy-v1'

export async function daemonSupportsIntegrationDelegationPolicy(daemon: RunnerDaemonAdapter): Promise<boolean> {
  return (await daemon.getCapabilities?.() ?? []).includes(INTEGRATION_DELEGATION_POLICY_CAPABILITY)
}

export async function requireIntegrationDelegationPolicy(
  requested: boolean | undefined,
  supports: () => Promise<boolean>,
): Promise<void> {
  if (requested !== undefined && !await supports()) {
    throw new DirectoryRunnerError('delegation_policy_unsupported', 'Integration delegation policy is unavailable; upgrade the Runner and daemon before requesting an explicit policy')
  }
}

/** Never replace a daemon acknowledgement with the host's requested value. */
export function parseDelegationThreadStart(
  response: unknown,
  requested: boolean | undefined,
): AppServerV1.ThreadStartResult {
  const result = AppServerV1.ThreadStartResultSchema.parse(response)
  const policy = result.integrationDelegationPolicy
  if ((requested !== undefined && !policy) || (policy && policy.requested !== requested) ||
    (requested === false && policy?.effective)) {
    throw new DirectoryRunnerError('delegation_policy_unconfirmed', 'Daemon did not confirm the requested integration delegation policy; upgrade the execution kernel')
  }
  return result
}

/** Cleanup requires a successful creation response confirming this request's thread identity. */
export async function startDelegationThread(
  daemon: RunnerDaemonAdapter,
  params: AppServerV1.ThreadStartParams,
): Promise<AppServerV1.ThreadStartResult> {
  await requireIntegrationDelegationPolicy(params.integrationSubsessionDelegation, () => daemonSupportsIntegrationDelegationPolicy(daemon))
  // Rejection (including thread_exists or a lost ACK) proves no ownership of the requested ID.
  const response = await daemon.request(
    AppServerV1.APP_SERVER_METHODS.threadStart, params, 30_000,
  )
  const returnedId = AppServerV1.ThreadStartResultSchema.shape.threadId.parse(
    response && typeof response === 'object' && !Array.isArray(response) && 'threadId' in response
      ? response.threadId : undefined,
  )
  if (params.threadId !== undefined && returnedId !== params.threadId) {
    throw new DirectoryRunnerError('thread_start_mismatch', 'Daemon returned a different thread identity; refusing to attach or stop it')
  }
  try {
    return parseDelegationThreadStart(response, params.integrationSubsessionDelegation)
  } catch (error) {
    if (params.threadId && returnedId === params.threadId) {
      await daemon.request(AppServerV1.APP_SERVER_METHODS.threadStop, { threadId: returnedId }, 5_000).catch(() => {})
    }
    throw error
  }
}
