import type { AppServerV1 } from '@loom/host-protocol'

/** A session can restrict delegation, but cannot enable it against the execution kernel. */
export function resolveIntegrationDelegationPolicy(
  kernelSetting: boolean | undefined,
  requested: boolean | undefined,
): AppServerV1.IntegrationDelegationPolicy {
  return {
    policyVersion: 1,
    ...(requested === undefined ? {} : { requested }),
    effective: kernelSetting !== false && requested !== false,
    source: kernelSetting === false ? 'kernel_setting'
      : requested !== undefined ? 'session_policy'
        : kernelSetting !== undefined ? 'kernel_setting' : 'default',
  }
}
