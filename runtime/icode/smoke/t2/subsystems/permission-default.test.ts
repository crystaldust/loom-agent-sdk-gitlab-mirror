// T2 subsystems/permission-default
// 验证：default 模式（不加 --dangerously-skip-permissions）+ --permission-prompt-tool stdio
// 这组参数下 CLI 能正常启动 → 处理 prompt → mock 触发 Write 工具调用 →
// 权限系统在干净环境里直接 deny（无 allow rule 时的正确行为）→ CLI 把 deny 的
// tool_result 发回 mock → 拿到最终 text 响应 → 干净退出。
//
// 不断言 perm-output.txt 被创建：default 模式下 Write 被 deny 是预期行为；
// 之前依赖 user-level allow rule 静默放行是开发机环境泄漏，CI 干净环境会失败。
// 真正测 stdio 审批通道的场景受 CLI headless 权限策略限制（默认直接 deny，
// 不发 control_request），单独的用例应改写 allow rule 路径，这里只做 sanity。
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/permission-default',
  async run(ctx: T2Context) {
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      // 不加 --dangerously-skip-permissions，走 default 权限路径
      '--permission-prompt-tool', 'stdio',
      'smoke-perm-write',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
        // HOME 指向独立工作区，避免读到开发机 user-level allow rule
        HOME: ctx.workspace,
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('perm-default-ok')) {
      throw new Error(
        `stdout did not include perm-default-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`
      )
    }
  },
}

export default testCase
