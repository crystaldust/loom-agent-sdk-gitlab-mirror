import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { getDisplayPath } from '../../utils/file.js'
import { truncate } from '../../utils/format.js'

export function userFacingName(): string {
  return 'Search'
}

export function renderToolUseMessage(
  { pattern, path }: Partial<{ pattern: string; path: string }>,
  { verbose }: { verbose: boolean },
): string | null {
  if (!pattern) return null
  if (!path) return `pattern: "${pattern}"`
  return `pattern: "${pattern}", path: "${verbose ? path : getDisplayPath(path)}"`
}

export function renderToolUseErrorMessage(): null {
  return null
}

export function renderToolResultMessage(): null {
  return null
}

export function getToolUseSummary(
  input: Partial<{ pattern: string; path: string }> | undefined,
): string | null {
  if (!input?.pattern) return null
  return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
}
