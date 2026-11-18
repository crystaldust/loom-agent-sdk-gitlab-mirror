import { getFileModificationTime } from '../../utils/file.js'
import type { FileStateCache } from '../../utils/fileStateCache.js'
import { expandPath } from '../../utils/path.js'

/**
 * Reuse only the full content already read into this session. The observer may
 * stat a known path to reject stale context; it never reads file contents or
 * expands the model's file access through a streamed tool argument.
 */
export function createEditFileContentResolver(
  readFileState: FileStateCache,
): (filePath: string) => string | undefined {
  return filePath => {
    try {
      const path = expandPath(filePath)
      const state = readFileState.get(path)
      // FileReadTool stores offset=1 by default (0 also means the first line).
      // Cached Edit/Write results use undefined; all three cover the full prefix.
      if (
        !state || state.isPartialView || state.limit !== undefined ||
        (state.offset !== undefined && state.offset !== 0 && state.offset !== 1)
      ) return undefined
      if (getFileModificationTime(path) !== state.timestamp) return undefined
      return state.content
    } catch {
      // Observation is optional; unavailable context must not abort a valid Edit.
      return undefined
    }
  }
}
