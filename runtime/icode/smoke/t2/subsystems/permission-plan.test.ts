// T2 subsystems/permission-plan
// 验证：plan 模式下 CLI 正常启动，mock 返回纯文本（不调用写工具），
// stdout 包含 plan-rejected-ok，表明 plan 模式正常工作。
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/permission-plan',
  async run(ctx: T2Context) {
    // 以 plan 模式启动：--permission-mode plan
    // mock 返回纯文本响应（不调用 Write 工具），验证 plan 模式下 CLI 正常交互
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-mode', 'plan',
      '--permission-prompt-tool', 'stdio',
      'smoke-plan-mode',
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

    if (!out.includes('plan-rejected-ok')) {
      throw new Error(
        `stdout did not include plan-rejected-ok. stdout=${out.slice(0, 800)} stderr=${err.slice(0, 500)}`
      )
    }
  },
}

export default testCase
