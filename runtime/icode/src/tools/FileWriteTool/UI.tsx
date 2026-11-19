import { EOL } from 'os'
import { getDisplayPath } from '../../utils/file.js'
import { getPlansDirectory } from '../../utils/plans.js'

const MAX_LINES_TO_RENDER = 10

export function countLines(content: string): number {
  if (!content) return 0
  let count = 1
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') count++
  }
  if (content.endsWith('\n')) count--
  return count
}

export function userFacingName(input: Partial<{ file_path: string; content: string }> | undefined): string {
  if (input?.file_path?.startsWith(getPlansDirectory())) {
    return 'Updated plan'
  }
  return 'Write'
}

export function isResultTruncated({
  type,
  content,
}: {
  type?: string
  content?: string
}): boolean {
  if (type !== 'create' || typeof content !== 'string') return false
  let pos = 0
  for (let i = 0; i < MAX_LINES_TO_RENDER; i++) {
    pos = content.indexOf(EOL, pos)
    if (pos === -1) return false
    pos++
  }
  return pos < content.length
}

export function getToolUseSummary(input: Partial<{ file_path: string }> | undefined): string | null {
  if (!input?.file_path) return null
  return getDisplayPath(input.file_path)
}

export function renderToolUseMessage(
  input: Partial<{ file_path: string }>,
  { verbose }: { verbose: boolean },
): string | null {
  if (!input.file_path) return null
  return verbose ? input.file_path : getDisplayPath(input.file_path)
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
