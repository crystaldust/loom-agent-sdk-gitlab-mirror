import { TOOL_SUMMARY_MAX_LENGTH } from "../../constants/toolLimits.js"
import { truncate } from "../../utils/format.js"
export function renderToolUseMessage({ query }: Partial<{ query?: string }>): string | null { return query ?? null }
export function renderToolUseProgressMessage(): null { return null }
export function renderToolResultMessage(): null { return null }
export function getToolUseSummary(input: Partial<{ query?: string }> | undefined): string | null { return input?.query ? truncate(input.query, TOOL_SUMMARY_MAX_LENGTH) : null }
