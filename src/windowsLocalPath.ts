import { lstatSync } from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'

function isWindowsNamespacePath(path: string): boolean {
  return /^[\\/]{2}/.test(path.trim())
}

export function getWindowsLocalPathIssue(path: string, absolutePath?: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  if (isWindowsNamespacePath(path)) return 'Windows network and device namespace paths are unavailable in SDK sessions'

  const absolute = absolutePath ?? resolve(path)
  if (isWindowsNamespacePath(absolute)) return 'Windows network and device namespace paths are unavailable in SDK sessions'
  const { root } = parse(absolute)
  const parts = absolute.slice(root.length).split(sep)
  // Validate the full name before I/O even when an earlier path component is missing.
  if (parts.some(part => /[. ]$/.test(part) || part.includes(':') ||
      /^(?:CON(?:IN\$|OUT\$)?|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\.|$)/i.test(part))) {
    return 'Windows device names, alternate streams and ambiguous trailing dots or spaces are unavailable in SDK sessions'
  }

  // Probe one entry at a time so lstat never follows a parent junction or link.
  let current = root
  for (const part of parts) {
    if (!part) continue
    current = join(current, part)
    try {
      if (lstatSync(current).isSymbolicLink()) {
        return `Windows SDK sessions do not follow symbolic links or junctions (${current})`
      }
    } catch (error) {
      // Missing descendants may be created after the existing path is checked.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      return `Could not validate Windows path without following links (${current})`
    }
  }
  return undefined
}
