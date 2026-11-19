import { getDisplayPath } from '../../utils/file.js'

export function userFacingName(_input: Partial<{ file_path: string }> | undefined): string {
  return 'Update'
}

export function getToolUseSummary(input: Partial<{ file_path: string }> | undefined): string | null {
  if (!input?.file_path) return null
  return getDisplayPath(input.file_path)
}

export function renderToolUseMessage(
  { file_path }: Partial<{ file_path: string }>,
  { verbose }: { verbose: boolean },
): string | null {
  if (!file_path) return null
  return verbose ? file_path : getDisplayPath(file_path)
}

export function renderToolResultMessage(): null {
  return null
}

export function renderToolUseRejectedMessage(): null {
  return null
}

export function renderToolUseErrorMessage(): null {
  return null
}
