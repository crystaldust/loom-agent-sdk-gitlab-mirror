import { afterEach, describe, expect, it } from 'bun:test'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './shellCapabilities.js'
import {
  dualProviderSnapshot,
  noProviderSnapshot,
  powerShellOnlySnapshot,
} from './shellCapabilities.testFixtures.js'
import {
  filterUnavailableShellTools,
  isShellToolAvailable,
} from './shellToolUtils.js'
import { BashTool } from '../../tools/BashTool/BashTool.js'
import { PowerShellTool } from '../../tools/PowerShellTool/PowerShellTool.js'

afterEach(() => {
  resetShellCapabilitiesForTests()
})

describe('isShellToolAvailable', () => {
  it('uses the initialized capability snapshot instead of the current host environment', () => {
    setShellCapabilitiesForTests(powerShellOnlySnapshot)

    expect(isShellToolAvailable('PowerShell')).toBe(true)
  })
})

describe('filterUnavailableShellTools', () => {
  it('removes Bash from a PowerShell-only Windows tool pool', () => {
    expect(
      filterUnavailableShellTools(
        [BashTool, PowerShellTool],
        powerShellOnlySnapshot,
      ).map(tool => tool.name),
    ).toEqual(['PowerShell'])
  })

  it('keeps both providers when both are available', () => {
    expect(
      filterUnavailableShellTools(
        [BashTool, PowerShellTool],
        dualProviderSnapshot,
      ).map(tool => tool.name),
    ).toEqual(['Bash', 'PowerShell'])
  })

  it('removes every shell tool when neither provider is available', () => {
    expect(
      filterUnavailableShellTools(
        [BashTool, PowerShellTool],
        noProviderSnapshot,
      ),
    ).toEqual([])
    expect(isShellToolAvailable('Bash', noProviderSnapshot)).toBe(false)
    expect(isShellToolAvailable('PowerShell', noProviderSnapshot)).toBe(false)
  })
})
