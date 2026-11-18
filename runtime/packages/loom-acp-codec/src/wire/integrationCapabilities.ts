export const ADE_INTEGRATION_CAPABILITIES_KEY = "_aicoda.tech/integrationCapabilities"

export type { IntegrationToolInput } from "./schemas"

export type IntegrationCapability = {
  name: string
  summary: string
  description: string
}

export type IntegrationCapabilityIssueReason =
  | "not_object"
  | "invalid_name_type"
  | "invalid_name"
  | "invalid_summary_type"
  | "empty_summary"
  | "summary_too_long"
  | "invalid_description_type"
  | "empty_description"
  | "description_too_large"

export type IntegrationCapabilityIssue = {
  index: number
  name: string | null
  reason: IntegrationCapabilityIssueReason
}

export type IntegrationCapabilitiesParseResult = {
  capabilities: readonly IntegrationCapability[]
  droppedItems: number
  droppedIssues?: readonly IntegrationCapabilityIssue[]
  rejectedReason?: "too_many" | "too_large" | "duplicate_name"
}

const MAX_CAPABILITIES = 100
const MAX_DESCRIPTION_BYTES = 8 * 1024
const MAX_CATALOG_BYTES = 256 * 1024
const MAX_SUMMARY_CHARACTERS = 30
const NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength

const normalizeSummary = (value: string): string =>
  value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()

const normalizeDescription = (value: string): string => value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseCapability(
  value: unknown,
  index: number,
): { ok: true; capability: IntegrationCapability } | { ok: false; issue: IntegrationCapabilityIssue } {
  if (!isRecord(value)) return { ok: false, issue: { index, name: null, reason: "not_object" } }
  const { name, summary: rawSummary, description: rawDescription } = value
  if (typeof name !== "string") return { ok: false, issue: { index, name: null, reason: "invalid_name_type" } }
  if (!NAME_RE.test(name)) return { ok: false, issue: { index, name, reason: "invalid_name" } }
  if (typeof rawSummary !== "string") return { ok: false, issue: { index, name, reason: "invalid_summary_type" } }

  const summary = normalizeSummary(rawSummary)
  if (summary.length === 0) return { ok: false, issue: { index, name, reason: "empty_summary" } }
  if (Array.from(summary).length > MAX_SUMMARY_CHARACTERS) {
    return { ok: false, issue: { index, name, reason: "summary_too_long" } }
  }
  if (typeof rawDescription !== "string") {
    return { ok: false, issue: { index, name, reason: "invalid_description_type" } }
  }
  const description = normalizeDescription(rawDescription)
  if (description.length === 0) return { ok: false, issue: { index, name, reason: "empty_description" } }
  if (utf8Length(description) > MAX_DESCRIPTION_BYTES) {
    return { ok: false, issue: { index, name, reason: "description_too_large" } }
  }
  return { ok: true, capability: { name, summary, description } }
}

function catalogUtf8Length(capabilities: unknown[]): number | undefined {
  try {
    return utf8Length(JSON.stringify(capabilities))
  } catch {
    return undefined
  }
}

function hasDuplicateCapabilityName(capabilities: readonly unknown[]): boolean {
  const names = new Set<string>()
  for (const capability of capabilities) {
    if (!isRecord(capability) || typeof capability.name !== "string" || !NAME_RE.test(capability.name)) continue
    if (names.has(capability.name)) return true
    names.add(capability.name)
  }
  return false
}

/**
 * 解析 ade-current initialize 响应中会话级远端集成能力清单。
 *
 * 单项畸形时保留其余合法项；目录级上限或重复路由名则拒绝整份清单，避免不确定路由。
 */
export function parseAdeIntegrationCapabilities(
  agentCapabilities: Record<string, unknown>,
): IntegrationCapabilitiesParseResult {
  const rawCapabilities = agentCapabilities[ADE_INTEGRATION_CAPABILITIES_KEY]
  if (!Array.isArray(rawCapabilities) || rawCapabilities.length === 0) {
    return { capabilities: [], droppedItems: 0 }
  }
  if (rawCapabilities.length > MAX_CAPABILITIES) {
    return { capabilities: [], droppedItems: 0, rejectedReason: "too_many" }
  }
  const catalogBytes = catalogUtf8Length(rawCapabilities)
  if (catalogBytes === undefined || catalogBytes > MAX_CATALOG_BYTES) {
    return { capabilities: [], droppedItems: 0, rejectedReason: "too_large" }
  }
  const capabilities: IntegrationCapability[] = []
  const droppedIssues: IntegrationCapabilityIssue[] = []
  for (const [index, rawCapability] of rawCapabilities.entries()) {
    const parsed = parseCapability(rawCapability, index)
    if (parsed.ok) capabilities.push(parsed.capability)
    else droppedIssues.push(parsed.issue)
  }
  if (hasDuplicateCapabilityName(rawCapabilities)) {
    return {
      capabilities: [],
      droppedItems: droppedIssues.length,
      ...(droppedIssues.length > 0 ? { droppedIssues } : {}),
      rejectedReason: "duplicate_name",
    }
  }
  return {
    capabilities,
    droppedItems: droppedIssues.length,
    ...(droppedIssues.length > 0 ? { droppedIssues } : {}),
  }
}
