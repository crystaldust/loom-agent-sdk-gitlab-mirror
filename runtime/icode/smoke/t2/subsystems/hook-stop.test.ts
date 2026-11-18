// T2 subsystems/hook-stop
// 验证：Stop hook 在 assistant 消息完成后触发，写入 marker 文件。
//
// Stop 是 5 个 hook 里最稳的一个：在 message-processing 循环内同步 fire
// （见 resources/icode/src/utils/hooks.ts:3682），不像 SessionEnd 那样
// 撞上进程 teardown 竞态。--print 模式下没有 subagent，所以走的是普通
// Stop（registerFrontmatterHooks.ts:41 提到 subagent 才会自动转 SubagentStop）。
// 因此不需要额外 sleep，await child.exited 之后日志已经落盘。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-stop',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .claude/settings.json，配置 Stop hook
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-stop.log')
    const settings = {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_STOP_FIRED >> "${logFile}"`,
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

    // 单次 --print "hello-smoke"：assistant 消息结束时 Stop fire
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env,
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    // 验证 CLI 正常完成，确保不是异常退出导致 hook 未跑
    if (!out.includes('hello-smoke-ok')) {
      throw new Error(
        `stdout did not include hello-smoke-ok. stdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    // 验证 Stop hook 已触发并写入文件
    if (!existsSync(logFile)) {
      throw new Error(
        `hook-stop.log not found — Stop hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_STOP_FIRED')) {
      throw new Error(
        `hook-stop.log exists but missing HOOK_STOP_FIRED marker. content=${content}`
      )
    }
  },
}

export default testCase
