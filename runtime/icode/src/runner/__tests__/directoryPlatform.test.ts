import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunnerV1 } from '@loom/host-protocol'
import { DirectoryRunnerRuntime, type DirectoryRunnerPeer } from '../directoryRunner.js'
import { TaskJournal } from '../taskJournal.js'

describe('directory Runner platform contract', () => {
  let root: string
  let runtime: DirectoryRunnerRuntime
  const peer: DirectoryRunnerPeer = { id: 1, subscribedTasks: new Set(), write() {} }
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-platform-')))
    const accountDir = join(root, 'runner', 'directory-v1', 'account')
    runtime = new DirectoryRunnerRuntime({ accountDir, accountKey: 'account', runnerVersion: 'test',
      journal: new TaskJournal(accountDir), broadcast() {}, activity() {} })
  })
  afterEach(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })

  it('announces Windows directory support only with the current Windows SID', async () => {
    const hello = RunnerV1.RunnerHelloResultSchema.parse(await runtime.dispatch(peer, RunnerV1.RUNNER_METHODS.hello,
      { protocolVersion: 'v1', accountKey: 'account', clientName: 'test', clientVersion: '1' }))
    expect(hello.capabilities).toContain('remote-directory-v1')
    if (process.platform === 'win32') {
      expect(hello.capabilities).toContain('windows-directory-v1')
      expect(hello.platform).toBe('win32')
      expect(hello.sid).toMatch(/^S-1-/)
      expect(hello).not.toHaveProperty('uid')
    } else {
      expect(hello.capabilities).not.toContain('windows-directory-v1')
      expect(hello.uid).toBe(process.getuid?.())
      expect(hello).not.toHaveProperty('sid')
    }
    const cwd = join(root, 'Project')
    mkdirSync(cwd)
    const inspected = RunnerV1.WorkspaceInspectDirectoryResultSchema.parse(await runtime.dispatch(peer,
      RunnerV1.RUNNER_METHODS.workspaceInspectDirectory, { remoteCwd: cwd }))
    if (inspected.platform === 'win32') expect(inspected.sid).toBe(hello.sid)
    else expect(inspected.uid).toBe(hello.uid)
    await expect(runtime.dispatch(peer, RunnerV1.RUNNER_METHODS.workspaceInspectDirectory,
      { remoteCwd: 'C:relative' })).rejects.toMatchObject({ code: 'invalid_params' })
  })
})
