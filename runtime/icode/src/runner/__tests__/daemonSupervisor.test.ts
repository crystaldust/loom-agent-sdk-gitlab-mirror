import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SubprocessDaemonSupervisor } from '../daemonSupervisor.js'

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch { return false }
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Process fixture condition timed out')
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

interface ProcessPair { leader: number; descendant: number }

describe.skipIf(process.platform === 'win32')('Runner daemon process lifecycle', () => {
  let root: string
  let executable: string
  let pairsPath: string
  let initializedPath: string
  let gracefullyClosedPath: string
  const supervisors: SubprocessDaemonSupervisor[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'loom-runner-daemon-'))
    executable = join(root, 'fixture.mjs')
    pairsPath = join(root, 'processes.ndjson')
    initializedPath = join(root, 'initialize-seen')
    gracefullyClosedPath = join(root, 'graceful-close')
    writeFileSync(executable, `#!${process.execPath}
import { spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const descendant = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
await new Promise(resolve => descendant.stdout.once('data', resolve))
descendant.stdout.destroy()
appendFileSync(process.env.RUNNER_TEST_PAIRS, JSON.stringify({ leader: process.pid, descendant: descendant.pid }) + '\\n')
createInterface({ input: process.stdin }).on('close', () => {
  if (process.env.RUNNER_TEST_GRACEFUL_CLOSE !== '1') return
  setTimeout(() => {
    descendant.kill('SIGKILL')
    descendant.once('exit', () => {
      writeFileSync(process.env.RUNNER_TEST_GRACEFUL_PATH, 'complete')
      process.exit(0)
    })
  }, 150)
}).on('line', line => {
  const request = JSON.parse(line)
  if (request.method === 'initialize') {
    writeFileSync(process.env.RUNNER_TEST_INITIALIZED, 'ready')
    if (process.env.RUNNER_TEST_HOLD_INITIALIZE === '1') return
  }
  process.stdout.write(JSON.stringify({ id: request.id, result: { ok: true } }) + '\\n')
  if (request.method === 'fixture.crash') setImmediate(() => process.exit(23))
})
`, { mode: 0o700 })
  })

  function pairs(): ProcessPair[] {
    if (!existsSync(pairsPath)) return []
    return readFileSync(pairsPath, 'utf8').trim().split('\n').filter(Boolean).map((line: string) => {
      const value: unknown = JSON.parse(line)
      if (typeof value !== 'object' || value === null || !('leader' in value) || !('descendant' in value) || typeof value.leader !== 'number' || typeof value.descendant !== 'number') throw new Error('Invalid process fixture record')
      return { leader: value.leader, descendant: value.descendant }
    })
  }

  function supervisor(holdInitialize = false, gracefulClose = false): SubprocessDaemonSupervisor {
    const instance = new SubprocessDaemonSupervisor({
      binaryPath: executable,
      initialEnv: {
        RUNNER_TEST_PAIRS: pairsPath, RUNNER_TEST_INITIALIZED: initializedPath,
        RUNNER_TEST_HOLD_INITIALIZE: holdInitialize ? '1' : '0',
        RUNNER_TEST_GRACEFUL_CLOSE: gracefulClose ? '1' : '0',
        RUNNER_TEST_GRACEFUL_PATH: gracefullyClosedPath,
      },
    })
    supervisors.push(instance)
    return instance
  }

  afterEach(async () => {
    for (const instance of supervisors.splice(0)) await instance.close().catch(() => {})
    for (const pair of pairs()) {
      try { process.kill(-pair.leader, 'SIGKILL') } catch { /* Already cleaned. */ }
    }
    await until(() => pairs().every((pair) => !alive(pair.descendant)))
    rmSync(root, { recursive: true, force: true })
  })

  it('cleans a surviving descendant before publishing the unexpected leader exit', async () => {
    const instance = supervisor()
    await instance.ensureStarted()
    const pair = pairs()[0]
    if (!pair) throw new Error('Daemon did not record its child')
    expect(alive(pair.descendant)).toBe(true)
    let aliveAtExit: boolean | undefined
    instance.onExit(() => { aliveAtExit = alive(pair.descendant) })
    await instance.request('fixture.crash', {})
    await until(() => aliveAtExit !== undefined)
    expect(aliveAtExit).toBe(false)
    await instance.close()
    expect(alive(pair.descendant)).toBe(false)
  }, 10_000)

  it('allows stdin EOF cleanup to finish before terminating the process tree', async () => {
    const instance = supervisor(false, true)
    await instance.ensureStarted()
    await instance.close()
    expect(readFileSync(gracefullyClosedPath, 'utf8')).toBe('complete')
    expect(pairs().every(pair => !alive(pair.leader) && !alive(pair.descendant))).toBe(true)
  }, 10_000)

  it('close during initialization settles startup and refuses concurrent or later restarts', async () => {
    const instance = supervisor(true)
    const starting = instance.ensureStarted().then(() => 'started', () => 'rejected')
    await until(() => existsSync(initializedPath))
    const closing = instance.close()
    await expect(instance.ensureStarted()).rejects.toThrow(/clos/i)
    await Promise.all([closing, instance.close()])
    expect(await starting).toBe('rejected')
    await expect(instance.ensureStarted()).rejects.toThrow(/clos/i)
    expect(pairs()).toHaveLength(1)
    expect(pairs().every((pair) => !alive(pair.leader) && !alive(pair.descendant))).toBe(true)
  }, 10_000)

  it('waits for the old process tree before restarting after a crash', async () => {
    const instance = supervisor()
    await instance.ensureStarted()
    const old = pairs()[0]
    if (!old) throw new Error('Daemon did not record its child')
    await instance.request('fixture.crash', {})
    await until(() => !alive(old.leader))
    await instance.ensureStarted()
    expect(alive(old.descendant)).toBe(false)
    expect(pairs()).toHaveLength(2)
    await instance.close()
    expect(pairs().every((pair) => !alive(pair.leader) && !alive(pair.descendant))).toBe(true)
  }, 12_000)
})
