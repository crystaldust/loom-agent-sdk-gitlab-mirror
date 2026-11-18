import { describe, expect, it } from 'bun:test'
import {
  dualProviderSnapshot,
  noProviderSnapshot,
  posixSnapshot,
  posixZshSnapshot,
  powerShellOnlySnapshot,
  powerShellOptOutSnapshot,
} from '../utils/shell/shellCapabilities.testFixtures.js'
import { formatShellInfoLine } from './prompts.js'

describe('formatShellInfoLine', () => {
  it('declares the PowerShell primary and both usable Windows tools', () => {
    expect(formatShellInfoLine(dualProviderSnapshot)).toBe(
      'Primary shell: powershell (core)\n' +
        'Available shell tools: PowerShell, Bash\n' +
        'Use PowerShell syntax by default. Use Bash only for explicit POSIX scripts.',
    )
  })

  it('uses native Windows PowerShell guidance when Bash is unavailable', () => {
    expect(formatShellInfoLine(powerShellOnlySnapshot)).toBe(
      'Primary shell: powershell (desktop)\n' +
        'Available shell tools: PowerShell\n' +
        'Use native Windows paths and PowerShell syntax.',
    )
  })

  it('prevents shell commands when Windows has no provider', () => {
    expect(formatShellInfoLine(noProviderSnapshot)).toBe(
      'Primary shell: unavailable\n' +
        'Available shell tools: none\n' +
        'Do not attempt shell commands; explain the missing capability when the task requires one.',
    )
  })

  it('keeps a Bash primary when the PowerShell model tool is opted out', () => {
    expect(formatShellInfoLine(powerShellOptOutSnapshot)).toBe(
      'Primary shell: bash\n' +
        'Available shell tools: Bash\n' +
        'Use Bash syntax by default.',
    )
  })

  it('uses the detected POSIX executable basename', () => {
    expect(formatShellInfoLine(posixSnapshot)).toBe('Shell: bash')
    expect(formatShellInfoLine(posixZshSnapshot)).toBe('Shell: zsh')
  })

  it('does not let an unavailable input default override the model primary', () => {
    const snapshot = {
      ...powerShellOnlySnapshot,
      inputDefault: {
        available: false as const,
        requested: 'bash' as const,
        source: 'setting' as const,
      },
    }

    expect(formatShellInfoLine(snapshot)).toContain(
      'Primary shell: powershell (desktop)',
    )
    expect(formatShellInfoLine(snapshot)).not.toContain('input default')
  })
})
