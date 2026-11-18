import { describe, it, expect, spyOn, afterAll } from 'bun:test'
import type { DaemonRuntime } from './appServerTurnRunner.js'
import * as commandsModule from '../commands.js'
import * as agentsModule from '../tools/AgentTool/loadAgentsDir.js'
import { createProductionTurnRunner } from './appServerTurnRunner.js'
import { AppServerNormalizer } from './appServerNormalizer.js'

/**
 * 隐藏级过滤的**两条下发线等价**守护（spec 2026-07-27 §4.3）。
 *
 * GUI 宿主的斜杠菜单有两个来源：启动时的 system_init（经 normalizer 出口）与用户改磁盘后的
 * thread/reloadCommands（JSON-RPC 响应，不经 normalizer）。两条线各写一份过滤条件是这类清单最典型的
 * 漂移源——改了一条另一条还在下发，菜单表现取决于走的是启动还是 reload 路径。本文件对同一份输入
 * 分别驱动两条线并断言结果一致。
 *
 * spyOn + afterAll mockRestore（不用 mock.module：后者进程级生效且永不还原，会污染同进程后续测试文件）。
 */

// 同一份混合输入喂两条线：内置隐藏项 / 内置保留项 / 与隐藏项同名的用户 skill / 剔除项 / MCP prompt。
const MIXED_COMMANDS = [
  { name: 'config', description: 'Open config panel', userInvocable: true },
  { name: 'vim', description: 'Toggle vim mode', userInvocable: true },
  { name: 'compact', description: 'Compact context', userInvocable: true },
  { name: 'agents', description: 'Manage agents', userInvocable: true },
  { name: 'config', description: '我自己写的 config skill', loadedFrom: 'skills', userInvocable: true },
  { name: 'exit', description: 'Exit the REPL', userInvocable: true },
  // MCP prompt：两条线的 source 推导已统一（!456 把 mcp 分支收进 mapCommandSource，reloadCommands
  // 的特判随之删掉），两条线一致地给出 'mcp'。第二道保险是命令名恒带 mcp__<server>__ 前缀
  // （services/mcp/client.ts），与隐藏清单里的裸名字不可能相等。
  // 这条 fixture 钉的是结论而非当时的实现：哪条线都不许把 MCP 命令摘掉。
  { name: 'mcp__srv__config', description: 'MCP prompt 恰好叫 config', source: 'mcp', userInvocable: true },
]

const spies = [
  spyOn(commandsModule, 'getCommands').mockImplementation((async (_cwd: string) => MIXED_COMMANDS) as never),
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
    // 故意给一个与当前 cwd 不同的 bootstrapCwd，逼 runner 走 getCommandsForCwd 懒加载（即桩数据）。
    commands: [] as never,
    baseTools: [],
    agents: [] as never,
    toolPermissionContext: { mode: 'default' } as never,
    mcp: { clients: [], tools: [], commands: [] } as never,
    bootstrapCwd: '/seed-cwd-not-current',
  }
}

describe('隐藏级过滤：thread/reloadCommands 下发线', () => {
  it('摘掉内置隐藏项，保留普通内置命令与同名用户 skill', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    const { commands } = await runner.reloadCommands()

    const builtinNames = commands.filter((c) => c.source === 'builtin').map((c) => c.name)
    expect(builtinNames).not.toContain('config')
    expect(builtinNames).not.toContain('vim')
    expect(builtinNames).toContain('compact')
    // 「GUI 有意义、只是没实现」的命令留在菜单里
    expect(builtinNames).toContain('agents')
    // 同名用户 skill 不连坐
    expect(commands.some((c) => c.name === 'config' && c.source === 'user-skill')).toBe(true)
    // 剔除级在命令池加载处已生效，隐藏级之前就没了
    expect(commands.some((c) => c.name === 'exit')).toBe(false)
    // MCP prompt 不受隐藏级影响
    expect(commands.some((c) => c.name === 'mcp__srv__config')).toBe(true)
  })
})

describe('隐藏级过滤：system_init 下发线（normalizer 出口）', () => {
  it('与 reloadCommands 同口径：摘内置隐藏项、留内置保留项与同名用户 skill', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
    const out = n.process({
      type: 'system',
      subtype: 'init',
      session_id: 's1',
      model: 'm1',
      tools: [],
      slash_commands: [
        { name: 'config', description: 'Open config panel', source: 'builtin' },
        { name: 'vim', description: 'Toggle vim mode', source: 'builtin' },
        { name: 'compact', description: 'Compact context', source: 'builtin' },
        { name: 'agents', description: 'Manage agents', source: 'builtin' },
        { name: 'config', description: '我自己写的 config skill', source: 'user-skill' },
        // MCP prompt 在这条线上同样是 'mcp'（!456 后 mapCommandSource 有 mcp 分支）——
        // 喂 'builtin' 就成了钉一个真实链路已不可能产出的输入。
        { name: 'mcp__srv__config', description: 'MCP prompt 恰好叫 config', source: 'mcp' },
      ],
    })

    const init = out.find((e) => e.type === 'system_init')
    expect(init).toBeDefined()
    const cmds = (init as { slashCommands: Array<{ name: string; source: string }> }).slashCommands
    const builtinNames = cmds.filter((c) => c.source === 'builtin').map((c) => c.name)
    expect(builtinNames).not.toContain('config')
    expect(builtinNames).not.toContain('vim')
    expect(builtinNames).toContain('compact')
    expect(builtinNames).toContain('agents')
    expect(cmds.some((c) => c.name === 'config' && c.source === 'user-skill')).toBe(true)
    expect(cmds.some((c) => c.name === 'mcp__srv__config')).toBe(true)
  })
})
