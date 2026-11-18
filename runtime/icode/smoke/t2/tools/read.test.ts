import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/read',
  async run(ctx: T2Context) {
    // 在工作区创建要读取的目标文件
    await writeFile(join(ctx.workspace, 'smoke-input.txt'), 'hello-read-ok\n')

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-read-file',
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

    if (!out.includes('read-smoke-ok')) {
      throw new Error(`stdout did not include read-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }
  },
}

export default testCase
