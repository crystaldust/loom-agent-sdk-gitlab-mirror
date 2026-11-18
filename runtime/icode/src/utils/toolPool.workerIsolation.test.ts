import { describe, expect, it } from 'bun:test'
import type { Tools } from '../Tool.js'
import { filterSessionDynamicToolsForWorker } from './toolPool.js'

describe('worker stable tool pool', () => {
  it('removes session-owned and main-loop-only discovery tools while retaining Read and ade_subsession', () => {
    const tools = [
      { name: 'Read' },
      { name: 'integration__calendar', isSessionDynamic: true },
      { name: 'external_capability_search' },
      { name: 'ask_knowledge_base' },
      { name: 'ade_subsession' },
    ] as Tools

    expect(
      filterSessionDynamicToolsForWorker(tools).map(tool => tool.name),
    ).toEqual(['Read', 'ade_subsession'])
  })
})
