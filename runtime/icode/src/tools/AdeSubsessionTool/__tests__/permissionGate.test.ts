import { describe, it, expect } from 'bun:test'
import { AdeSubsessionTool } from '../AdeSubsessionTool.js'
import { AskKnowledgeBaseTool } from '../../AskKnowledgeBaseTool/AskKnowledgeBaseTool.js'
import { hasPermissionsToUseTool } from '../../../utils/permissions/permissions.js'
import { getEmptyToolPermissionContext } from '../../../Tool.js'
import type { PermissionMode } from '../../../utils/permissions/PermissionMode.js'

// 权限门回归钉（评审 P1）：两个远端工具若漏写 checkPermissions，会继承 buildTool 默认的
// { behavior: 'allow' }，default/ask 模式下不弹审批直接访问 ADE 子会话 / 私有知识库。
// KB 工具与子会话工具同属一条远端链路、同一权限基线，故合并在此文件覆盖。

function makeContext(mode: PermissionMode) {
  const appState = {
    toolPermissionContext: { ...getEmptyToolPermissionContext(), mode },
  }
  return {
    abortController: new AbortController(),
    getAppState: () => appState,
  } as never
}

const STUB_ASSISTANT_MESSAGE = { message: { id: 'msg-test' } } as never

const CASES = [
  { tool: AdeSubsessionTool, input: { prompt: 'q' } },
  { tool: AskKnowledgeBaseTool, input: { query: 'q' } },
] as const

describe('远端工具权限门（default 弹审批 / bypass 放行）', () => {
  for (const { tool, input } of CASES) {
    it(`${tool.name}: checkPermissions 显式 passthrough，不吃默认 allow`, async () => {
      const result = await tool.checkPermissions(
        input as never,
        makeContext('default'),
      )
      expect(result.behavior).toBe('passthrough')
    })

    it(`${tool.name}: default 模式经权限链收敛为 ask`, async () => {
      const decision = await hasPermissionsToUseTool(
        tool as never,
        input as never,
        makeContext('default'),
        STUB_ASSISTANT_MESSAGE,
        'toolu_test',
      )
      expect(decision.behavior).toBe('ask')
    })

    it(`${tool.name}: bypassPermissions 模式照常放行`, async () => {
      const decision = await hasPermissionsToUseTool(
        tool as never,
        input as never,
        makeContext('bypassPermissions'),
        STUB_ASSISTANT_MESSAGE,
        'toolu_test',
      )
      expect(decision.behavior).toBe('allow')
    })
  }
})
