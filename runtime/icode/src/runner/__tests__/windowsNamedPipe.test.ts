import { afterEach, describe, expect, it } from 'bun:test'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import {
  connectRunnerEndpoint, ensurePrivateRunnerDirectory, listenRunnerEndpoint, resolveRunnerEndpoint,
  type RunnerEndpointListener,
} from '../runnerEndpoint.js'

const roots: string[] = []
const streams: Duplex[] = []
const listeners: RunnerEndpointListener[] = []
afterEach(async () => {
  await Promise.all(streams.splice(0).map(stream => new Promise<void>(resolve => {
    if (stream.closed) { resolve(); return }
    stream.once('close', resolve)
    stream.destroy()
  })))
  for (const listener of listeners.splice(0)) await listener.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('Windows Runner named pipe', () => {
  async function endpoint() {
    const parent = mkdtempSync(join(tmpdir(), 'loom-runner-pipe-'))
    roots.push(parent)
    const root = join(parent, 'account')
    await ensurePrivateRunnerDirectory(root)
    mkdirSync(join(root, 'tasks'))
    writeFileSync(join(root, 'tasks', 'state.json'), '{}')
    await ensurePrivateRunnerDirectory(root, { recursive: true })
    return resolveRunnerEndpoint(root)
  }

  function powershell(script: string): string {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' }).trim()
  }
  const literal = (path: string) => `'${path.replaceAll("'", "''")}'`

  it('creates the account with the current SID owner and never rewrites existing ACLs', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'loom-runner-acl-'))
    roots.push(parent)
    const root = join(parent, 'account')
    await ensurePrivateRunnerDirectory(root)
    const target = await resolveRunnerEndpoint(root)
    if (target.kind !== 'windows') throw new Error('Windows endpoint required')
    expect(powershell(`(Get-Acl -LiteralPath ${literal(root)}).GetOwner([System.Security.Principal.SecurityIdentifier]).Value`)).toBe(target.userSid)
    const child = join(root, 'state.json')
    writeFileSync(child, '{}')
    const rootBefore = powershell(`(Get-Acl -LiteralPath ${literal(root)}).Sddl`)
    const childBefore = powershell(`(Get-Acl -LiteralPath ${literal(child)}).Sddl`)
    await ensurePrivateRunnerDirectory(root)
    await ensurePrivateRunnerDirectory(root, { recursive: true })
    expect(powershell(`(Get-Acl -LiteralPath ${literal(root)}).Sddl`)).toBe(rootBefore)
    expect(powershell(`(Get-Acl -LiteralPath ${literal(child)}).Sddl`)).toBe(childBefore)
    powershell(`$p=${literal(child)}; $acl=Get-Acl -LiteralPath $p; $sid=[System.Security.Principal.SecurityIdentifier]::new('S-1-1-0'); $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'Read','Allow')); Set-Acl -LiteralPath $p -AclObject $acl`)
    const changedChild = powershell(`(Get-Acl -LiteralPath ${literal(child)}).Sddl`)
    await ensurePrivateRunnerDirectory(root)
    await expect(ensurePrivateRunnerDirectory(root, { recursive: true })).rejects.toThrow('only to the current user')
    expect(powershell(`(Get-Acl -LiteralPath ${literal(root)}).Sddl`)).toBe(rootBefore)
    expect(powershell(`(Get-Acl -LiteralPath ${literal(child)}).Sddl`)).toBe(changedChild)
  }, 20_000)

  it('exchanges large byte streams with multiple connections and reconnects', async () => {
    const target = await endpoint()
    const errors: Error[] = []
    const listener = await listenRunnerEndpoint(target, stream => {
      streams.push(stream)
      stream.on('error', error => errors.push(error))
      stream.pipe(stream)
    }, error => errors.push(error))
    listeners.push(listener)
    const expected = Buffer.from('中文内容\n'.repeat(40_000))
    const roundTrip = async () => {
      const client = await connectRunnerEndpoint(target)
      streams.push(client)
      const chunks: Buffer[] = []
      let total = 0
      const received = new Promise<void>((resolve, reject) => {
        client.once('error', reject)
        client.on('data', bytes => {
          const chunk = Buffer.from(bytes)
          chunks.push(chunk)
          total += chunk.length
          if (total >= expected.length) resolve()
        })
      })
      client.write(expected)
      await received
      expect(Buffer.concat(chunks)).toEqual(expected)
      const closed = once(client, 'close')
      client.destroy()
      await closed
    }
    await Promise.all([roundTrip(), roundTrip()])
    await roundTrip()
    expect(errors).toEqual([])
  }, 20_000)

  it('rejects a second listener and a different user identity, then cancels pending accept', async () => {
    const target = await endpoint()
    if (target.kind !== 'windows') throw new Error('Windows endpoint required')
    const errors: Error[] = []
    const listener = await listenRunnerEndpoint(target, stream => { streams.push(stream) }, error => errors.push(error))
    listeners.push(listener)
    await expect(listenRunnerEndpoint(target, () => {}, error => errors.push(error))).rejects.toThrow('CreateNamedPipeW')
    await expect(connectRunnerEndpoint({ ...target, userSid: 'S-1-5-21-1-2-3-9999' })).rejects.toThrow('different Windows user')
    await listener.close()
    await listener.close()
    expect(errors).toEqual([])
  })

  it('keeps accepting after peers disconnect before adoption completes', async () => {
    const target = await endpoint()
    const errors: Error[] = []
    const listener = await listenRunnerEndpoint(target, stream => {
      streams.push(stream)
      stream.on('error', () => {})
      stream.pipe(stream)
    }, error => errors.push(error))
    listeners.push(listener)
    for (let attempt = 0; attempt < 30; attempt++) {
      const peer = connect(target.path)
      await once(peer, 'connect')
      const closed = once(peer, 'close')
      peer.destroy()
      await closed
    }
    const client = await connectRunnerEndpoint(target)
    streams.push(client)
    const response = once(client, 'data')
    client.write('still-ready')
    expect((await response)[0].toString()).toBe('still-ready')
    expect(errors).toEqual([])
  }, 20_000)

  it('waits for cancelled accept completion before a successor owns the pipe', async () => {
    const target = await endpoint()
    const errors: Error[] = []
    for (let iteration = 0; iteration < 100; iteration++) {
      const listener = await listenRunnerEndpoint(target, stream => { streams.push(stream) }, error => errors.push(error))
      await Bun.sleep(iteration % 4)
      await listener.close()
    }
    expect(errors).toEqual([])
  }, 20_000)
})
