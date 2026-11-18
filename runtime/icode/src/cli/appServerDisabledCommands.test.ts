import { describe, it, expect } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getCommands } from '../commands.js'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { bootstrapDaemonRuntime } from './appServerTurnRunner.js'

// 同 appServerBundledSkills.test.ts：生产入口 bootstrap-entry.ts 会先 ensureBootstrapMacro()，
// bun test 不走该入口，故显式补上。
ensureBootstrapMacro()
process.env.LOOM_API_API_KEY ??= 'sk-ant-test-daemon-disabled-commands'

/**
 * 回归守护（bugs#1291）：GUI 宿主的 slash 菜单直接由 daemon 命令池派生。`/exit`（别名 /quit）与
 * `/logout` 的实现调 gracefulShutdown 终结整个进程 —— 在 REPL 是「退出 REPL」，在 daemon 是把该
 * daemon 上所有 tab 的会话一起打死（用户实际遇到：随手点了 `/exit` → "app-server daemon exited
 * (code=0)" + "CLI 错误：执行过程中出错"）。命令池必须剔除它们：既不展示，也不可执行。
 */
describe('app-server daemon 剔除会终结进程的内置命令（bugs#1291 回归守护）', () => {
  it('bootstrapDaemonRuntime 的命令池不含 /exit /quit /logout，普通命令不受影响', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'loom-daemon-disabled-cmd-'))

    // 前置：未过滤的内核命令池确实带着这些命令 —— 否则下面的断言可能只是「环境里本就没有」的假绿。
    const rawNames = new Set((await getCommands(cwd)).map((c) => c.name))
    expect(rawNames.has('exit')).toBe(true)
    expect(rawNames.has('logout')).toBe(true)

    const runtime = await bootstrapDaemonRuntime(cwd)
    const daemonNames = new Set(runtime.commands.map((c) => c.name))
    expect(daemonNames.has('exit')).toBe(false)
    expect(daemonNames.has('quit')).toBe(false)
    expect(daemonNames.has('logout')).toBe(false)

    // 别名同步失效：findCommand 按 name/aliases 匹配，命令对象整体移除后 /quit 也解析不到。
    const aliasHit = runtime.commands.some((c) => c.aliases?.includes('quit'))
    expect(aliasHit).toBe(false)

    // 过滤不能误伤：GUI 常用的内置命令仍在池内。
    expect(daemonNames.has('clear')).toBe(true)
    expect(daemonNames.has('compact')).toBe(true)
  })
})
