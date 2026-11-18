import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { buildBlockedToolResultMessage } from './query.js'

describe('buildBlockedToolResultMessage', () => {
  test('合成 is_error tool_result，文案含规则', () => {
    const msg = buildBlockedToolResultMessage(
      { id: 'tu_1', name: 'Bash', input: { command: 'rm -rf /' }, type: 'tool_use' } as any,
      { matchedRule: 'rm -rf' },
      '11111111-2222-3333-4444-555555555555',
    )
    expect(msg.type).toBe('user')
    const content = msg.message.content as Array<{
      type: string
      tool_use_id?: string
      is_error?: boolean
      content?: string
    }>
    expect(content).toHaveLength(1)
    expect(content[0]!.type).toBe('tool_result')
    expect(content[0]!.tool_use_id).toBe('tu_1')
    expect(content[0]!.is_error).toBe(true)
    expect(content[0]!.content).toBe('该命令命中企业命令黑名单（规则：rm -rf），已被拦截。')
  })

  test('归属 uuid 原样落到 sourceToolAssistantUUID（并行 tool_use 靠它配对各自的 assistant）', () => {
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const msg = buildBlockedToolResultMessage(
      { id: 'tu_2', name: 'Bash', input: {}, type: 'tool_use' } as any,
      { matchedRule: 'curl' },
      uuid,
    )
    expect((msg as unknown as { sourceToolAssistantUUID?: string }).sourceToolAssistantUUID).toBe(uuid)
  })
})

/**
 * 源码级守护（spec 2026-08-04-blacklist-verdict-passthrough-design §5.4-6）。
 *
 * queryLoop 的分流接线跑一遍需要 mock 整条 LLM 请求链，成本高且脆；而这几条不变式一旦被
 * 「顺手还原」就静默失效（fork 规则依赖守护测试，同 EnterPlanModeTool/disabled.test.ts 先例）：
 * 互斥被删 → GrowthBook 远程开 gate 后工具在流中途执行、verdict 流尾才到，黑名单整体击穿；
 * 分流挪到 runTools 之后 → 被拦命令已经跑完；归属改回 at(-1) → transcript DAG 错挂。
 */
describe('queryLoop 黑名单接线守护（源码断言）', () => {
  const src = readFileSync(join(import.meta.dir, 'query.ts'), 'utf8')

  test('流式工具执行与 verdict 能力互斥仍在', () => {
    expect(src).toContain(
      'config.gates.streamingToolExecution && !isBlacklistVerdictCapabilityEnabled()',
    )
  })

  test('partitionBlockedToolUses 调用点早于 runTools', () => {
    const partitionAt = src.indexOf('partitionBlockedToolUses(')
    const runToolsAt = src.indexOf('runTools(allowedToolUseBlocks')
    expect(partitionAt).toBeGreaterThan(-1)
    expect(runToolsAt).toBeGreaterThan(-1)
    expect(partitionAt).toBeLessThan(runToolsAt)
  })

  test('runTools 只收 allowed 块（被拦截的绝不进执行器）', () => {
    expect(src).not.toContain('runTools(toolUseBlocks')
  })

  test('blocked result 归属按承载它的 assistant 消息（共享归属规则），不取 at(-1)', () => {
    expect(src).toContain('findOwningAssistantMessage(assistantMessages, block.id)')
    expect(src).not.toContain("assistantMessages.at(-1)?.uuid ?? ''")
  })

  test('全部命中路径经 handleStopHooks 收尾，不就地 return', () => {
    // 断真实调用点（`yield* handleStopHooks(`）而非注释里的字面量
    const blockedBranchAt = src.indexOf('allowedToolUseBlocks.length === 0')
    const stopHooksCallAt = src.indexOf('yield* handleStopHooks(', blockedBranchAt)
    const nextReturnAt = src.indexOf("      return { reason: 'completed' }", blockedBranchAt)
    expect(blockedBranchAt).toBeGreaterThan(-1)
    expect(stopHooksCallAt).toBeGreaterThan(-1)
    expect(stopHooksCallAt).toBeLessThan(nextReturnAt)
  })

  test('全拦分支补齐 query_tool_execution_end 检查点（profiler 配对不悬空）', () => {
    const blockedBranchAt = src.indexOf('allowedToolUseBlocks.length === 0')
    const endCheckpointAt = src.indexOf("queryCheckpoint('query_tool_execution_end')", blockedBranchAt)
    const stopHooksCallAt = src.indexOf('yield* handleStopHooks(', blockedBranchAt)
    expect(endCheckpointAt).toBeGreaterThan(-1)
    expect(endCheckpointAt).toBeLessThan(stopHooksCallAt)
  })

  test('全拦收尾把拦截 result 传入 stop-hook 上下文（防悬空 tool_use 被补成 internal error）', () => {
    const blockedBranchAt = src.indexOf('allowedToolUseBlocks.length === 0')
    const stopHookActiveArgAt = src.indexOf('stopHookActive,', blockedBranchAt)
    expect(stopHookActiveArgAt).toBeGreaterThan(-1)
    expect(src.slice(stopHookActiveArgAt, stopHookActiveArgAt + 80)).toContain('toolResults,')
  })

  test('主会话走 emitUserNotice 唯一出口，子代理走 assistant 文本', () => {
    // 宿主类分派归 emitUserNotice 内部（spec 2026-08-05-tui-error-notice-visibility）：
    // 调用点自己判 getIsNonInteractiveSession 正是被塌缩掉的形态，别让它长回来
    expect(src).toContain('emitUserNotice(shellBlacklistBlockedNotice(blockedRules))')
    expect(src).not.toContain('enqueueSdkEvent(shellBlacklistBlockedNotice')
    expect(src).toContain('子代理任务已停止')
  })

  test('停止信号晚于 handleStopHooks 且受 blockedTurnEnded 门控（blocking 续跑时不发）', () => {
    // 早发会让 Stop hook blocking 续跑时横幅当场变成谎言，重入轮还会再发一条
    const blockedBranchAt = src.indexOf('allowedToolUseBlocks.length === 0')
    const stopHooksCallAt = src.indexOf('yield* handleStopHooks(', blockedBranchAt)
    const gateAt = src.indexOf('const blockedTurnEnded', blockedBranchAt)
    const noticeAt = src.indexOf('shellBlacklistBlockedNotice(blockedRules)', blockedBranchAt)
    expect(gateAt).toBeGreaterThan(stopHooksCallAt)
    expect(noticeAt).toBeGreaterThan(gateAt)
    expect(src.slice(gateAt, noticeAt)).toContain('blockingErrors.length === 0')
  })

  test('全拦分支在收尾前复查 abort（用户中断不被伪装成策略停止）', () => {
    const blockedBranchAt = src.indexOf('allowedToolUseBlocks.length === 0')
    const abortCheckAt = src.indexOf(
      'toolUseContext.abortController.signal.aborted',
      blockedBranchAt,
    )
    const stopHooksCallAt = src.indexOf('yield* handleStopHooks(', blockedBranchAt)
    expect(abortCheckAt).toBeGreaterThan(-1)
    expect(abortCheckAt).toBeLessThan(stopHooksCallAt)
    expect(src.slice(abortCheckAt, stopHooksCallAt)).toContain("reason: 'aborted_tools'")
  })

  test('策略 deny 走 logPermissionDecision 统一入口 + 黑名单判别事件', () => {
    // 中心入口拿 tool_decision / denied_in_config / toolDecisions 登记；判别事件补 blockedBy
    expect(src).toContain('logPermissionDecision(')
    expect(src).toContain("logEvent('tengu_tool_use_can_use_tool_rejected'")
  })
})
