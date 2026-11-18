import { z } from "zod"

export const ADE_SUBAGENT_CAPABILITIES_KEY = "_aicoda.tech/subagentCapabilities"

const CapabilitySchema = z.object({
  name: z.string().min(1).max(256).refine(name => name.trim().length > 0, "name must not be blank"),
})

const AgentCapabilitiesSchema = z.object({
  [ADE_SUBAGENT_CAPABILITIES_KEY]: z.array(CapabilitySchema).max(100).optional(),
})

export type SubagentCapabilitiesParseResult =
  | { status: "unsupported_engine" }
  | { status: "invalid"; reason: string }
  | { status: "available"; names: readonly string[] }

/** 只提取路由依赖的名称；内置子代理允许空摘要，未知描述字段不进入结果。 */
export function parseAdeSubagentCapabilities(agentCapabilities: unknown): SubagentCapabilitiesParseResult {
  const parsed = AgentCapabilitiesSchema.safeParse(agentCapabilities)
  if (!parsed.success) {
    return {
      status: "invalid",
      reason: parsed.error.issues
        .map(issue => `${issue.path.join(".") || "agentCapabilities"}: ${issue.message}`)
        .join("; "),
    }
  }
  const capabilities = parsed.data[ADE_SUBAGENT_CAPABILITIES_KEY]
  if (!capabilities?.length) return { status: "unsupported_engine" }

  const names = capabilities.map(capability => capability.name)
  if (new Set(names).size !== names.length) {
    return { status: "invalid", reason: `${ADE_SUBAGENT_CAPABILITIES_KEY}.name: duplicate name` }
  }
  return { status: "available", names }
}
