// T2 subsystems/hook-session-end
// 验证：SessionEnd hook 在 CLI 干净退出时触发，写入 marker 文件。
//
// SessionEnd 在 --print 模式下的自然 shutdown 流程里 fire（见
// resources/icode/src/utils/hooks.ts 中的 executeHooksOutsideREPL 调用）。
// hook command 是 fire-and-forget，进程 teardown 与 hook 子进程之间存在
// 轻微竞态——所以这里 await child.exited 之后再额外等 500ms 让 hook
// 子进程把日志 flush 完。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-session-end',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .claude/settings.json，配置 SessionEnd hook
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-sessionend.log')
    const settings = {
      hooks: {
        SessionEnd: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_SESSIONEND_FIRED >> "${logFile}"`,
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

    // 单次 --print "hello-smoke"：SessionEnd 在干净退出时 fire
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

    // hook command 在退出时 fire-and-forget，等 500ms 让子进程 flush 日志
    await new Promise((resolve) => setTimeout(resolve, 500))

    // 验证 SessionEnd hook 已触发并写入文件
    if (!existsSync(logFile)) {
      throw new Error(
        `hook-sessionend.log not found — SessionEnd hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_SESSIONEND_FIRED')) {
      throw new Error(
        `hook-sessionend.log exists but missing HOOK_SESSIONEND_FIRED marker. content=${content}`
      )
    }
  },
}

export default testCase
