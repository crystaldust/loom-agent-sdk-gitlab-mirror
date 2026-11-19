import { getDisplayPath } from '../../utils/file.js'

export function getToolUseSummary(
  input: Partial<{ notebook_path: string }> | undefined,
): string | null {
  if (!input?.notebook_path) return null
  return getDisplayPath(input.notebook_path)
}

export function renderToolUseMessage(
  { notebook_path }: Partial<{ notebook_path: string }>,
  { verbose }: { verbose: boolean },
): string | null {
  if (!notebook_path) return null
  return verbose ? notebook_path : getDisplayPath(notebook_path)
}

export function renderToolUseRejectedMessage(): null {
  return null
}

export function renderToolUseErrorMessage(): null {
  return null
}

export function renderToolResultMessage(): null {
  return null
}
