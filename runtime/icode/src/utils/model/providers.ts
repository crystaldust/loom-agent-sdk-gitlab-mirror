import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../../services/analytics/index.js'
import { isEnvTruthy } from '../envUtils.js'

export type APIProvider = 'firstParty' | 'bedrock' | 'vertex' | 'foundry'

export function getAPIProvider(): APIProvider {
  return isEnvTruthy(process.env.LOOM_USE_BEDROCK)
    ? 'bedrock'
    : isEnvTruthy(process.env.LOOM_USE_VERTEX)
      ? 'vertex'
      : isEnvTruthy(process.env.LOOM_USE_FOUNDRY)
        ? 'foundry'
        : 'firstParty'
}

export function getAPIProviderForStatsig(): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  return getAPIProvider() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

/**
 * Check if LOOM_API_BASE_URL is a first-party upstream cloud API URL.
 * LOOM PATCH: Loom Agent SDK always runs against explicitly configured
 * provider endpoints and never enables upstream first-party cloud paths.
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  return false
}
