// T2 subsystems/hook-pre-tool-use
// 验证：PreToolUse hook 在工具调用前触发，执行 bash 命令写入 marker 文件。
// 复用 smoke-run-bash → Bash(echo smoke-bash-ok) → hello-smoke-ok 的 fixture 链。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-pre-tool-use',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .claude/settings.json，配置 PreToolUse hook
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-pre.log')
    const settings = {
      hooks: {
        PreToolUse: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_PRE_TOOL_FIRED >> "${logFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(join(claudeDir, 'settings.json'), JSON.stringify(settings, null, 2))

    // 触发 Bash 工具调用（smoke-run-bash → tool-call-bash.json fixture）
    // smoke-bash-ok 结果 → tool-result-bash.json fixture
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-run-bash',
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

    // 验证 PreToolUse hook 已触发并写入文件
    if (!existsSync(logFile)) {
      throw new Error(
        `hook-pre.log not found — PreToolUse hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_PRE_TOOL_FIRED')) {
      throw new Error(
        `hook-pre.log exists but missing HOOK_PRE_TOOL_FIRED marker. content=${content}`
      )
    }
  },
}

export default testCase
