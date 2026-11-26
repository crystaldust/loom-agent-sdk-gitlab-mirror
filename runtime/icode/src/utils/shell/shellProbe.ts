import { execFileNoThrow } from '../execFileNoThrow.js'
import { errorMessage } from '../errors.js'
import { logForDebugging } from '../debug.js'

export type ShellProviderName = 'bash' | 'powershell'

export type ShellCandidateSource =
  | 'explicit'
  | 'standard-git'
  | 'derived-git'
  | 'path'
  | 'known-location'
  | 'posix-default'

export type ShellExecutableCandidate = {
  provider: ShellProviderName
  path: string
  source: ShellCandidateSource
  edition?: 'core' | 'desktop'
}

export type GitBashOverrideStatus = 'set' | 'unset' | 'invalid'

export type GitBashCandidateCollection = {
  candidates: ShellExecutableCandidate[]
  overrideStatus: GitBashOverrideStatus
}

export type ShellProbeDeps = {
  now(): number
  run(
    file: string,
    args: string[],
    timeoutMs: number,
    abortSignal?: AbortSignal,
  ): Promise<boolean>
}

export const SHELL_PROBE_BUDGET_MS = 3_000

const defaultProbeDeps: ShellProbeDeps = {
  now: () => Date.now(),
  run: async (file, args, timeoutMs, abortSignal) =>
    (
      await execFileNoThrow(file, args, {
        timeout: timeoutMs,
        useCwd: false,
        stdin: 'ignore',
        abortSignal,
      })
    ).code === 0,
}

export async function firstUsableShellCandidate(
  candidates: readonly ShellExecutableCandidate[],
  deadlineAt: number,
  deps: ShellProbeDeps = defaultProbeDeps,
): Promise<ShellExecutableCandidate | null> {
  for (const candidate of candidates) {
    const remaining = deadlineAt - deps.now()
    if (remaining <= 0) return null

    const args =
      candidate.provider === 'bash'
        ? ['--version']
        : [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-InputFormat',
            'None',
            '-Command',
            'Write-Output ok',
          ]

    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const probePromise: Promise<'usable' | 'unusable'> = Promise.resolve()
      .then(() => deps.run(candidate.path, args, remaining, controller.signal))
      .then(ok => (ok ? 'usable' : 'unusable'))
      .catch(error => {
        logForDebugging(
          `Shell candidate probe failed for ${candidate.provider} (${candidate.source}): ${errorMessage(error)}`,
        )
        return 'unusable'
      })
    const timedOut = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => {
        controller.abort()
        resolve('timeout')
      }, remaining)
      timer.unref?.()
    })
    try {
      const outcome = await Promise.race([probePromise, timedOut])
      if (outcome === 'usable') return candidate
      if (outcome === 'timeout') return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  return null
}
