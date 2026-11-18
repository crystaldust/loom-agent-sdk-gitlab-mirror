// T2 subsystems/hook-subagent-stop
// 验证：Task 工具的 subagent 完成时触发 SubagentStop hook（区别于父 agent 的 Stop）。
//
// 与 hook-stop 的区别：
//   hook-stop 在 --print 单轮 assistant 完成时触发普通 Stop（无 subagent 链路）。
//   本测试通过 mock 让父 agent 调 Task 工具，subagent 返回结果，主 agent 再回复，
//   subagent 完成时由 executeStopHooks(agentId=...) 路由到 SubagentStop。
//
// CLI 行为依据：
//   - resources/icode/src/utils/hooks.ts:3673 → SubagentStop fire
//   - resources/icode/src/utils/hooks/registerFrontmatterHooks.ts:38-41
//     "For agents, convert Stop hooks to SubagentStop ... executeStopHooks
//     uses SubagentStop when called with an agentId"
//
// 配置方式：直接在 settings.json 写 SubagentStop（不依赖 frontmatter 自动转换），
// 这样可以独立验证 SubagentStop 事件名本身能匹配并 fire。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-subagent-stop',
  async run(ctx: T2Context) {
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-subagent-stop.log')
    // 仅配置 SubagentStop，不配 Stop。这样能独立验证 SubagentStop 路由。
    // 如果父 Stop 也错误地匹配 SubagentStop 配置，会出现重复 marker（可在断言里观察）。
    const settings = {
      hooks: {
        SubagentStop: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_SUBAGENT_STOP_FIRED >> "${logFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(join(claudeDir, 'settings.json'), JSON.stringify(settings, null, 2))

    const env = {
      ...process.env,
      HOME: ctx.workspace,
      ICODE_PROXY_URL: ctx.mockUrl,
      ANTHROPIC_API_KEY: 'smoke-key',
    }

    // 触发词 smoke-hook-subagent-stop 命中 hook-subagent-stop-task-call.json：
    //   父 agent 发 Task → subagent 处理 xSMKHSUBSTOP → 返回 HSUBSTOP_RESULT_xyz →
    //   父 agent 回复 hook-subagent-stop-ok。
    // subagent end_turn 时触发 SubagentStop。
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-hook-subagent-stop',
    ], {
      env,
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    // 验证完整流程跑通，确保不是中途崩溃导致 hook 未触发
    if (!out.includes('hook-subagent-stop-ok')) {
      throw new Error(
        `stdout did not include hook-subagent-stop-ok. stdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    if (!existsSync(logFile)) {
      throw new Error(
        `hook-subagent-stop.log not found — SubagentStop hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_SUBAGENT_STOP_FIRED')) {
      throw new Error(
        `hook-subagent-stop.log exists but missing HOOK_SUBAGENT_STOP_FIRED marker. content=${content}`
      )
    }
  },
}

export default testCase
