import type { WindowsRunnerOwner } from './windowsRunnerIdentity.js'

/** Concurrent launchers wait for the lease winner, which need not be their own child. */
export async function ensureWindowsRunnerStarted(options: {
  readOwner(): Promise<WindowsRunnerOwner>
  spawn(): Promise<number>
  timeoutMs?: number
}): Promise<{ status: 'existing' | 'spawned'; pid: number }> {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000)
  let spawnedPid: number | undefined
  while (Date.now() < deadline) {
    const owner = await options.readOwner()
    if (owner.kind === 'unknown') throw new Error(owner.reason)
    if (owner.kind === 'alive') return { status: owner.identity.pid === spawnedPid ? 'spawned' : 'existing', pid: owner.identity.pid }
    if (owner.kind !== 'publishing' && spawnedPid === undefined) spawnedPid = await options.spawn()
    await new Promise<void>(resolve => setTimeout(resolve, 50))
  }
  throw new Error('Runner startup timed out; inspect the account runner.log')
}
