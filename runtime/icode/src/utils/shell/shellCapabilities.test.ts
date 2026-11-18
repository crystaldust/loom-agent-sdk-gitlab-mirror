import { beforeEach, describe, expect, it, mock } from 'bun:test'
import {
  getShellCapabilitySnapshot,
  initializeShellCapabilities,
  resetShellCapabilitiesForTests,
  resolveGitBashOverrideStatus,
  resolvePowerShellToolAllowed,
  resolveShellCapabilitySnapshot,
  type ShellCapabilityInitDeps,
} from './shellCapabilities.js'

describe('resolveShellCapabilitySnapshot', () => {
  it('keeps the Windows model primary on PowerShell when an unavailable Bash input default is configured', () => {
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'win32',
      configuredInputDefault: 'bash',
      powerShellToolAllowed: true,
      powershell: {
        provider: 'powershell',
        path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        source: 'known-location',
        edition: 'desktop',
      },
      bash: null,
      gitBashOverride: 'unset',
    })

    expect(snapshot.primary).toBe('powershell')
    expect(snapshot.inputDefault).toEqual({
      available: false,
      requested: 'bash',
      source: 'setting',
    })
  })

  it('keeps a detected PowerShell provider available when its model tool is opted out', () => {
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'win32',
      powerShellToolAllowed: false,
      powershell: {
        provider: 'powershell',
        path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        source: 'path',
        edition: 'core',
      },
      bash: {
        provider: 'bash',
        path: 'C:\\Program Files\\Git\\bin\\bash.exe',
        source: 'standard-git',
      },
      gitBashOverride: 'unset',
    })

    expect(snapshot.primary).toBe('bash')
    expect(snapshot.powershell).toEqual({
      available: true,
      toolEnabled: false,
      path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      source: 'path',
      edition: 'core',
    })
  })

  it('keeps a non-Windows PowerShell provider for explicit hooks without exposing it as the primary tool', () => {
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'darwin',
      powerShellToolAllowed: false,
      powershell: {
        provider: 'powershell',
        path: '/usr/local/bin/pwsh',
        source: 'path',
        edition: 'core',
      },
      bash: {
        provider: 'bash',
        path: '/bin/zsh',
        source: 'posix-default',
      },
      gitBashOverride: 'unset',
    })

    expect(snapshot.primary).toBe('bash')
    expect(snapshot.inputDefault).toEqual({
      available: true,
      shell: 'bash',
      source: 'auto',
    })
    expect(snapshot.powershell).toMatchObject({
      available: true,
      toolEnabled: false,
    })
  })

  it('represents a Windows session without either shell provider without blocking non-shell capabilities', () => {
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'win32',
      powerShellToolAllowed: true,
      powershell: null,
      bash: null,
      gitBashOverride: 'invalid',
    })

    expect(snapshot).toEqual({
      platform: 'win32',
      primary: null,
      inputDefault: {
        available: false,
        requested: null,
        source: 'auto',
      },
      gitBashOverride: 'invalid',
      powershell: { available: false, toolEnabled: false },
      bash: { available: false },
    })
  })

  it('returns a deeply frozen capability snapshot', () => {
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'linux',
      powerShellToolAllowed: false,
      powershell: null,
      bash: {
        provider: 'bash',
        path: '/bin/bash',
        source: 'posix-default',
      },
      gitBashOverride: 'unset',
    })

    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.inputDefault)).toBe(true)
    expect(Object.isFrozen(snapshot.powershell)).toBe(true)
    expect(Object.isFrozen(snapshot.bash)).toBe(true)
  })
})

describe('resolvePowerShellToolAllowed', () => {
  it('defaults native Windows on and honors an explicit falsy opt-out', () => {
    expect(resolvePowerShellToolAllowed('win32', undefined)).toBe(true)
    expect(resolvePowerShellToolAllowed('win32', '1')).toBe(true)
    expect(resolvePowerShellToolAllowed('win32', '0')).toBe(false)
    expect(resolvePowerShellToolAllowed('win32', 'false')).toBe(false)
  })

  it('keeps the PowerShell model tool disabled outside native Windows', () => {
    expect(resolvePowerShellToolAllowed('darwin', '1')).toBe(false)
    expect(resolvePowerShellToolAllowed('linux', '1')).toBe(false)
  })
})

describe('resolveGitBashOverrideStatus', () => {
  it('marks an existing override invalid when probing falls through to another candidate', () => {
    expect(
      resolveGitBashOverrideStatus('set', {
        provider: 'bash',
        path: 'C:\\Program Files\\Git\\bin\\bash.exe',
        source: 'standard-git',
      }),
    ).toBe('invalid')
  })

  it('keeps a successfully selected explicit override marked as set', () => {
    expect(
      resolveGitBashOverrideStatus('set', {
        provider: 'bash',
        path: 'D:\\PortableGit\\bin\\bash.exe',
        source: 'explicit',
      }),
    ).toBe('set')
  })
})

describe('shell capability initialization lifecycle', () => {
  beforeEach(() => {
    resetShellCapabilitiesForTests()
  })

  it('fails closed when a synchronous consumer reads before initialization', () => {
    expect(() => getShellCapabilitySnapshot()).toThrow(
      'Shell capabilities have not been initialized',
    )
  })

  it('runs concurrent initialization probes once and returns the same frozen object', async () => {
    const detectPowerShell = mock(async () => null)
    const detectBash = mock(async () => ({
      candidate: {
        provider: 'bash' as const,
        path: 'C:\\Program Files\\Git\\bin\\bash.exe',
        source: 'standard-git' as const,
      },
      gitBashOverride: 'unset' as const,
    }))
    const env: NodeJS.ProcessEnv = {}
    const deps: ShellCapabilityInitDeps = {
      platform: 'win32',
      configuredInputDefault: undefined,
      powerShellToolAllowed: true,
      detectPowerShell,
      detectBash,
      now: () => 1_000,
      env,
    }

    const [first, second] = await Promise.all([
      initializeShellCapabilities(deps),
      initializeShellCapabilities(deps),
    ])

    expect(first).toBe(second)
    expect(first).toBe(getShellCapabilitySnapshot())
    expect(Object.isFrozen(first)).toBe(true)
    expect(detectPowerShell).toHaveBeenCalledTimes(1)
    expect(detectBash).toHaveBeenCalledTimes(1)
    expect(env.SHELL).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
  })
})
