import { readdirSync, readFileSync, readlinkSync, writeSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'

export const LINUX_SHELL_GUARD_ARG = '--internal-shell-process-guard'
const CHECK_INTERVAL_MS = 125
const CLEANUP_TIMEOUT_MS = 2_000
const PR_SET_CHILD_SUBREAPER = 36
const WNOHANG = 1
let reaperInitialization: Promise<void> | undefined
let reapAdoptedChild: ((pid: number) => void) | undefined

// The shell remains the group leader after exec. The guard moves into its own
// group in the same session, so it can watch the Runtime without making the
// command group appear busy. The session also pins the original group ID.
export const LINUX_GUARDED_SHELL = `
runtime=$1
runtime_pid=$2
runtime_start=$3
shift 3
ready=$(
  ("$runtime" ${LINUX_SHELL_GUARD_ARG} "$$" "$runtime_pid" "$runtime_start" </dev/null 2>/dev/null &) |
    { IFS= read -r line && printf '%s' "$line"; }
)
if [ "$ready" != ready ]; then
  printf '%s\\n' 'Could not start the shell process guard' >&2
  exit 126
fi
exec "$@"
`

export function initializeLinuxShellReaper(): Promise<void> {
  reaperInitialization ??= import('bun:ffi').then(({ dlopen }) => {
    const { symbols } = dlopen('libc.so.6', {
      prctl: { args: ['i32', 'u64', 'u64', 'u64', 'u64'], returns: 'i32' },
      waitpid: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
    })
    // The launcher briefly forks to start its guard. Adopt that guard and any
    // other orphaned shell descendants while the Runtime can still reap them.
    if (symbols.prctl(PR_SET_CHILD_SUBREAPER, 1n, 0n, 0n, 0n) !== 0) {
      throw new Error('Could not enable Linux shell descendant reaping')
    }
    reapAdoptedChild = pid => { symbols.waitpid(pid, null, WNOHANG) }
  })
  return reaperInitialization
}

function readProcess(pid: number): { state: string; parentPid: number; session: number; startTime: string } | undefined {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const state = fields[0]
  const parentPid = Number(fields[1])
  const session = Number(fields[3])
  const startTime = fields[19]
  if (state && startTime && Number.isSafeInteger(session)) return { state, parentPid, session, startTime }
}

function readLiveProcess(pid: number): ReturnType<typeof readProcess> {
  const member = readProcess(pid)
  if (member && member.state !== 'Z' && member.state !== 'X') return member
}

export function linuxProcessStartTime(pid: number): string | undefined {
  return readLiveProcess(pid)?.startTime
}

function isRuntimeAlive(pid: number, startTime: string): boolean {
  try {
    return linuxProcessStartTime(pid) === startTime
  } catch {
    // A missing or unreadable identity cannot authorize continued execution.
    return false
  }
}

function sessionMembers(session: number, reapChildren = false): Array<{ pid: number; startTime: string }> {
  const members = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    if (pid === process.pid) continue
    try {
      const member = readProcess(pid)
      if (member?.session !== session) continue
      if (member.state === 'Z') {
        // Bun owns the original spawned shell leader. Only reap adopted children.
        if (reapChildren && pid !== session && member.parentPid === process.pid) reapAdoptedChild?.(pid)
      } else if (member.state !== 'X') {
        members.push({ pid, startTime: member.startTime })
      }
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  return members
}

export function isLinuxShellSessionAlive(session: number, reapChildren = false): boolean {
  try {
    if (readLiveProcess(session)?.session === session) return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return sessionMembers(session, reapChildren).length > 0
}

function isOwnShellGuard(pid: number, session: number): boolean {
  try {
    const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
    return argv[1] === LINUX_SHELL_GUARD_ARG && argv[2] === String(session) &&
      argv[3] === String(process.pid) && argv[4] === linuxProcessStartTime(process.pid) &&
      readlinkSync(`/proc/${pid}/exe`) === readlinkSync('/proc/self/exe')
  } catch (error) {
    if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

export async function killLinuxShellSession(session: number, fromRuntime: boolean): Promise<void> {
  const deadline = Date.now() + CLEANUP_TIMEOUT_MS
  // A shell can enable job control and start additional groups in its session.
  // Stop the main group first, then collect remaining live session members.
  try {
    process.kill(-session, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
  while (true) {
    const members = sessionMembers(session, fromRuntime)
    if (members.length === 0) return
    for (const { pid, startTime } of members) {
      // Let the guard observe the empty session and exit. It must remain
      // available in case the Runtime itself dies during this cleanup.
      if (fromRuntime && isOwnShellGuard(pid, session)) continue
      try {
        const current = readLiveProcess(pid)
        if (current?.session === session && current.startTime === startTime) process.kill(pid, 'SIGKILL')
      } catch (error) {
        if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      }
    }
    if (Date.now() >= deadline) throw new Error('The shell process guard did not clear its command session')
    await setTimeout(25)
  }
}

export async function runLinuxShellProcessGuard(groupArg: string, pidArg: string, startTime: string): Promise<void> {
  const group = Number(groupArg)
  const runtimePid = Number(pidArg)
  if (!Number.isSafeInteger(group) || group <= 1 || !Number.isSafeInteger(runtimePid) || runtimePid <= 1 || !/^\d+$/.test(startTime)) {
    throw new Error('Invalid shell process guard context')
  }

  const { dlopen } = await import('bun:ffi')
  const { symbols } = dlopen('libc.so.6', {
    getpgrp: { args: [], returns: 'i32' },
    getpgid: { args: ['i32'], returns: 'i32' },
    getsid: { args: ['i32'], returns: 'i32' },
    setpgid: { args: ['i32', 'i32'], returns: 'i32' },
  })
  if (symbols.getpgrp() !== group || symbols.getsid(0) !== group || symbols.setpgid(0, 0) !== 0) {
    throw new Error('The shell process guard must start inside its command group')
  }

  if (symbols.getpgid(runtimePid) !== runtimePid || !isRuntimeAlive(runtimePid, startTime)) {
    throw new Error('The shell process guard could not identify the Runtime')
  }
  writeSync(1, 'ready\n')
  while (isLinuxShellSessionAlive(group)) {
    if (!isRuntimeAlive(runtimePid, startTime)) {
      await killLinuxShellSession(group, false)
      return
    }
    await setTimeout(CHECK_INTERVAL_MS)
  }
}
