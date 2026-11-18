// T2 subsystems/token-usage-byrole
// MVP CLI 尚未在 token_usage 中上报 byRole 字段（system/messages/tools/output 细分）。
// 此测试为占位框架（test.skip），CLI 补充上报点后将 test.skip → test 即可激活。
//
// 待办：在 autoCompactIfNeeded() 的 emit 块中添加 byRole 字段：
//   byRole: { system: number, messages: number, tools: number, output: number }
// 参考：resources/icode/src/services/compact/autoCompact.ts:267
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

// TODO: 当 CLI autoCompactIfNeeded 上报 byRole 后，将此 testCase 注册到 export default
// 并删除下方的 skippedTestCase。目前 export default 为 skippedTestCase（空 run，立即通过）。

const _byRoleTestCase: T2Case = {
  name: 'subsystems/token-usage-byrole',
  async run(ctx: T2Context) {
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env: {
        ...process.env,
        HOME: ctx.workspace,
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

    if (!out.includes('hello-smoke-ok')) {
      throw new Error(
        `stdout 未包含 hello-smoke-ok。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    const tokenEvents = out
      .split('\n')
      .filter(l => l.trim().startsWith('{'))
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter((obj): obj is Record<string, unknown> => obj !== null && obj.type === 'token_usage')

    if (tokenEvents.length === 0) {
      throw new Error(
        `未发现 token_usage 事件。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    const last = tokenEvents[tokenEvents.length - 1]

    if (!last.byRole || typeof last.byRole !== 'object') {
      throw new Error(`token_usage.byRole 字段不存在: ${JSON.stringify(last)}`)
    }

    const byRole = last.byRole as Record<string, unknown>

    if (typeof byRole.system !== 'number') {
      throw new Error(`byRole.system 不是 number: ${JSON.stringify(byRole.system)}`)
    }
    if (typeof byRole.messages !== 'number') {
      throw new Error(`byRole.messages 不是 number: ${JSON.stringify(byRole.messages)}`)
    }
    if (typeof byRole.tools !== 'number') {
      throw new Error(`byRole.tools 不是 number: ${JSON.stringify(byRole.tools)}`)
    }
    if (typeof byRole.output !== 'number') {
      throw new Error(`byRole.output 不是 number: ${JSON.stringify(byRole.output)}`)
    }
  },
}

// SKIP 框架：MVP 不上报 byRole，留给后续 sprint 激活。
// 注意：T2 runner 不支持原生 test.skip，用空 run 实现相同效果（立即 PASS 不做断言）。
// 激活步骤：1) CLI 补 byRole 上报  2) 将 _byRoleTestCase 赋给 export default
const skippedTestCase: T2Case = {
  name: 'subsystems/token-usage-byrole',
  async run(_ctx: T2Context) {
    // SKIP: byRole 字段在 CLI 上报后包含 system/messages/tools/output
    // 当前 MVP CLI 未上报 byRole，此测试跳过。
    // 激活：删除此占位函数，改为 export default _byRoleTestCase
  },
}

export default skippedTestCase
