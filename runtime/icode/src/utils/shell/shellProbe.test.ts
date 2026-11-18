import { describe, expect, it } from 'bun:test'
import {
  firstUsableShellCandidate,
  type ShellExecutableCandidate,
} from './shellProbe.js'

describe('firstUsableShellCandidate', () => {
  it('shares the deadline so each later probe receives only the remaining budget', async () => {
    let now = 1_000
    const seen: Array<{ file: string; args: string[]; timeoutMs: number }> = []
    const candidates: ShellExecutableCandidate[] = [
      {
        provider: 'powershell',
        path: 'C:\\bad\\pwsh.exe',
        source: 'path',
        edition: 'core',
      },
      {
        provider: 'powershell',
        path: 'C:\\Windows\\powershell.exe',
        source: 'known-location',
        edition: 'desktop',
      },
    ]

    const selected = await firstUsableShellCandidate(candidates, 4_000, {
      now: () => now,
      run: async (file, args, timeoutMs) => {
        seen.push({ file, args, timeoutMs })
        now += 1_200
        return file.includes('Windows')
      },
    })

    expect(selected?.path).toBe('C:\\Windows\\powershell.exe')
    expect(seen).toEqual([
      {
        file: 'C:\\bad\\pwsh.exe',
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Write-Output ok'],
        timeoutMs: 3_000,
      },
      {
        file: 'C:\\Windows\\powershell.exe',
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Write-Output ok'],
        timeoutMs: 1_800,
      },
    ])
  })

  it('does not start a process after the shared budget is exhausted', async () => {
    let calls = 0

    const selected = await firstUsableShellCandidate(
      [{ provider: 'bash', path: 'C:\\Git\\bash.exe', source: 'path' }],
      2_000,
      { now: () => 2_000, run: async () => { calls += 1; return true } },
    )

    expect(selected).toBeNull()
    expect(calls).toBe(0)
  })

  it('continues to the next candidate when one process probe throws', async () => {
    const selected = await firstUsableShellCandidate(
      [
        {
          provider: 'powershell',
          path: 'C:\\blocked\\pwsh.exe',
          source: 'path',
          edition: 'core',
        },
        {
          provider: 'powershell',
          path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          source: 'known-location',
          edition: 'desktop',
        },
      ],
      4_000,
      {
        now: () => 1_000,
        run: async file => {
          if (file.includes('blocked')) throw new Error('AppLocker denied')
          return true
        },
      },
    )

    expect(selected?.path).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    )
  })
})
