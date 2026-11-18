import { execFile, type ChildProcess } from 'node:child_process'
import { win32 } from 'node:path'
import { errorMessage } from './errors.js'
import { DEFAULT_GRACEFUL_SHUTDOWN_WAIT_MS } from './protocol/v1.js'

export const GRACEFUL_STDIN_EOF_EXIT_MS = DEFAULT_GRACEFUL_SHUTDOWN_WAIT_MS
export const SIGTERM_ESCALATION_GRACE_MS = 2_000
export const DETACH_FOR_PROCESS_GROUP = process.platform !== 'win32'

export function hasExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function isTreeAlive(proc: ChildProcess): boolean {
  if (proc.pid === undefined || proc.pid <= 0) return false
  if (DETACH_FOR_PROCESS_GROUP) {
    try {
      process.kill(-proc.pid, 0)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return true
      return false
    }
  }
  return !hasExited(proc) && isPidAlive(proc.pid)
}

export async function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(proc)) return true
  return new Promise<boolean>((resolve) => {
    let settled = false
    const onExit = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.removeListener('exit', onExit)
      proc.removeListener('close', onExit)
      resolve(true)
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      proc.removeListener('exit', onExit)
      proc.removeListener('close', onExit)
      resolve(hasExited(proc))
    }, Math.max(0, timeoutMs))
    timer.unref?.()
    proc.once('exit', onExit)
    proc.once('close', onExit)
    if (hasExited(proc)) onExit()
  })
}

async function waitForTreeDead(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (isTreeAlive(proc)) {
    if (Date.now() >= deadline) return false
    await new Promise((r) => setTimeout(r, 40))
  }
  return true
}

function signalProcessTree(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.pid === undefined || proc.pid <= 0) return
  if (DETACH_FOR_PROCESS_GROUP) {
    try {
      process.kill(-proc.pid, signal)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') return
    }
  }
  if (!hasExited(proc)) {
    try {
      proc.kill(signal)
    } catch {
      /* ignore ESRCH */
    }
  }
}

async function terminateWindowsProcessTree(proc: ChildProcess, killConfirmMs: number): Promise<void> {
  const pid = proc.pid
  if (pid === undefined || hasExited(proc)) return

  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !/^[a-z]:[\\/]/i.test(systemRoot)) {
    throw new Error('Cannot terminate the Windows Runtime process tree without an absolute SystemRoot')
  }
  const taskkill = win32.join(systemRoot, 'System32', 'taskkill.exe')
  await new Promise<void>((resolve, reject) => {
    execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5_000 }, (error) => {
      if (error) {
        reject(new Error(`Could not terminate Windows Runtime process tree ${pid}: ${errorMessage(error)}`, { cause: error }))
      } else {
        resolve()
      }
    })
  })
  if (!await waitForExit(proc, killConfirmMs)) {
    throw new Error(`Windows Runtime ${pid} did not exit after taskkill`)
  }
}

export async function terminateProcessTree(
  proc: ChildProcess,
  options?: { termGraceMs?: number; killConfirmMs?: number },
): Promise<void> {
  if (!isTreeAlive(proc)) return
  const termGraceMs = options?.termGraceMs ?? SIGTERM_ESCALATION_GRACE_MS
  const killConfirmMs = options?.killConfirmMs ?? 500

  if (!DETACH_FOR_PROCESS_GROUP) {
    await terminateWindowsProcessTree(proc, killConfirmMs)
    return
  }

  signalProcessTree(proc, 'SIGTERM')
  await waitForExit(proc, Math.min(termGraceMs, 500))
  if (await waitForTreeDead(proc, termGraceMs)) return

  signalProcessTree(proc, 'SIGKILL')
  const dead = await waitForTreeDead(proc, killConfirmMs)
  if (!dead && isTreeAlive(proc)) {
    throw new Error(`Process group ${proc.pid ?? 'unknown'} did not exit after SIGKILL`)
  }
}
