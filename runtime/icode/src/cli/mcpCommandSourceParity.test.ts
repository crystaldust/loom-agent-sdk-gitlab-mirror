import { describe, it, expect, spyOn, afterAll } from 'bun:test'
import type { DaemonRuntime } from './appServerTurnRunner.js'
import * as commandsModule from '../commands.js'
import * as agentsModule from '../tools/AgentTool/loadAgentsDir.js'
import { createProductionTurnRunner } from './appServerTurnRunner.js'
import { mapCommandSource } from '../utils/messages/systemInit.js'

/**
 * 回归守护：MCP slash 命令在 reload 后从宿主菜单消失。
 *
 * 两条下发线（启动的 system_init / 用户改磁盘后的 thread/reloadCommands）必须对同一条命令给出
 * **同一个 source**。原缺陷是 reloadCommands 自己写死了 `source === 'mcp' ? 'mcp' : mapCommandSource(c)`
 * 特判，而 system_init 走的 mapCommandSource 没有 mcp 分支 → 同一条 MCP 命令一条线报 'mcp'、
 * 另一条报 'builtin'，宿主按 source 过滤时只在 reload 后把它们丢掉。
 *
 * spyOn + afterAll mockRestore（不用 mock.module：后者进程级生效且永不还原，会污染同进程后续测试文件）。
 */

const MCP_COMMAND = {
  name: 'mcp__srv__deploy',
  description: 'MCP server 暴露的 prompt',
  source: 'mcp',
  userInvocable: true,
}

const spies = [
  spyOn(commandsModule, 'getCommands').mockImplementation((async (_cwd: string) => []) as never),
  spyOn(commandsModule, 'getCommandName').mockImplementation(((c: { name: string }) => c.name) as never),
  spyOn(commandsModule, 'clearCommandsCache').mockImplementation((() => {}) as never),
  spyOn(agentsModule, 'getAgentDefinitionsWithOverrides').mockImplementation((async (_cwd: string) => ({
    activeAgents: [],
  })) as never),
  spyOn(agentsModule, 'clearAgentDefinitionsCache').mockImplementation((() => {}) as never),
]

afterAll(() => {
  for (const s of spies) s.mockRestore()
})

function makeRuntime(): DaemonRuntime {
  return {
    commands: [] as never,
    baseTools: [],
    agents: [] as never,
    toolPermissionContext: { mode: 'default' } as never,
    // daemon 级 MCP slash 命令：runTurn / reloadCommands 都从这里并入
    mcp: { clients: [], tools: [], commands: [MCP_COMMAND] } as never,
    bootstrapCwd: '/seed-cwd-not-current',
  }
}

describe('MCP slash 命令的 source 两条下发线一致', () => {
  it('thread/reloadCommands 下发 source=mcp', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    const { commands } = await runner.reloadCommands()

    const entry = commands.find((c) => c.name === MCP_COMMAND.name)
    expect(entry).toBeDefined()
    expect(entry!.source).toBe('mcp')
  })

  it('system_init 线（mapCommandSource）对同一条命令给出同一个 source', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    const { commands } = await runner.reloadCommands()
    const reloadSource = commands.find((c) => c.name === MCP_COMMAND.name)!.source

    // buildSystemInitMessage 的 slash_commands 映射即 mapCommandSource(c)
    expect(mapCommandSource(MCP_COMMAND)).toBe(reloadSource)
  })
})
