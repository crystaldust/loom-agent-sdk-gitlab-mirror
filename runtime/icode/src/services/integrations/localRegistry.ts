import type {
  AdeTurnResult,
  IntegrationCapability,
  IntegrationToolInput,
  SubsessionActivity,
} from './types.js'

export type LocalIntegrationRegistration = IntegrationCapability & {
  invoke(
    requestId: string,
    input: IntegrationToolInput,
    options: {
      signal: AbortSignal
      onActivity?: (activity: SubsessionActivity) => void
    },
  ): Promise<AdeTurnResult>
}

export interface LocalIntegrationCapabilityProvider {
  listCapabilities(): Promise<readonly LocalIntegrationRegistration[]>
}

export const emptyLocalIntegrationCapabilityProvider: LocalIntegrationCapabilityProvider = {
  async listCapabilities() {
    return []
  },
}
