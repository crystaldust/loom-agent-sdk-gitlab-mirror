import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/task-agent',
  async run(ctx: T2Context) {
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-task-agent',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe', stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('task-smoke-ok')) {
      throw new Error(`stdout did not include task-smoke-ok. stdout=${out.slice(0, 800)} stderr=${err.slice(0, 500)}`)
    }
  },
}

export default testCase
