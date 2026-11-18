import { describe, expect, it } from 'bun:test'
import {
  ALL_AGENT_DISALLOWED_TOOLS,
  ASYNC_AGENT_ALLOWED_TOOLS,
} from '../../constants/tools.js'
import { getAllBaseTools } from '../../tools.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from './constants.js'

describe('external_capability_search 注册与 Agent 隔离', () => {
  it('在 getAllBaseTools 里', () => {
    expect(
      getAllBaseTools().some(
        tool => tool.name === EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME,
      ),
    ).toBe(true)
  })

  it('在 ALL_AGENT_DISALLOWED_TOOLS，且不在 ASYNC_AGENT_ALLOWED_TOOLS', () => {
    expect(
      ALL_AGENT_DISALLOWED_TOOLS.has(EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME),
    ).toBe(true)
    expect(
      ASYNC_AGENT_ALLOWED_TOOLS.has(EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME),
    ).toBe(false)
  })
})
