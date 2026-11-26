import { join, sep } from 'path'
import { getFsImplementation } from '../utils/fsOperations.js'

/**
 * LOOM PATCH: memory file naming SSOT (LOOM.md primary, CLAUDE.md legacy).
 *
 * Loom's memory files are named LOOM.md / LOOM.local.md. Legacy CLAUDE.md /
 * CLAUDE.local.md files keep working forever (read + write), so existing
 * users migrate at their own pace (a plain `git mv CLAUDE.md LOOM.md` is
 * enough — both names are discovered).
 *
 * Invariants (see docs/specs/2026-06-11-loom-md-memory-rename-design.md):
 *  - Discovery: per directory, when LOOM.md exists the legacy CLAUDE.md in
 *    the SAME directory is skipped — the two are never double-injected.
 *  - Write target: existing file wins (LOOM.md > CLAUDE.md); when neither
 *    exists, new files are created as LOOM.md.
 *  - "Exists" means a regular file (symlinks resolved). A directory that
 *    happens to be named LOOM.md never wins resolution — this also keeps the
 *    four parallel implementations (this file / VSCode memoryService /
 *    IntelliJ / VS, where C# File.Exists is false for directories) aligned.
 */
export const LOOM_MEMORY_FILE = 'LOOM.md'
// LOOM PATCH: External SDK builds disable implicit project memory files and do
// not embed legacy CLAUDE.md filenames into delivered runtime binaries.
export const LEGACY_MEMORY_FILE =
  process.env.USER_TYPE === 'ant' ? 'CLAUDE.md' : LOOM_MEMORY_FILE
export const LOOM_LOCAL_MEMORY_FILE = 'LOOM.local.md'
export const LEGACY_LOCAL_MEMORY_FILE =
  process.env.USER_TYPE === 'ant' ? 'CLAUDE.local.md' : LOOM_LOCAL_MEMORY_FILE

function isRegularFileSync(path: string): boolean {
  try {
    return getFsImplementation().statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Generic existing-first resolution shared by the project/user and local
 * variants AND by discovery (claudemd.ts processMemoryFileWithLegacyFallback)
 * — keep the precedence rule in exactly one place.
 */
export function resolveMemoryFilePathByNames(
  dir: string,
  primary: string,
  legacy: string,
): string {
  const primaryPath = join(dir, primary)
  if (isRegularFileSync(primaryPath)) {
    return primaryPath
  }
  const legacyPath = join(dir, legacy)
  if (isRegularFileSync(legacyPath)) {
    return legacyPath
  }
  return primaryPath
}

/** Resolve the project/user memory file path in `dir` (write-target semantics). */
export function resolveMemoryFilePath(dir: string): string {
  return resolveMemoryFilePathByNames(dir, LOOM_MEMORY_FILE, LEGACY_MEMORY_FILE)
}

/** Resolve the local (gitignored) memory file path in `dir`. */
export function resolveLocalMemoryFilePath(dir: string): string {
  return resolveMemoryFilePathByNames(
    dir,
    LOOM_LOCAL_MEMORY_FILE,
    LEGACY_LOCAL_MEMORY_FILE,
  )
}

/**
 * True when `path` is a top-level memory file write (LOOM.md or legacy
 * CLAUDE.md). Used by FileWriteTool / FileEditTool telemetry — deliberately
 * narrower than claudemd.isMemoryFilePath (which also matches *.local.md and
 * .claude/rules/*.md) to keep the historical event semantics stable.
 */
export function isTopLevelMemoryFilePath(path: string): boolean {
  return (
    path.endsWith(`${sep}${LOOM_MEMORY_FILE}`) ||
    path.endsWith(`${sep}${LEGACY_MEMORY_FILE}`)
  )
}
