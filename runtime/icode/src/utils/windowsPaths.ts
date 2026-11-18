import memoize from 'lodash-es/memoize.js'
import { statSync } from 'fs'
import * as pathWin32 from 'path/win32'
import { LOOM_PRODUCT_NAME } from '../constants/product.js'
import { getCwd } from './cwd.js'
import { memoizeWithLRU } from './memoize.js'
import { getPlatform } from './platform.js'
import {
  type GitBashCandidateCollection,
  type GitBashOverrideStatus,
  type ShellExecutableCandidate,
} from './shell/shellProbe.js'
import { whichSync } from './which.js'

/**
 * Check if a Windows candidate is an existing file without invoking a shell.
 * @param path - The path to check
 * @returns true if the path is a file, false otherwise
 */
function checkPathExists(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Probe dependencies for git-bash discovery, injected for platform-agnostic testing.
 */
export interface GitBashProbeDeps {
  getEnv: (key: string) => string | undefined
  pathExists: (p: string) => boolean
  findGit: () => string | null
  whichBash: () => string | null
}

export interface GitBashCandidateDeps extends GitBashProbeDeps {
  cwd: string
  standardBashPaths: readonly string[]
}

export function getStandardGitBashPaths(
  env: NodeJS.ProcessEnv,
): string[] {
  const roots = [
    env.ProgramFiles ?? 'C:\\Program Files',
    env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
  ]
  return [
    ...new Map(
      roots.map(root => [pathWin32.resolve(root).toLowerCase(), root]),
    ).values(),
  ].map(root => pathWin32.join(root, 'Git', 'bin', 'bash.exe'))
}

/** WSL 的 bash.exe 在 System32 下，会拉起 WSL 子系统，非 git-bash，需排除。 */
export function isWslBash(p: string): boolean {
  return /[\\/]system32[\\/]/i.test(p)
}

/**
 * 路径是否落在当前工作目录内（用 win32 语义，便于跨平台单测）。
 * SECURITY：whichSync('bash') 可能命中 CWD 下的 bash.exe（where.exe 默认先搜当前
 * 目录），与上面 findExecutable 的 CWD 排除同款防护，防止把项目目录里的恶意可执行当 shell。
 */
export function isInCwd(candidate: string, cwd: string): boolean {
  const normalized = pathWin32.resolve(candidate).toLowerCase()
  const cwdLower = pathWin32.resolve(cwd).toLowerCase()
  return (
    pathWin32.dirname(normalized) === cwdLower ||
    normalized.startsWith(cwdLower + pathWin32.sep)
  )
}

function appendUniqueCandidate(
  candidates: ShellExecutableCandidate[],
  candidate: ShellExecutableCandidate,
): void {
  const normalizedPath = pathWin32.resolve(candidate.path).toLowerCase()
  if (
    !candidates.some(
      existing => pathWin32.resolve(existing.path).toLowerCase() === normalizedPath,
    )
  ) {
    candidates.push(candidate)
  }
}

/**
 * Collects Git Bash executable candidates without spawning them.
 * Explicit configuration intentionally bypasses the CWD filter, but every
 * auto-discovered PATH candidate is rejected when it points into the project.
 */
export function collectGitBashCandidatesWithDeps(
  deps: GitBashCandidateDeps,
): GitBashCandidateCollection {
  const candidates: ShellExecutableCandidate[] = []
  const explicit = deps.getEnv('LOOM_GIT_BASH_PATH')
  let overrideStatus: GitBashOverrideStatus = 'unset'

  if (explicit) {
    if (deps.pathExists(explicit) && !isWslBash(explicit)) {
      overrideStatus = 'set'
      appendUniqueCandidate(candidates, {
        provider: 'bash',
        path: explicit,
        source: 'explicit',
      })
    } else {
      overrideStatus = 'invalid'
    }
  }

  for (const standardPath of deps.standardBashPaths) {
    if (deps.pathExists(standardPath) && !isWslBash(standardPath)) {
      appendUniqueCandidate(candidates, {
        provider: 'bash',
        path: standardPath,
        source: 'standard-git',
      })
    }
  }

  const gitPath = deps.findGit()
  if (gitPath) {
    const bashPath = pathWin32.join(gitPath, '..', '..', 'bin', 'bash.exe')
    if (deps.pathExists(bashPath) && !isWslBash(bashPath)) {
      appendUniqueCandidate(candidates, {
        provider: 'bash',
        path: bashPath,
        source: 'derived-git',
      })
    }
  }

  const pathBash = deps.whichBash()
  if (
    pathBash &&
    deps.pathExists(pathBash) &&
    !isWslBash(pathBash) &&
    !isInCwd(pathBash, deps.cwd)
  ) {
    appendUniqueCandidate(candidates, {
      provider: 'bash',
      path: pathBash,
      source: 'path',
    })
  }

  return { candidates, overrideStatus }
}

export function collectGitBashCandidates(): GitBashCandidateCollection {
  const cwd = getCwd()
  return collectGitBashCandidatesWithDeps({
    getEnv: key => process.env[key],
    pathExists: checkPathExists,
    findGit: () => {
      const git = whichSync('git')
      return git && !isInCwd(git, cwd) ? git : null
    },
    whichBash: () => whichSync('bash'),
    cwd,
    standardBashPaths: getStandardGitBashPaths(process.env),
  })
}

/**
 * 纯探测逻辑：按优先级找 git-bash 的 bash.exe，找不到返回 null（不 process.exit）。
 * IO 依赖通过 deps 注入，便于平台无关单测。
 */
export function findGitBashPathWithDeps(deps: GitBashProbeDeps): string | null {
  const collection = collectGitBashCandidatesWithDeps({
    ...deps,
    cwd: getCwd(),
    standardBashPaths: [],
  })

  if (collection.overrideStatus === 'invalid') {
    const explicit = deps.getEnv('LOOM_GIT_BASH_PATH')!
    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.error(
      `${LOOM_PRODUCT_NAME} was unable to find LOOM_GIT_BASH_PATH path "${explicit}"; falling back to auto-detection`,
    )
  }

  const candidate = collection.candidates[0]
  if (candidate) {
    return candidate.path
  }

  // biome-ignore lint/suspicious/noConsole:: intentional console output
  console.error(
    `${LOOM_PRODUCT_NAME} on Windows requires git-bash (https://git-scm.com/downloads/win). If installed but not in PATH, set environment variable pointing to your bash.exe, similar to: LOOM_GIT_BASH_PATH=C:\\Program Files\\Git\\bin\\bash.exe`,
  )
  return null
}

/**
 * Find the path where `bash.exe` included with git-bash exists.
 * Returns null if not found (callers degrade gracefully; no process.exit).
 */
export const findGitBashPath = memoize((): string | null =>
  (() => {
    const collection = collectGitBashCandidates()

    if (collection.overrideStatus === 'invalid') {
      const explicit = process.env.LOOM_GIT_BASH_PATH!
      // biome-ignore lint/suspicious/noConsole:: intentional console output
      console.error(
        `${LOOM_PRODUCT_NAME} was unable to find LOOM_GIT_BASH_PATH path "${explicit}"; falling back to auto-detection`,
      )
    }

    const candidate = collection.candidates[0]
    if (candidate) return candidate.path

    // biome-ignore lint/suspicious/noConsole:: intentional console output
    console.error(
      `${LOOM_PRODUCT_NAME} on Windows requires git-bash (https://git-scm.com/downloads/win). If installed but not in PATH, set environment variable pointing to your bash.exe, similar to: LOOM_GIT_BASH_PATH=C:\\Program Files\\Git\\bin\\bash.exe`,
    )
    return null
  })(),
)

/** Convert a Windows path to a POSIX path using pure JS. */
export const windowsPathToPosixPath = memoizeWithLRU(
  (windowsPath: string): string => {
    // Handle UNC paths: \\server\share -> //server/share
    if (windowsPath.startsWith('\\\\')) {
      return windowsPath.replace(/\\/g, '/')
    }
    // Handle drive letter paths: C:\Users\foo -> /c/Users/foo
    const match = windowsPath.match(/^([A-Za-z]):[/\\]/)
    if (match) {
      const driveLetter = match[1]!.toLowerCase()
      return '/' + driveLetter + windowsPath.slice(2).replace(/\\/g, '/')
    }
    // Already POSIX or relative — just flip slashes
    return windowsPath.replace(/\\/g, '/')
  },
  (p: string) => p,
  500,
)

/** Convert a POSIX path to a Windows path using pure JS. */
export const posixPathToWindowsPath = memoizeWithLRU(
  (posixPath: string): string => {
    // Handle UNC paths: //server/share -> \\server\share
    if (posixPath.startsWith('//')) {
      return posixPath.replace(/\//g, '\\')
    }
    // Handle /cygdrive/c/... format
    const cygdriveMatch = posixPath.match(/^\/cygdrive\/([A-Za-z])(\/|$)/)
    if (cygdriveMatch) {
      const driveLetter = cygdriveMatch[1]!.toUpperCase()
      const rest = posixPath.slice(('/cygdrive/' + cygdriveMatch[1]).length)
      return driveLetter + ':' + (rest || '\\').replace(/\//g, '\\')
    }
    // Handle /c/... format (MSYS2/Git Bash)
    const driveMatch = posixPath.match(/^\/([A-Za-z])(\/|$)/)
    if (driveMatch) {
      const driveLetter = driveMatch[1]!.toUpperCase()
      const rest = posixPath.slice(2)
      return driveLetter + ':' + (rest || '\\').replace(/\//g, '\\')
    }
    // Already Windows or relative — just flip slashes
    return posixPath.replace(/\//g, '\\')
  },
  (p: string) => p,
  500,
)
