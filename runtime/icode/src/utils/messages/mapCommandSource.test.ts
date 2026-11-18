import { describe, it, expect } from 'bun:test'
import { mapCommandSource } from './systemInit.js'

/**
 * 命令来源归一化的 SSOT 守护。
 *
 * mcp 分支的由来（回归）：MCP prompt 命令带 `source: 'mcp'`，而本函数原先没有 mcp 分支、会
 * fall-through 成 'builtin'。两条下发线一条走本函数（system_init）、另一条自己写死了 mcp 特判
 * （thread/reloadCommands），于是同一条命令两条线 source 不一致 → 宿主按 source 过滤时表现取决于
 * 走启动还是 reload 路径：MCP 斜杠命令在 reload 后从 VSCode 菜单里凭空消失。
 */
describe('mapCommandSource', () => {
  it('MCP prompt 命令映成 mcp（不再 fall-through 成 builtin）', () => {
    expect(mapCommandSource({ name: 'mcp__srv__deploy', source: 'mcp' })).toBe('mcp')
  })

  it('mcp 优先级最高：带 loadedFrom 也不被改写', () => {
    // MCP 命令由 client.ts 直接构造，理论上不带 loadedFrom；这里钉死优先级避免将来加字段时回归
    expect(mapCommandSource({ name: 'x', source: 'mcp', loadedFrom: 'skills' })).toBe('mcp')
  })

  it('其余来源映射不变（mcp 分支不许顺手改动既有优先级）', () => {
    expect(mapCommandSource({ name: 'a', loadedFrom: 'loom' })).toBe('loom-skill')
    expect(mapCommandSource({ name: 'a', loadedFrom: 'plugin-skill' })).toBe('plugin-skill')
    expect(mapCommandSource({ name: 'a', source: 'plugin' })).toBe('plugin')
    expect(mapCommandSource({ name: 'a', source: 'bundled' })).toBe('bundled')
    expect(mapCommandSource({ name: 'a', loadedFrom: 'managed' })).toBe('managed-skill')
    expect(mapCommandSource({ name: 'a', loadedFrom: 'skills' })).toBe('user-skill')
    expect(mapCommandSource({ name: 'a', loadedFrom: 'commands_DEPRECATED' })).toBe('user-skill')
    expect(mapCommandSource({ name: 'a' })).toBe('builtin')
  })
})
