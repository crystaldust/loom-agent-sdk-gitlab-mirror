// T2 subsystems/hook-session-start
// 验证：SessionStart hook 在 CLI 启动时触发，执行 bash 命令写入 marker 文件。
// hook 通过 workspace/.claude/settings.json 配置，type: "command"。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-session-start',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .claude/settings.json，配置 SessionStart hook
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-start.log')
    const settings = {
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_SESSION_START >> "${logFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(join(claudeDir, 'settings.json'), JSON.stringify(settings, null, 2))

    // 以 --print 启动，发一个简单查询，触发 SessionStart hook
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    // 验证 hook 已触发并写入文件
    if (!existsSync(logFile)) {
      throw new Error(
        `hook-start.log not found — SessionStart hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_SESSION_START')) {
      throw new Error(
        `hook-start.log exists but missing HOOK_SESSION_START marker. content=${content}`
      )
    }

    // 同时验证 CLI 正常完成
    if (!out.includes('hello-smoke-ok')) {
      throw new Error(
        `stdout did not include hello-smoke-ok. stdout=${out.slice(0, 800)} stderr=${err.slice(0, 500)}`
      )
    }
  },
}

export default testCase
