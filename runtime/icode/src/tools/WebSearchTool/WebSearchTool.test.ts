import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { getTools, getToolsForDefaultPreset } from '../../tools.js'
import * as providers from '../../utils/model/providers.js'
import * as model from '../../utils/model/model.js'
import { resetShellCapabilitiesForTests, setShellCapabilitiesForTests } from '../../utils/shell/shellCapabilities.js'
import { noProviderSnapshot } from '../../utils/shell/shellCapabilities.testFixtures.js'

let providerSpy: ReturnType<typeof spyOn> | undefined
let modelSpy: ReturnType<typeof spyOn> | undefined

beforeEach(() => {
  setShellCapabilitiesForTests(noProviderSnapshot)
})

afterEach(() => {
  resetShellCapabilitiesForTests()
  providerSpy?.mockRestore()
  modelSpy?.mockRestore()
})

describe('WebSearch disabled', () => {
  it.each(['firstParty', 'vertex', 'foundry', 'bedrock'] as const)(
    'excludes WebSearch from the default preset and runtime tool pool on %s',
    provider => {
      providerSpy = spyOn(providers, 'getAPIProvider').mockReturnValue(provider)
      modelSpy = spyOn(model, 'getMainLoopModel').mockReturnValue('claude-sonnet-4')

      expect(getToolsForDefaultPreset()).not.toContain('WebSearch')
      const tools = getTools(getEmptyToolPermissionContext())
      expect(tools.map(tool => tool.name)).not.toContain('WebSearch')
      expect(tools.map(tool => tool.name)).toContain('WebFetch')
    },
  )
})
