import { afterEach, describe, expect, it } from 'bun:test'
import type { ProcessUserInputContext } from './processUserInput.js'
import { processBashCommand } from './processBashCommand.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../shell/shellCapabilities.js'
import {
  powerShellOnlySnapshot,
  powerShellOptOutSnapshot,
} from '../shell/shellCapabilities.testFixtures.js'

afterEach(() => {
  resetShellCapabilitiesForTests()
})

describe('processBashCommand', () => {
  it('returns an actionable error when the configured input shell is unavailable', async () => {
    setShellCapabilitiesForTests({
      ...powerShellOnlySnapshot,
      inputDefault: {
        available: false,
        requested: 'bash',
        source: 'setting',
      },
    })

    const result = await processBashCommand(
      'echo should-not-run',
      [],
      [],
      { options: { verbose: false } } as ProcessUserInputContext,
      () => {},
    )

    expect(result.shouldQuery).toBe(false)
    expect(result.messages.at(-1)).toMatchObject({
      message: {
        content: expect.stringContaining(
          'configured bash shell is unavailable',
        ),
      },
    })
  })

  it('reports a PowerShell opt-out without claiming the provider is missing', async () => {
    setShellCapabilitiesForTests({
      ...powerShellOptOutSnapshot,
      inputDefault: {
        available: false,
        requested: 'powershell',
        source: 'setting',
      },
    })

    const result = await processBashCommand(
      'Write-Output should-not-run',
      [],
      [],
      { options: { verbose: false } } as ProcessUserInputContext,
      () => {},
    )

    expect(result.messages.at(-1)).toMatchObject({
      message: {
        content: expect.stringContaining(
          'PowerShell is disabled by LOOM_USE_POWERSHELL_TOOL',
        ),
      },
    })
  })
})
