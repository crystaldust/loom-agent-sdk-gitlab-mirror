import { describe, it, expect } from 'bun:test'
import { ASYNC_AGENT_ALLOWED_TOOLS } from '../../../constants/tools.js'
import { getAllBaseTools } from '../../../tools.js'
import { AdeSubsessionTool } from '../AdeSubsessionTool.js'
import { ADE_SUBSESSION_TOOL_NAME } from '../constants.js'

describe('ade_subsession 注册', () => {
  it('在 getAllBaseTools 里', () => {
    expect(getAllBaseTools().some((t) => t.name === ADE_SUBSESSION_TOOL_NAME)).toBe(true)
  })
  it('在 ASYNC_AGENT_ALLOWED_TOOLS（子 agent 可用，本特性 1 对 n 并行的前提）', () => {
    expect(ASYNC_AGENT_ALLOWED_TOOLS.has(ADE_SUBSESSION_TOOL_NAME)).toBe(true)
  })

  it('保留通用 ACP 说明，不枚举外部系统品牌', async () => {
    expect(AdeSubsessionTool.searchHint).toBe(
      'create a server-side subsession via ACP and ask it a question',
    )
    expect(await AdeSubsessionTool.description()).toBe(
      '创建服务端子会话（ACP）并提问；仅在技能明确指示需要时调用，普通任务不调用。',
    )
    expect(await AdeSubsessionTool.prompt({} as never)).toBe(
      '创建服务端子会话（ACP）并提问。仅在技能明确指示需要服务端子会话时调用。',
    )
  })
})
