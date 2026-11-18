import { describe, expect, it } from 'bun:test'
import {
  resolveHookShellExecutable,
  resolveHookSpawnShell,
} from './hooks.js'
import type { ShellCapabilitySnapshot } from './shell/shellCapabilities.js'
import { posixZshSnapshot } from './shell/shellCapabilities.testFixtures.js'

const powerShellOnlySnapshot: ShellCapabilitySnapshot = {
  platform: 'win32',
  primary: 'powershell',
  inputDefault: { available: true, shell: 'powershell', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: {
    available: true,
    toolEnabled: true,
    path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    edition: 'core',
    source: 'known-location',
  },
  bash: { available: false },
}

const bashOnlySnapshot: ShellCapabilitySnapshot = {
  platform: 'win32',
  primary: 'bash',
  inputDefault: { available: true, shell: 'bash', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: { available: false, toolEnabled: false },
  bash: {
    available: true,
    path: 'C:\\Program Files\\Git\\bin\\bash.exe',
    source: 'standard-git',
  },
}

const bothProvidersSnapshot: ShellCapabilitySnapshot = {
  ...powerShellOnlySnapshot,
  bash: {
    available: true,
    path: 'C:\\Program Files\\Git\\bin\\bash.exe',
    source: 'standard-git',
  },
}

describe('Hook shell capability resolution', () => {
  it('explicit bash unavailable 时不降级 PowerShell', () => {
    expect(() =>
      resolveHookShellExecutable('bash', powerShellOnlySnapshot),
    ).toThrow('Git Bash is not available')
  })

  it('explicit powershell unavailable 时不降级 Bash', () => {
    expect(() =>
      resolveHookShellExecutable('powershell', bashOnlySnapshot),
    ).toThrow('PowerShell is not available')
  })

  it('returns each explicit provider absolute snapshot path when both are available', () => {
    expect(resolveHookShellExecutable('bash', bothProvidersSnapshot)).toEqual({
      shell: 'bash',
      path: 'C:\\Program Files\\Git\\bin\\bash.exe',
    })
    expect(
      resolveHookShellExecutable('powershell', bothProvidersSnapshot),
    ).toEqual({
      shell: 'powershell',
      path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    })
  })

  it('allows explicit PowerShell hooks when the tool is disabled or platform is not Windows', () => {
    const optOutSnapshot: ShellCapabilitySnapshot = {
      ...powerShellOnlySnapshot,
      powershell: {
        ...powerShellOnlySnapshot.powershell,
        toolEnabled: false,
      },
    }
    const posixSnapshot: ShellCapabilitySnapshot = {
      ...optOutSnapshot,
      platform: 'darwin',
      primary: 'bash',
      inputDefault: { available: true, shell: 'bash', source: 'auto' },
      bash: { available: true, path: '/bin/bash', source: 'posix-default' },
      powershell: {
        available: true,
        toolEnabled: false,
        path: '/opt/microsoft/powershell/7/pwsh',
        edition: 'core',
        source: 'path',
      },
    }

    expect(resolveHookShellExecutable('powershell', optOutSnapshot)).toEqual({
      shell: 'powershell',
      path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    })
    expect(resolveHookShellExecutable('powershell', posixSnapshot)).toEqual({
      shell: 'powershell',
      path: '/opt/microsoft/powershell/7/pwsh',
    })
  })

  it('preserves the native POSIX hook shell instead of switching to the login shell path', () => {
    expect(resolveHookSpawnShell('bash', posixZshSnapshot)).toBe(true)
  })
})
