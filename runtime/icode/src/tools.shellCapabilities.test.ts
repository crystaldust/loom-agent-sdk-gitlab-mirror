import { afterEach, describe, expect, it } from 'bun:test'
import { getEmptyToolPermissionContext } from './Tool.js'
import {
  getAllBaseTools,
  getPotentialShellTools,
  getTools,
  getToolsForDefaultPreset,
} from './tools.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './utils/shell/shellCapabilities.js'
import {
  dualProviderSnapshot,
  noProviderSnapshot,
  powerShellOnlySnapshot,
} from './utils/shell/shellCapabilities.testFixtures.js'

const simpleMode = process.env.LOOM_SIMPLE
const apiKey = process.env.LOOM_API_API_KEY

afterEach(() => {
  resetShellCapabilitiesForTests()
  if (simpleMode === undefined) {
    delete process.env.LOOM_SIMPLE
  } else {
    process.env.LOOM_SIMPLE = simpleMode
  }
  if (apiKey === undefined) {
    delete process.env.LOOM_API_API_KEY
  } else {
    process.env.LOOM_API_API_KEY = apiKey
  }
})

describe('getTools shell capabilities', () => {
  it('exposes PowerShell instead of Bash in simple mode for a PowerShell-only Windows session', () => {
    process.env.LOOM_SIMPLE = '1'
    setShellCapabilitiesForTests(powerShellOnlySnapshot)

    expect(getTools(getEmptyToolPermissionContext()).map(tool => tool.name)).toEqual(
      expect.arrayContaining(['PowerShell', 'Read', 'Edit']),
    )
    expect(getTools(getEmptyToolPermissionContext()).map(tool => tool.name)).not.toContain(
      'Bash',
    )
  })

  it('exposes only the primary shell in simple mode when both Windows providers are available', () => {
    process.env.LOOM_SIMPLE = '1'
    setShellCapabilitiesForTests(dualProviderSnapshot)

    const names = getTools(getEmptyToolPermissionContext()).map(tool => tool.name)

    expect(names.filter(name => name === 'Bash' || name === 'PowerShell')).toEqual([
      'PowerShell',
    ])
  })

  it('keeps the exhaustive base definition readable before capabilities initialize', () => {
    resetShellCapabilitiesForTests()

    expect(() => getAllBaseTools()).not.toThrow()
    expect(getPotentialShellTools('win32').map(tool => tool.name)).toEqual(
      expect.arrayContaining(['Bash', 'PowerShell']),
    )
    expect(getPotentialShellTools('darwin').map(tool => tool.name)).toEqual([
      'Bash',
    ])
  })

  it('filters the default preset from the initialized snapshot', () => {
    process.env.LOOM_API_API_KEY = 'test-key'
    setShellCapabilitiesForTests(powerShellOnlySnapshot)

    const names = getToolsForDefaultPreset()
    expect(names).toContain('PowerShell')
    expect(names).not.toContain('Bash')
  })

  it('keeps only Read and Edit in simple mode when no shell provider is available', () => {
    process.env.LOOM_SIMPLE = '1'
    setShellCapabilitiesForTests(noProviderSnapshot)

    expect(getTools(getEmptyToolPermissionContext()).map(tool => tool.name)).toEqual([
      'Read',
      'Edit',
    ])
  })
})
