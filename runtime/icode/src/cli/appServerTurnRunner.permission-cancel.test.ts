import { describe, it, expect, spyOn } from 'bun:test'
import * as queryEngineModule from '../QueryEngine.js'
import * as modelModule from '../utils/model/model.js'
import * as permissionsModule from '../utils/permissions/permissions.js'
import type { DaemonRuntime } from './appServerTurnRunner.js'
import { createProductionTurnRunner } from './appServerTurnRunner.js'

/**
 * bugs#1365 续：审批请求的终态唯一性。
 *
 * 内核单方面放弃一条待批审批（turn/子任务中断、回填超时）时，必须发 `permission_cancel` 告诉宿主。
 * 缺了它宿主无从区分「还在等」与「已放弃」，死卡就一直排在审批队列里——用户点掉一张、下一张长相
 * 几乎相同的补位，表现为「点了允许卡片不消失」，真正在等的那条被埋在后面 → turn 盲等。
 *
 * 对偶方向同样要守：宿主已经回填过的请求**不能**再撤——那会把一次正常审批也变成 UI 上的撤销事件。
 */

function makeRuntime(): DaemonRuntime {
  return {
    commands: [] as never,
    baseTools: [],
    agents: [] as never,
    toolPermissionContext: { mode: 'default' } as never,
    mcp: { clients: [], tools: [], commands: [] } as never,
    bootstrapCwd: '/tmp/permission-cancel-test',
  }
}

/**
 * 跑一轮 runTurn 把 ask() 的入参截下来，取出内核装配好的 canUseTool。
 * canUseTool 只在 ask() 调用点暴露，没有别的公开入口。
 */
async function captureCanUseTool(
  threadId: string,
  emit: (tid: string, ev: Record<string, unknown>) => void,
): Promise<{
  canUseTool: (...args: never[]) => Promise<unknown>
  runner: ReturnType<typeof createProductionTurnRunner>
}> {
  let captured: Record<string, unknown> | null = null
  const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* (
    opts: Record<string, unknown>,
  ) {
    captured = opts
  }) as never)
  // 与既有用例同因：ask() 被桩成立刻完成后 runTurn 会走收尾的模型解析，干净环境下会抛。
  const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation((() => 'claude-sonnet-5') as never)
  const runner = createProductionTurnRunner(makeRuntime(), emit as never)
  try {
    for await (const _ev of runner.runTurn({ threadId, text: 'hi', abortController: new AbortController() } as never)) {
      // drain
    }
  } finally {
    askSpy.mockRestore()
    modelSpy.mockRestore()
  }
  const canUseTool = (captured as Record<string, unknown> | null)?.canUseTool
  if (typeof canUseTool !== 'function') throw new Error('ask() 未收到 canUseTool —— 装配链已变，测试需同步')
  return { canUseTool: canUseTool as (...args: never[]) => Promise<unknown>, runner }
}

/** hasPermissionsToUseTool 桩成 'ask'：只有走审批分支才会挂 pending + 发 permission_request。 */
function stubAsk() {
  return spyOn(permissionsModule, 'hasPermissionsToUseTool').mockImplementation(
    (async () => ({ behavior: 'ask' })) as never,
  )
}

const fakeTool = { name: 'Edit', inputSchema: undefined } as never

describe('permission_cancel：内核放弃待批审批时通知宿主 (bugs#1365)', () => {
  it('turn/子任务中断 → 发 permission_cancel(reason=aborted) 且决策落 deny', async () => {
    const emitted: Record<string, unknown>[] = []
    const { canUseTool } = await captureCanUseTool('tid-abort', (_tid, ev) => emitted.push(ev))
    const askStub = stubAsk()
    try {
      const abortController = new AbortController()
      const ctx = { abortController } as never
      const decisionPromise = canUseTool(fakeTool, {} as never, ctx, {} as never, 'tu-1' as never)

      // 挂起期间应已发出 permission_request，尚未有 cancel
      await Promise.resolve()
      expect(emitted.filter((e) => e.type === 'permission_request')).toHaveLength(1)
      expect(emitted.filter((e) => e.type === 'permission_cancel')).toHaveLength(0)
      const requestId = emitted.find((e) => e.type === 'permission_request')?.requestId

      abortController.abort('interrupt')
      const decision = (await decisionPromise) as { behavior: string }

      const cancels = emitted.filter((e) => e.type === 'permission_cancel')
      expect(cancels).toHaveLength(1)
      // requestId 必须与请求同源：宿主靠它定位要撤哪张卡，对不上等于撤不掉
      expect(cancels[0]?.requestId).toBe(requestId)
      expect(cancels[0]?.reason).toBe('aborted')
      expect(decision.behavior).toBe('deny')
    } finally {
      askStub.mockRestore()
    }
  })

  it('宿主已回填 → 不发 permission_cancel（终态唯一，正常审批不得被撤）', async () => {
    const emitted: Record<string, unknown>[] = []
    const { canUseTool, runner } = await captureCanUseTool('tid-respond', (_tid, ev) => emitted.push(ev))
    const askStub = stubAsk()
    try {
      const abortController = new AbortController()
      const decisionPromise = canUseTool(fakeTool, {} as never, { abortController } as never, {} as never, 'tu-2' as never)
      await Promise.resolve()
      const requestId = String(emitted.find((e) => e.type === 'permission_request')?.requestId)

      // 与生产同路径：dispatch 收到 permission/respond → respondPermission 解 pending
      runner.respondPermission('tid-respond', requestId, 'allow')
      await decisionPromise

      expect(emitted.filter((e) => e.type === 'permission_cancel')).toHaveLength(0)

      // 回填之后再 abort：pending 已摘，不得补发 cancel（否则宿主会撤掉一张已经处理完的卡）
      abortController.abort('interrupt')
      await Promise.resolve()
      expect(emitted.filter((e) => e.type === 'permission_cancel')).toHaveLength(0)
    } finally {
      askStub.mockRestore()
    }
  })
})
