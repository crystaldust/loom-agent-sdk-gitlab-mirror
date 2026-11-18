import { describe, it, expect } from 'bun:test'
import {
  DAEMON_DISABLED_COMMANDS,
  DAEMON_HIDDEN_COMMANDS,
  isDaemonDisabledCommand,
  isDaemonDisabledCommandName,
  isDaemonHiddenSlashCommand,
} from './daemonCommandPolicy.js'
import { mapCommandSource } from '../utils/messages/systemInit.js'

/**
 * daemon slash 命令三级策略的语义守护（spec 2026-07-27）。
 * 两级判定都只吃「命令名 + 已归一化 source」，归一化由调用方在拿着内核 Command 对象时做一次；
 * 本文件把这条边界与「非 builtin 来源不连坐」钉死。
 */
describe('daemonCommandPolicy 剔除级（不可执行）', () => {
  it('内置 exit/quit/logout 命中，其余内置命令不命中', () => {
    expect(isDaemonDisabledCommand('exit', 'builtin')).toBe(true)
    expect(isDaemonDisabledCommand('quit', 'builtin')).toBe(true)
    expect(isDaemonDisabledCommand('logout', 'builtin')).toBe(true)
    expect(isDaemonDisabledCommand('compact', 'builtin')).toBe(false)
  })

  it('用户 / 插件自建的同名命令不连坐（普通 prompt，无进程副作用）', () => {
    // 调用方（loadDaemonCommands）的真实链路：Command 对象 → mapCommandSource → 判定
    expect(isDaemonDisabledCommand('exit', mapCommandSource({ name: 'exit', loadedFrom: 'skills' }))).toBe(false)
    expect(isDaemonDisabledCommand('logout', mapCommandSource({ name: 'logout', loadedFrom: 'plugin' }))).toBe(false)
  })

  it('纯名字判定只给「命令已不在池里」的 Unknown skill 分支用', () => {
    expect(isDaemonDisabledCommandName('exit')).toBe(true)
    expect(isDaemonDisabledCommandName('quit')).toBe(true)
    expect(isDaemonDisabledCommandName('logout')).toBe(true)
    expect(isDaemonDisabledCommandName('compact')).toBe(false)
    expect(isDaemonDisabledCommandName('config')).toBe(false)
  })
})

describe('daemonCommandPolicy 隐藏级（不下发但仍可执行）', () => {
  it('内置的「宿主有原生入口」/「纯终端概念」命令命中', () => {
    expect(isDaemonHiddenSlashCommand('config', 'builtin')).toBe(true)
    expect(isDaemonHiddenSlashCommand('settings', 'builtin')).toBe(true) // config 别名
    expect(isDaemonHiddenSlashCommand('ade', 'builtin')).toBe(true)
    expect(isDaemonHiddenSlashCommand('theme', 'builtin')).toBe(true)
    expect(isDaemonHiddenSlashCommand('vim', 'builtin')).toBe(true)
  })

  it('「GUI 有意义、只是当前没实现」的命令有意保留在菜单里（靠兜底提示说明）', () => {
    for (const name of ['agents', 'doctor', 'hooks', 'permissions', 'tasks', 'effort', 'stats']) {
      expect(isDaemonHiddenSlashCommand(name, 'builtin')).toBe(false)
    }
  })

  it('非 builtin 来源的同名命令不隐藏 —— wire 记录禁止二次 mapCommandSource 的回归', () => {
    // wire 记录的 source 已是归一化产物且没有 loadedFrom 字段：若在判定里再套一次
    // mapCommandSource，'user-skill' / 'loom-skill' 会 fall-through 成 'builtin'，
    // 用户自己写的 /diff、/config 就会从菜单里凭空消失。
    expect(isDaemonHiddenSlashCommand('config', 'user-skill')).toBe(false)
    expect(isDaemonHiddenSlashCommand('diff', 'loom-skill')).toBe(false)
    expect(isDaemonHiddenSlashCommand('ade', 'plugin')).toBe(false)
    expect(isDaemonHiddenSlashCommand('mcp', 'mcp')).toBe(false)
  })
})

describe('daemonCommandPolicy 两级语义互斥', () => {
  it('剔除集与隐藏集不重叠（同一命令不能既不可执行又「仍可执行以便提示」）', () => {
    const overlap = [...DAEMON_DISABLED_COMMANDS].filter((n) => DAEMON_HIDDEN_COMMANDS.has(n))
    expect(overlap).toEqual([])
  })
})
