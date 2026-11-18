import { z } from "zod"

export const ADE_INTEGRATION_SUBSESSION_KEY = "_aicoda.tech/integrationSubsession"

const CapabilitiesSchema = z.object({
  [ADE_INTEGRATION_SUBSESSION_KEY]: z.object({
    delegationPolicyVersion: z.literal(1),
  }).optional(),
})

export type IntegrationSubsessionCapabilitiesResult =
  | { status: "supported"; delegationPolicyVersion: 1 }
  | { status: "unsupported" }
  | { status: "invalid"; reason: string }

/** 版本 1 承诺委派根不自动添加 GP，且保留目标 Agent 的权限与公共约束。 */
export function parseAdeIntegrationSubsessionCapabilities(value: unknown): IntegrationSubsessionCapabilitiesResult {
  const parsed = CapabilitiesSchema.safeParse(value)
  if (!parsed.success) {
    return {
      status: "invalid",
      reason: parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    }
  }
  return parsed.data[ADE_INTEGRATION_SUBSESSION_KEY]
    ? { status: "supported", delegationPolicyVersion: 1 }
    : { status: "unsupported" }
}
