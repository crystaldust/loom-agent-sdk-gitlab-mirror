// Template: 其他工具的 smoke 测试按此结构补充
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/bash',
  async run(ctx: T2Context) {
    // 用 --print 模式发一条触发 Bash 工具的消息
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
      stdout: 'pipe', stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('smoke-bash-ok')) {
      throw new Error(`stdout did not include smoke-bash-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }
  },
}

export default testCase
