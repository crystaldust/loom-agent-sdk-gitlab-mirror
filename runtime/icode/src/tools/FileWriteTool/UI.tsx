import { getDisplayPath } from '../../utils/file.js'

export function countLines(content: string): number {
  if (!content) return 0
  return content.split(/\r?\n/).length
}

export function userFacingName(input: Partial<{ file_path: string }> | undefined): string {
  if (input?.file_path?.endsWith('.md')) return 'Write'
  return 'Write'
}

export function isResultTruncated({
  type,
  content,
  structuredPatch,
}: {
  type?: string
  content?: string
  structuredPatch?: Array<{ lines: string[] }>
}): boolean {
  if (type === 'create') {
    return countLines(content ?? '') > 10
  }
  const patchLines = (structuredPatch ?? []).reduce((sum, h) => sum + h.lines.length, 0)
  return patchLines > 10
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
