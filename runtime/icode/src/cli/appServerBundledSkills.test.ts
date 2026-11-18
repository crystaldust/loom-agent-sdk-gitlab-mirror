import { describe, it, expect } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  clearBundledSkills,
  getBundledSkills,
} from '../skills/bundledSkills.js'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { bootstrapDaemonRuntime } from './appServerTurnRunner.js'

// 生产入口 bootstrap-entry.ts 在 import cli.tsx 前先 ensureBootstrapMacro()，编译后的 daemon
// MACRO 恒就绪；bun test 不走该入口，故在此显式补上（registerBundledSkill 经 getBundledSkillsRoot
// 读 MACRO.VERSION）。
ensureBootstrapMacro()

// bootstrapDaemonRuntime 经 getTools → getDefaultMainLoopModel 读 auth；测试只关心 bundled
// skill 注册这一步，注入哑 key 让 bootstrap 走到注册之后，使断言点落在「是否注册」而非 env。
process.env.LOOM_API_API_KEY ??= 'sk-ant-test-bundled-skills'

/**
 * 回归守护：app-server 塌缩（Phase 6）后，GUI 宿主走 daemon 路径（LOOM_APP_SERVER=1），
 * 不再经 main.tsx — 而 initBundledSkills() 只在 main.tsx 调用过。daemon 启动若不注册 bundled
 * skill，则 create-user-skill / simplify / debug / update-config / batch 在 VSCode / loomx /
 * IntelliJ / VS 里全部失效（宿主菜单靠 BUNDLED_SKILLS manifest 仍显示，点了却无响应、且因 slash
 * 命令不入 sessionMessages 而「从历史消失」）。bootstrapDaemonRuntime 必须在 getCommands() 前注册。
 */
describe('app-server daemon 注册 bundled skills（Phase 6 回归守护）', () => {
  it('bootstrapDaemonRuntime 后 create-user-skill 等 bundled skill 进命令池', async () => {
    clearBundledSkills()
    expect(getBundledSkills()).toHaveLength(0)

    const cwd = mkdtempSync(join(tmpdir(), 'loom-daemon-bundled-'))
    const runtime = await bootstrapDaemonRuntime(cwd)

    const bundledNames = getBundledSkills().map((c) => c.name)
    expect(bundledNames).toContain('create-user-skill')

    // 且必须真正进入 daemon 喂给 ask() 的命令池（runTurn / reloadCommands 同源）。
    const inCommandPool = runtime.commands.some(
      (c) => c.name === 'create-user-skill' && c.source === 'bundled',
    )
    expect(inCommandPool).toBe(true)
  })
})
