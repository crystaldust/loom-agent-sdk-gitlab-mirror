import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { buildWindowsRunnerPipeName, connectRunnerEndpoint, listenRunnerEndpoint, resolveRunnerEndpoint } from '../runnerEndpoint.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('Runner endpoint identity', () => {
  it('isolates Windows users and account directories without embedding paths in a pipe name', () => {
    const base = { accountDir: 'C:\\Users\\中文\\.loom\\runner\\account-a', userSid: 'S-1-5-21-100-200-300-1001' }
    const first = buildWindowsRunnerPipeName(base)
    expect(first).toMatch(/^\\\\\.\\pipe\\loom-runner-[a-f0-9]{64}$/)
    expect(buildWindowsRunnerPipeName({ ...base, userSid: 'S-1-5-21-100-200-300-1002' })).not.toBe(first)
    expect(buildWindowsRunnerPipeName({ ...base, accountDir: base.accountDir + '-other' })).not.toBe(first)
    expect(buildWindowsRunnerPipeName({ ...base, accountDir: base.accountDir.replaceAll('\\', '/') })).toBe(first)
  })

  it('rejects malformed SID or relative account directory', () => {
    expect(() => buildWindowsRunnerPipeName({ accountDir: 'C:\\runner', userSid: 'user' })).toThrow('SID')
    expect(() => buildWindowsRunnerPipeName({ accountDir: 'runner', userSid: 'S-1-5-21-1-2-3-1001' })).toThrow('absolute')
  })
})

describe.skipIf(process.platform === 'win32')('Unix Runner transport', () => {
  it('exchanges byte streams and closes an idle accept without leaking a listener', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-endpoint-'))
    directories.push(root)
    const endpoint = await resolveRunnerEndpoint(root)
    expect(endpoint).toEqual({ kind: 'unix', path: join(root, 'runner.sock') })
    const errors: Error[] = []
    const listener = await listenRunnerEndpoint(endpoint, stream => stream.pipe(stream), error => errors.push(error))
    const client = await connectRunnerEndpoint(endpoint)
    const response = once(client, 'data')
    client.write(Buffer.from('中文\n'))
    expect((await response)[0].toString()).toBe('中文\n')
    const closed = once(client, 'close')
    client.destroy()
    await closed
    await listener.close()
    await listener.close()
    expect(errors).toEqual([])
  })
})
