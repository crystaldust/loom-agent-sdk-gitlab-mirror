import { afterEach, describe, expect, it } from 'bun:test'
import * as promptShellExecution from './promptShellExecution.js'
import type { ToolUseContext } from '../Tool.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './shell/shellCapabilities.js'
import {
  dualProviderSnapshot,
  noProviderSnapshot,
  powerShellOnlySnapshot,
  powerShellOptOutSnapshot,
} from './shell/shellCapabilities.testFixtures.js'

type PromptShellSelector = (
  shell: 'bash' | 'powershell' | undefined,
  snapshot: typeof dualProviderSnapshot,
) => 'bash' | 'powershell'

const selectPromptShellProvider = (
  promptShellExecution as typeof promptShellExecution & {
    selectPromptShellProvider?: PromptShellSelector
  }
).selectPromptShellProvider

const executeShellCommandsInPrompt =
  promptShellExecution.executeShellCommandsInPrompt

afterEach(() => {
  resetShellCapabilitiesForTests()
})

describe('selectPromptShellProvider', () => {
  it('keeps an explicit PowerShell skill on PowerShell', () => {
    expect(selectPromptShellProvider?.('powershell', dualProviderSnapshot)).toBe(
      'powershell',
    )
  })

  it('keeps an undeclared skill on Bash instead of following the model primary shell', () => {
    expect(() =>
      selectPromptShellProvider?.(undefined, powerShellOnlySnapshot),
    ).toThrow(/Bash.*install/i)
  })

  it('reports an unavailable explicit PowerShell provider without using Bash', () => {
    expect(() =>
      selectPromptShellProvider?.('powershell', noProviderSnapshot),
    ).toThrow(/PowerShell.*unavailable.*install/i)
  })

  it('reports a PowerShell opt-out instead of falling back to Bash', () => {
    expect(() =>
      selectPromptShellProvider?.('powershell', powerShellOptOutSnapshot),
    ).toThrow(/PowerShell.*disabled.*LOOM_USE_POWERSHELL_TOOL/i)
  })
})

describe('executeShellCommandsInPrompt', () => {
  it('returns plain prompt content without requiring the legacy Bash default', async () => {
    setShellCapabilitiesForTests(powerShellOnlySnapshot)

    await expect(
      executeShellCommandsInPrompt(
        'Plain skill instructions without embedded shell commands.',
        {} as ToolUseContext,
        'plain-skill',
      ),
    ).resolves.toBe('Plain skill instructions without embedded shell commands.')
  })
})
