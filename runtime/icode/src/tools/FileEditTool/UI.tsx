import { getDisplayPath } from '../../utils/file.js'
import { getPlansDirectory } from '../../utils/plans.js'

export function userFacingName(
  input: Partial<{
    file_path: string
    old_string: string
    new_string: string
    replace_all: boolean
    edits: unknown[]
  }> | undefined,
): string {
  if (!input) {
    return 'Update'
  }
  if (input.file_path?.startsWith(getPlansDirectory())) {
    return 'Updated plan'
  }
  if (input.edits != null) {
    return 'Update'
  }
  if (input.old_string === '') {
    return 'Create'
  }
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
