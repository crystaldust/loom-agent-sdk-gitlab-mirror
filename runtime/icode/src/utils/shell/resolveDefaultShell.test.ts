import { afterEach, describe, expect, it } from 'bun:test'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './shellCapabilities.js'
import { powerShellOnlySnapshot } from './shellCapabilities.testFixtures.js'
import { resolveDefaultShell } from './resolveDefaultShell.js'

afterEach(() => {
  // The snapshot is process-scoped; later tests must initialize their own state.
  resetShellCapabilitiesForTests()
})

describe('resolveDefaultShell', () => {
  it('returns the unavailable configured input default from the shell capability snapshot', () => {
    setShellCapabilitiesForTests({
      ...powerShellOnlySnapshot,
      inputDefault: {
        available: false,
        requested: 'bash',
        source: 'setting',
      },
    })

    expect(resolveDefaultShell()).toEqual({
      available: false,
      requested: 'bash',
      source: 'setting',
    })
  })
})
