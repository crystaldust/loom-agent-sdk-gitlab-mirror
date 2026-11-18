import { describe, expect, it } from 'bun:test'
import { powerShellOnlySnapshot } from './shell/shellCapabilities.testFixtures.js'
import {
  formatShellProvidersDiagnosticLines,
  getShellProvidersDiagnostic,
} from './doctorDiagnostic.js'

describe('formatShellProvidersDiagnosticLines', () => {
  it('formats the snapshot-backed fields rendered by doctor', () => {
    expect(
      formatShellProvidersDiagnosticLines(
        getShellProvidersDiagnostic(powerShellOnlySnapshot),
      ),
    ).toEqual([
      'Platform: win32',
      'Primary: powershell',
      'Input default: powershell (auto)',
      'PowerShell: available (desktop, known-location): C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'Bash: unavailable',
      'Git Bash override: unset',
    ])
  })
})
