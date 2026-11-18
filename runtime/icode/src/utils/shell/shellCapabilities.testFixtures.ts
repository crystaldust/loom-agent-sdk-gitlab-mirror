import type { ShellCapabilitySnapshot } from './shellCapabilities.js'

function freezeFixture<T extends ShellCapabilitySnapshot>(fixture: T): T {
  Object.freeze(fixture.inputDefault)
  Object.freeze(fixture.powershell)
  Object.freeze(fixture.bash)
  return Object.freeze(fixture)
}

export const powerShellOnlySnapshot = freezeFixture({
  platform: 'win32',
  primary: 'powershell',
  inputDefault: {
    available: true,
    shell: 'powershell',
    source: 'auto',
  },
  gitBashOverride: 'unset',
  powershell: {
    available: true,
    toolEnabled: true,
    path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    edition: 'desktop',
    source: 'known-location',
  },
  bash: { available: false },
} as const satisfies ShellCapabilitySnapshot)

export const bashOnlySnapshot = freezeFixture({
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
} as const satisfies ShellCapabilitySnapshot)

export const dualProviderSnapshot = freezeFixture({
  platform: 'win32',
  primary: 'powershell',
  inputDefault: {
    available: true,
    shell: 'powershell',
    source: 'auto',
  },
  gitBashOverride: 'set',
  powershell: {
    available: true,
    toolEnabled: true,
    path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    edition: 'core',
    source: 'path',
  },
  bash: {
    available: true,
    path: 'D:\\PortableGit\\bin\\bash.exe',
    source: 'explicit',
  },
} as const satisfies ShellCapabilitySnapshot)

export const powerShellOptOutSnapshot = freezeFixture({
  platform: 'win32',
  primary: 'bash',
  inputDefault: { available: true, shell: 'bash', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: {
    available: true,
    toolEnabled: false,
    path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    edition: 'core',
    source: 'path',
  },
  bash: {
    available: true,
    path: 'C:\\Program Files\\Git\\bin\\bash.exe',
    source: 'standard-git',
  },
} as const satisfies ShellCapabilitySnapshot)

export const noProviderSnapshot = freezeFixture({
  platform: 'win32',
  primary: null,
  inputDefault: { available: false, requested: null, source: 'auto' },
  gitBashOverride: 'invalid',
  powershell: { available: false, toolEnabled: false },
  bash: { available: false },
} as const satisfies ShellCapabilitySnapshot)

export const posixSnapshot = freezeFixture({
  platform: 'linux',
  primary: 'bash',
  inputDefault: { available: true, shell: 'bash', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: { available: false, toolEnabled: false },
  bash: { available: true, path: '/bin/bash', source: 'posix-default' },
} as const satisfies ShellCapabilitySnapshot)

export const posixZshSnapshot = freezeFixture({
  platform: 'darwin',
  primary: 'bash',
  inputDefault: { available: true, shell: 'bash', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: { available: false, toolEnabled: false },
  bash: { available: true, path: '/bin/zsh', source: 'posix-default' },
} as const satisfies ShellCapabilitySnapshot)

export const posixWithPowerShellSnapshot = freezeFixture({
  platform: 'linux',
  primary: 'bash',
  inputDefault: { available: true, shell: 'bash', source: 'auto' },
  gitBashOverride: 'unset',
  powershell: {
    available: true,
    toolEnabled: false,
    path: '/opt/microsoft/powershell/7/pwsh',
    edition: 'core',
    source: 'path',
  },
  bash: { available: true, path: '/bin/bash', source: 'posix-default' },
} as const satisfies ShellCapabilitySnapshot)
