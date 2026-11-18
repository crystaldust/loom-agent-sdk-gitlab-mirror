import { describe, expect, it } from 'bun:test'
import { LOOM_PRODUCT_NAME } from '../constants/product.js'
import {
  noProviderSnapshot,
  powerShellOnlySnapshot,
  powerShellOptOutSnapshot,
} from './shell/shellCapabilities.testFixtures.js'
import {
  getShellProviderWarnings,
  getShellProvidersDiagnostic,
} from './doctorDiagnostic.js'

describe('getShellProvidersDiagnostic', () => {
  it('preserves the PowerShell-only snapshot without probing again', () => {
    expect(getShellProvidersDiagnostic(powerShellOnlySnapshot)).toEqual({
      platform: 'win32',
      primary: 'powershell',
      inputDefault: { available: true, shell: 'powershell', source: 'auto' },
      powershell: {
        available: true,
        toolEnabled: true,
        path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        edition: 'desktop',
        source: 'known-location',
      },
      bash: { available: false },
      gitBashOverride: 'unset',
    })
  })

  it('keeps a detected PowerShell distinct from an unavailable provider when its tool is opted out', () => {
    expect(getShellProvidersDiagnostic(powerShellOptOutSnapshot)).toMatchObject({
      platform: 'win32',
      primary: 'bash',
      powershell: {
        available: true,
        toolEnabled: false,
        edition: 'core',
        source: 'path',
      },
    })
  })

  it('keeps an explicit unavailable input default and no-provider state observable', () => {
    const snapshot = {
      ...noProviderSnapshot,
      inputDefault: {
        available: false as const,
        requested: 'bash' as const,
        source: 'setting' as const,
      },
    }

    expect(getShellProvidersDiagnostic(snapshot)).toEqual({
      platform: 'win32',
      primary: null,
      inputDefault: { available: false, requested: 'bash', source: 'setting' },
      powershell: { available: false, toolEnabled: false },
      bash: { available: false },
      gitBashOverride: 'invalid',
    })
  })

  it('warns with the matching provider installation path when an explicit default is unavailable', () => {
    expect(
      getShellProviderWarnings({
        ...getShellProvidersDiagnostic(noProviderSnapshot),
        inputDefault: {
          available: false,
          requested: 'bash',
          source: 'setting',
        },
      }),
    ).toEqual([
      {
        issue: 'Configured default shell Bash is not available',
        fix: 'Install Git for Windows (including Git Bash), or change defaultShell to powershell.',
      },
    ])
  })

  it('reports a PowerShell tool opt-out instead of claiming the provider is missing', () => {
    expect(
      getShellProviderWarnings({
        ...getShellProvidersDiagnostic(powerShellOptOutSnapshot),
        inputDefault: {
          available: false,
          requested: 'powershell',
          source: 'setting',
        },
      }),
    ).toEqual([
      {
        issue: 'Configured default shell PowerShell is disabled',
        fix: `Remove the PowerShell tool opt-out or set LOOM_USE_POWERSHELL_TOOL=1, then restart ${LOOM_PRODUCT_NAME}.`,
      },
    ])
  })
})
