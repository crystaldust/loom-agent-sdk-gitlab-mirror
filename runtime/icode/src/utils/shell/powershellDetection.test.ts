import { describe, expect, it } from 'bun:test'
import {
  collectPowerShellCandidatesWithDeps,
  getKnownPowerShellPaths,
  inferPowerShellEdition,
  type PowerShellCandidateDeps,
} from './powershellDetection.js'

function makeDeps(
  over: Partial<PowerShellCandidateDeps>,
): PowerShellCandidateDeps {
  return {
    pathExists: () => false,
    which: () => null,
    cwd: 'C:\\workspace',
    knownPwshPaths: [],
    knownWindowsPowerShellPaths: [],
    ...over,
  }
}

describe('collectPowerShellCandidatesWithDeps', () => {
  it('orders PATH pwsh, known pwsh, PATH powershell, then known Windows PowerShell', () => {
    const result = collectPowerShellCandidatesWithDeps(
      makeDeps({
        which: command =>
          command === 'pwsh'
            ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
            : 'C:\\workspace\\powershell.exe',
        knownPwshPaths: ['C:\\Known\\pwsh.exe'],
        knownWindowsPowerShellPaths: [
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ],
        pathExists: candidate => candidate !== 'C:\\Known\\pwsh.exe',
      }),
    )

    expect(result.map(candidate => [candidate.source, candidate.path, candidate.edition])).toEqual([
      ['path', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'core'],
      [
        'known-location',
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        'desktop',
      ],
    ])
  })

  it('rejects PATH candidates inside CWD and de-duplicates Windows paths case-insensitively', () => {
    const result = collectPowerShellCandidatesWithDeps(
      makeDeps({
        which: command =>
          command === 'pwsh'
            ? 'C:\\workspace\\pwsh.exe'
            : 'C:\\WORKSPACE\\powershell.exe',
        knownPwshPaths: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
        knownWindowsPowerShellPaths: ['c:\\program files\\powershell\\7\\PWSH.EXE'],
        pathExists: () => true,
      }),
    )

    expect(result.map(candidate => [candidate.source, candidate.path, candidate.edition])).toEqual([
      ['known-location', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'core'],
    ])
  })
})

describe('getKnownPowerShellPaths', () => {
  it('derives PowerShell locations from Program Files and SystemRoot', () => {
    expect(
      getKnownPowerShellPaths({
        ProgramFiles: 'D:\\Apps',
        'ProgramFiles(x86)': 'E:\\Legacy Apps',
        SystemRoot: 'F:\\Windows',
      }),
    ).toEqual({
      pwsh: [
        'D:\\Apps\\PowerShell\\7\\pwsh.exe',
        'E:\\Legacy Apps\\PowerShell\\7\\pwsh.exe',
      ],
      windowsPowerShell: [
        'F:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        'F:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe',
      ],
    })
  })
})

describe('inferPowerShellEdition', () => {
  it('distinguishes pwsh from Windows PowerShell by executable basename', () => {
    expect(inferPowerShellEdition('/opt/microsoft/powershell/7/pwsh')).toBe(
      'core',
    )
    expect(
      inferPowerShellEdition(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ),
    ).toBe('desktop')
  })
})
