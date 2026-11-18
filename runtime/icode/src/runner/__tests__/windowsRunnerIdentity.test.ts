import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readWindowsRunnerOwner, requireWindowsRunnerVacant, writeWindowsRunnerOwner } from '../windowsRunnerIdentity.js'
import { ensureWindowsRunnerStarted } from '../windowsRunnerStart.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const sid = 'S-1-5-21-100-200-300-1001'
const identity = { pid: 1234, creationTime: '134068302001234567', sid }
function fixture() {
  const accountDir = mkdtempSync(join(tmpdir(), 'runner-owner-')); roots.push(accountDir)
  const pidFile = join(accountDir, 'runner.pid')
  const ownerFile = join(accountDir, 'runner.identity.json')
  return { accountDir, pidFile, ownerFile }
}

describe('Windows Runner process ownership', () => {
  it('never exposes a truncated compatibility PID to an interleaved reader', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    const winner = { ...identity, pid: 5678, creationTime: '134068302001234569' }
    const observations: Array<ReturnType<typeof readWindowsRunnerOwner>> = []
    const inspect = async (pid: number) => pid === identity.pid ? identity : winner
    writeWindowsRunnerOwner(f.accountDir, winner, (path, text, options) => {
      // Model a concurrent read after O_TRUNC but before write() when a writer
      // opens the public PID directly. A private temporary cannot expose it.
      if (path === f.pidFile) writeFileSync(path, '', { mode: 0o600 })
      observations.push(readWindowsRunnerOwner(f.accountDir, sid, inspect))
      writeFileSync(path, text, options)
    })
    expect((await Promise.all(observations)).every(owner => owner.kind !== 'unknown')).toBe(true)
    expect(await readWindowsRunnerOwner(f.accountDir, sid, inspect)).toMatchObject({ kind: 'alive', identity: winner })
    expect(readFileSync(f.pidFile, 'utf8')).toBe('5678\n')
    expect(readdirSync(f.accountDir).sort()).toEqual(['runner.identity.json', 'runner.pid'])
  })

  it('preserves the old compatibility PID when its replacement cannot be written', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    const winner = { ...identity, pid: 5678, creationTime: '134068302001234569' }
    expect(() => writeWindowsRunnerOwner(f.accountDir, winner, (path, text, options) => {
      if (path === f.pidFile || path.startsWith(`${f.pidFile}.`)) {
        writeFileSync(path, '', options)
        throw new Error('fixture disk full while writing PID')
      }
      writeFileSync(path, text, options)
    })).toThrow('fixture disk full')
    expect(readFileSync(f.pidFile, 'utf8')).toBe('1234\n')
    expect(readdirSync(f.accountDir).sort()).toEqual(['runner.identity.json', 'runner.pid'])
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => winner)).toEqual({ kind: 'publishing' })
    writeFileSync(f.pidFile, '')
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => winner)).toMatchObject({ kind: 'unknown' })
  })

  it.each([false, true])('retries a mixed publication snapshot instead of treating it as legacy/corrupt ownership (previous=%s)', async previous => {
    const f = fixture()
    if (previous) writeWindowsRunnerOwner(f.accountDir, identity)
    const winner = { ...identity, pid: 5678, creationTime: '134068302001234569' }
    let published = false
    const readInterleaved = (path: string) => {
      const value = existsSync(path) ? readFileSync(path, 'utf8') : undefined
      if (path === f.ownerFile && !published) {
        // Capture the old identity, then let another process publish both files
        // before the reader reaches runner.pid.
        published = true
        writeWindowsRunnerOwner(f.accountDir, winner)
      }
      return value
    }
    const inspect = async (pid: number) => pid === winner.pid ? winner : null
    expect(await readWindowsRunnerOwner(f.accountDir, sid, inspect, readInterleaved)).toEqual({ kind: 'publishing' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, inspect)).toMatchObject({ kind: 'alive', identity: winner })
  })

  it('accepts a reused PID only after checking its creation identity and absent endpoint', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    writeFileSync(join(f.accountDir, 'retained-task.json'), 'unchanged')
    let probed = 0
    const inspect = async () => ({ ...identity, creationTime: '134068302001234568' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, inspect)).toMatchObject({ kind: 'stale' })
    await requireWindowsRunnerVacant({ ...f, userSid: sid, inspect, assertEndpointAbsent: async () => { probed++ } })
    expect(probed).toBe(1)
    expect(readFileSync(f.pidFile, 'utf8')).toBe('1234\n')
    expect(readFileSync(join(f.accountDir, 'retained-task.json'), 'utf8')).toBe('unchanged')
  })

  it('preserves a matching live owner even when its endpoint is broken', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    let probed = false
    await expect(requireWindowsRunnerVacant({ ...f, userSid: sid, inspect: async () => identity,
      assertEndpointAbsent: async () => { probed = true } })).rejects.toThrow('still alive')
    expect(probed).toBe(false)
    expect(existsSync(f.ownerFile)).toBe(true)
  })

  it('never changes state when another listener exists, even after the recorded owner exited', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    const before = readFileSync(f.ownerFile, 'utf8')
    await expect(requireWindowsRunnerVacant({ ...f, userSid: sid, inspect: async () => null,
      assertEndpointAbsent: async () => { throw new Error('listener exists') } })).rejects.toThrow('listener exists')
    expect(readFileSync(f.ownerFile, 'utf8')).toBe(before)
  })

  it('keeps legacy live PIDs, malformed metadata, foreign SID and access denial fail-closed', async () => {
    const f = fixture(); writeFileSync(f.pidFile, '1234\n')
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => identity)).toMatchObject({ kind: 'unknown' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => null)).toMatchObject({ kind: 'stale' })
    writeFileSync(f.ownerFile, '{}')
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => null)).toMatchObject({ kind: 'unknown' })
    writeWindowsRunnerOwner(f.accountDir, identity)
    expect(await readWindowsRunnerOwner(f.accountDir, 'S-1-5-21-100-200-300-1002', async () => identity)).toMatchObject({ kind: 'unknown' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => { throw new Error('Win32 5') })).toMatchObject({ kind: 'unknown' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => ({ ...identity, sid: 'S-1-5-21-100-200-300-1002' }))).toMatchObject({ kind: 'unknown' })
    writeFileSync(f.pidFile, '5678\n')
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => identity)).toMatchObject({ kind: 'publishing' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => null)).toMatchObject({ kind: 'unknown' })
  })

  it('publishes exact FILETIME strings while preserving the legacy plain PID format', () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    expect(readFileSync(f.pidFile, 'utf8')).toBe('1234\n')
    expect(JSON.parse(readFileSync(f.ownerFile, 'utf8'))).toEqual({ schemaVersion: 1, ...identity })
  })

  it('waits during publication but can recover a process that exited before publishing the compatibility PID', async () => {
    const f = fixture(); writeWindowsRunnerOwner(f.accountDir, identity)
    rmSync(f.pidFile)
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => identity)).toEqual({ kind: 'publishing' })
    expect(await readWindowsRunnerOwner(f.accountDir, sid, async () => null)).toEqual({ kind: 'stale' })
  })
})

describe('Windows CLI startup ownership', () => {
  it('reuses a matching owner without spawning a process', async () => {
    let spawned = false
    const result = await ensureWindowsRunnerStarted({ readOwner: async () => ({ kind: 'alive', identity }),
      spawn: async () => { spawned = true; return 9999 } })
    expect(result).toEqual({ status: 'existing', pid: identity.pid })
    expect(spawned).toBe(false)
  })

  it('concurrent launchers converge to the lease winner rather than their own spawned PID', async () => {
    let published = false
    const dependencies = { readOwner: async () => published ? { kind: 'alive' as const, identity }
      : { kind: 'missing' as const }, spawn: async () => { published = true; return 9999 } }
    const results = await Promise.all([ensureWindowsRunnerStarted(dependencies), ensureWindowsRunnerStarted(dependencies)])
    expect(results.every(result => result.pid === identity.pid)).toBe(true)
  })

  it('does not spawn while another owner is publishing its compatibility PID', async () => {
    let reads = 0, spawned = false
    const result = await ensureWindowsRunnerStarted({ readOwner: async () => ++reads === 1
      ? { kind: 'publishing' } : { kind: 'alive', identity },
      spawn: async () => { spawned = true; return 9999 } })
    expect(result).toEqual({ status: 'existing', pid: identity.pid })
    expect(spawned).toBe(false)
  })

  it.each(['missing', 'stale'] as const)('starts once when a publishing owner disappears into stable %s state', async kind => {
    let reads = 0, spawns = 0
    const result = await ensureWindowsRunnerStarted({ timeoutMs: 300,
      readOwner: async () => ++reads === 1 ? { kind: 'publishing' }
        : spawns === 0 ? { kind } : { kind: 'alive', identity },
      spawn: async () => { spawns++; return identity.pid } })
    expect(result).toEqual({ status: 'spawned', pid: identity.pid })
    expect(spawns).toBe(1)
  })

  it('rejects ambiguous legacy ownership without launching, and bounds unpublished startup', async () => {
    let spawned = false
    await expect(ensureWindowsRunnerStarted({ readOwner: async () => ({ kind: 'unknown', reason: 'legacy PID' }),
      spawn: async () => { spawned = true; return 9999 } })).rejects.toThrow('legacy PID')
    expect(spawned).toBe(false)
    await expect(ensureWindowsRunnerStarted({ readOwner: async () => ({ kind: 'missing' }),
      spawn: async () => 9999, timeoutMs: 1 })).rejects.toThrow('timed out')
  })
})
