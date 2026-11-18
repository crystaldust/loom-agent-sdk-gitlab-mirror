import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const runTaskkill = vi.mocked(execFile)

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    pid: 12345,
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn(),
  })
}

describe('Windows Runtime process', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.resetModules()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    runTaskkill.mockReset()
  })

  it('neutralizes case-insensitive host environment keys and uses stdin for liveness', () => {
    const env = buildIsolatedRuntimeEnv({
      runtimeConfigDir: 'C:\\test\\config',
      sdkHomeDir: 'C:\\test\\home',
      model: { protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1', model: 'test', apiKey: 'fixture-key', maxContextTokens: 10000, maxOutputTokens: 1000 },
      baseEnv: {
        Path: 'C:\\Windows\\System32',
        aNtHrOpIc_API_KEY: 'personal-key',
        lOoM_Config_Dir: 'C:\\other',
        Https_Proxy: 'http://127.0.0.1:7890',
      },
    })
    expect(env.Path).toBe('C:\\Windows\\System32')
    expect(env.aNtHrOpIc_API_KEY).toBeUndefined()
    expect(env.lOoM_Config_Dir).toBeUndefined()
    expect(env.Https_Proxy).toBeUndefined()
    expect(env.LOOM_CONFIG_DIR).toBe('C:\\test\\config')
    expect(env.LOOM_INTERNAL_HOST_LIVENESS_FD).toBeUndefined()
  })

  it('terminates the Windows process tree through the system executable while the leader is owned', async () => {
    const { terminateProcessTree } = await import('../../src/processTree.js')
    const child = fakeChild()
    runTaskkill.mockImplementation((...args) => {
      child.exitCode = 1
      const callback = args.at(-1)
      if (typeof callback === 'function') callback(null, '', '')
      child.emit('exit')
      return child as never
    })

    await terminateProcessTree(child as never)
    expect(runTaskkill).toHaveBeenCalledWith(
      'D:\\Windows\\System32\\taskkill.exe',
      ['/PID', '12345', '/T', '/F'],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    )
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('reports failed tree termination without killing the Windows leader separately', async () => {
    const { terminateProcessTree } = await import('../../src/processTree.js')
    const child = fakeChild()
    runTaskkill.mockImplementation((...args) => {
      const callback = args.at(-1)
      if (typeof callback === 'function') callback(new Error('Access is denied'), '', '')
      return child as never
    })

    await expect(terminateProcessTree(child as never, { termGraceMs: 5, killConfirmMs: 5 }))
      .rejects.toThrow('Access is denied')
    expect(child.kill).not.toHaveBeenCalled()
  })
})
