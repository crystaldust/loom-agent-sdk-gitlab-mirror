import { TOOL_SUMMARY_MAX_LENGTH } from "../../constants/toolLimits.js"
import { truncate } from "../../utils/format.js"
export function renderToolUseMessage({ url }: Partial<{ url?: string }>): string | null { return url ?? null }
export function renderToolUseProgressMessage(): null { return null }
export function renderToolResultMessage(): null { return null }
export function getToolUseSummary(input: Partial<{ url?: string }> | undefined): string | null { return input?.url ? truncate(input.url, TOOL_SUMMARY_MAX_LENGTH) : null }
