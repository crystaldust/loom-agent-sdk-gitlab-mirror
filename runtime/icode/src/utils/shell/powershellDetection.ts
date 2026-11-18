import { statSync } from 'fs'
import { realpath, stat } from 'fs/promises'
import * as pathWin32 from 'path/win32'
import { getCwd } from '../cwd.js'
import { getPlatform } from '../platform.js'
import { which, whichSync } from '../which.js'
import { isInCwd } from '../windowsPaths.js'
import { type ShellExecutableCandidate } from './shellProbe.js'

export interface PowerShellCandidateDeps {
  pathExists(path: string): boolean
  which(command: 'pwsh' | 'powershell'): string | null
  cwd: string
  knownPwshPaths: readonly string[]
  knownWindowsPowerShellPaths: readonly string[]
}

export function getKnownPowerShellPaths(env: NodeJS.ProcessEnv): {
  pwsh: string[]
  windowsPowerShell: string[]
} {
  const programFiles = [
    env.ProgramFiles ?? 'C:\\Program Files',
    env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
  ]
  const uniqueProgramFiles = [
    ...new Map(
      programFiles.map(root => [pathWin32.resolve(root).toLowerCase(), root]),
    ).values(),
  ]
  const systemRoot = env.SystemRoot ?? 'C:\\Windows'
  return {
    pwsh: uniqueProgramFiles.map(root =>
      pathWin32.join(root, 'PowerShell', '7', 'pwsh.exe'),
    ),
    windowsPowerShell: ['System32', 'SysWOW64'].map(directory =>
      pathWin32.join(
        systemRoot,
        directory,
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
    ),
  }
}

function appendUniqueCandidate(
  candidates: ShellExecutableCandidate[],
  candidate: ShellExecutableCandidate,
): void {
  const normalizedPath = candidate.path.replace(/\\/g, '/').toLowerCase()
  if (
    !candidates.some(
      existing => existing.path.replace(/\\/g, '/').toLowerCase() === normalizedPath,
    )
  ) {
    candidates.push(candidate)
  }
}

export function collectPowerShellCandidatesWithDeps(
  deps: PowerShellCandidateDeps,
): ShellExecutableCandidate[] {
  const candidates: ShellExecutableCandidate[] = []
  const addPathCandidate = (
    path: string | null,
    edition: 'core' | 'desktop',
  ) => {
    if (path && deps.pathExists(path) && !isInCwd(path, deps.cwd)) {
      appendUniqueCandidate(candidates, {
        provider: 'powershell',
        path,
        source: 'path',
        edition,
      })
    }
  }
  const addKnownCandidates = (
    paths: readonly string[],
    edition: 'core' | 'desktop',
  ) => {
    for (const path of paths) {
      if (deps.pathExists(path)) {
        appendUniqueCandidate(candidates, {
          provider: 'powershell',
          path,
          source: 'known-location',
          edition,
        })
      }
    }
  }

  addPathCandidate(deps.which('pwsh'), 'core')
  addKnownCandidates(deps.knownPwshPaths, 'core')
  addPathCandidate(deps.which('powershell'), 'desktop')
  addKnownCandidates(deps.knownWindowsPowerShellPaths, 'desktop')

  return candidates
}

export function collectPowerShellCandidates(): ShellExecutableCandidate[] {
  const known = getKnownPowerShellPaths(process.env)
  return collectPowerShellCandidatesWithDeps({
    pathExists: candidate => {
      try {
        return statSync(candidate).isFile()
      } catch {
        return false
      }
    },
    which: command => whichSync(command),
    cwd: getCwd(),
    knownPwshPaths: known.pwsh,
    knownWindowsPowerShellPaths: known.windowsPowerShell,
  })
}

async function probePath(p: string): Promise<string | null> {
  try {
    return (await stat(p)).isFile() ? p : null
  } catch {
    return null
  }
}

/**
 * Attempts to find PowerShell on the system via PATH.
 * Prefers pwsh (PowerShell Core 7+), falls back to powershell (5.1).
 *
 * On Linux, if PATH resolves to a snap launcher (/snap/…) — directly or
 * via a symlink chain like /usr/bin/pwsh → /snap/bin/pwsh — probe known
 * apt/rpm install locations instead: the snap launcher can hang in
 * subprocesses while snapd initializes confinement, but the underlying
 * binary at /opt/microsoft/powershell/7/pwsh is reliable. On
 * Windows/macOS, PATH is sufficient.
 */
export async function findPowerShell(): Promise<string | null> {
  const pwshPath = await which('pwsh')
  if (pwshPath) {
    // Snap launcher hangs in subprocesses. Prefer the direct binary.
    // Check both the resolved PATH entry and its symlink target: on
    // some distros /usr/bin/pwsh is a symlink to /snap/bin/pwsh, which
    // would bypass a naive startsWith('/snap/') on the which() result.
    if (getPlatform() === 'linux') {
      const resolved = await realpath(pwshPath).catch(() => pwshPath)
      if (pwshPath.startsWith('/snap/') || resolved.startsWith('/snap/')) {
        const direct =
          (await probePath('/opt/microsoft/powershell/7/pwsh')) ??
          (await probePath('/usr/bin/pwsh'))
        if (direct) {
          const directResolved = await realpath(direct).catch(() => direct)
          if (
            !direct.startsWith('/snap/') &&
            !directResolved.startsWith('/snap/')
          ) {
            return direct
          }
        }
      }
    }
    return pwshPath
  }

  const powershellPath = await which('powershell')
  if (powershellPath) {
    return powershellPath
  }

  return null
}

let cachedPowerShellPath: Promise<string | null> | null = null

/**
 * Gets the cached PowerShell path. Returns a memoized promise that
 * resolves to the PowerShell executable path or null.
 */
export function getCachedPowerShellPath(): Promise<string | null> {
  if (!cachedPowerShellPath) {
    cachedPowerShellPath = findPowerShell()
  }
  return cachedPowerShellPath
}

export type PowerShellEdition = 'core' | 'desktop'

export function inferPowerShellEdition(path: string): PowerShellEdition {
  const base = path
    .split(/[/\\]/)
    .pop()!
    .toLowerCase()
    .replace(/\.exe$/, '')
  return base === 'pwsh' ? 'core' : 'desktop'
}

/**
 * Infers the PowerShell edition from the binary name without spawning.
 * - `pwsh` / `pwsh.exe` → 'core' (PowerShell 7+: supports `&&`, `||`, `?:`, `??`)
 * - `powershell` / `powershell.exe` → 'desktop' (Windows PowerShell 5.1:
 *   no pipeline chain operators, stderr-sets-$? bug, UTF-16 default encoding)
 *
 * PowerShell 6 (also `pwsh`, no `&&`) has been EOL since 2020 and is not
 * a realistic install target, so 'core' safely implies 7+ semantics.
 *
 * Compatibility export for callers that have not migrated to the shell
 * capability snapshot. Runtime business code reads the snapshot edition so
 * shellCapabilities.ts remains independent of this low-level probe module.
 */
export async function getPowerShellEdition(): Promise<PowerShellEdition | null> {
  const p = await getCachedPowerShellPath()
  if (!p) return null
  // basename without extension, case-insensitive. Covers:
  //   C:\Program Files\PowerShell\7\pwsh.exe
  //   /opt/microsoft/powershell/7/pwsh
  //   C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe
  return inferPowerShellEdition(p)
}

/**
 * Resets the cached PowerShell path. Only for testing.
 */
export function resetPowerShellCache(): void {
  cachedPowerShellPath = null
}
