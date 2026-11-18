// AgentTool.js 必须先 import：agentToolUtils ↔ AgentTool 有既有的循环初始化，
// 直接 import agentToolUtils 会 `Cannot access 'agentToolResultSchema' before initialization`
// （与本测试无关的既有问题，progressForward.test.ts 同款先导 import 规避）。
import '../AgentTool.js'
import { describe, expect, it } from 'bun:test'
import { filterToolsForAgent } from '../agentToolUtils.js'
import { ASK_KNOWLEDGE_BASE_TOOL_NAME } from '../../AskKnowledgeBaseTool/constants.js'

/**
 * 不变式：v1 知识库检索仅主循环可用（基线 spec 2026-06-25 §5.1）。
 *
 * 回归：此前只靠 ask_knowledge_base 缺席 ASYNC_AGENT_ALLOWED_TOOLS 来维持，但该白名单只在
 * `isAsync` 分支生效 —— 同步子 agent 与自定义 agent 都能拿到 KB。（hook agent 的绕过由
 * AskKnowledgeBaseTool/__tests__/registration.test.ts 的 disallow-set 断言覆盖。）
 */
describe('ask_knowledge_base 对所有 agent 路径不可见', () => {
  const kb = { name: ASK_KNOWLEDGE_BASE_TOOL_NAME } as never
  const read = { name: 'Read' } as never
  const names = (tools: readonly { name: string }[]) => tools.map((t) => t.name)

  it('异步子 agent', () => {
    expect(names(filterToolsForAgent({ tools: [kb, read], isBuiltIn: true, isAsync: true }))).toEqual(['Read'])
  })

  it('同步子 agent（此前靠 async 白名单挡不住）', () => {
    expect(names(filterToolsForAgent({ tools: [kb, read], isBuiltIn: true, isAsync: false }))).toEqual(['Read'])
  })

  it('自定义 agent', () => {
    expect(names(filterToolsForAgent({ tools: [kb, read], isBuiltIn: false, isAsync: false }))).toEqual(['Read'])
  })

  it('plan 模式也不放行（只有 ExitPlanMode 走那条逃生口）', () => {
    expect(
      names(filterToolsForAgent({ tools: [kb, read], isBuiltIn: true, isAsync: false, permissionMode: 'plan' })),
    ).toEqual(['Read'])
  })

  it('非 KB 工具不受影响（Read 恒在，防误伤）', () => {
    expect(names(filterToolsForAgent({ tools: [read], isBuiltIn: true, isAsync: true }))).toEqual(['Read'])
  })
})
