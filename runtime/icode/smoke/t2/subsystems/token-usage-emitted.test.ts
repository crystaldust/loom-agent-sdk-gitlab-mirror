// T2 subsystems/token-usage-emitted
// 验证：CLI 每轮 query 后 emit 至少 1 个 token_usage JSON 行到 stdout。
// token_usage 由 autoCompactIfNeeded() 直接 process.stdout.write，不经 stream-json 包装。
// 字段：type / sessionId / current / threshold / model 均必须存在且类型正确。
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/token-usage-emitted',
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

    // 验证 CLI 正常完成
    if (!out.includes('hello-smoke-ok')) {
      throw new Error(
        `stdout 未包含 hello-smoke-ok。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    // 从 stdout 提取所有 token_usage 行（直接 JSON 写入，非 stream-json 包装）
    const tokenEvents = out
      .split('\n')
      .filter(l => l.trim().startsWith('{'))
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter((obj): obj is Record<string, unknown> => obj !== null && obj.type === 'token_usage')

    if (tokenEvents.length === 0) {
      throw new Error(
        `stdout 未发现任何 token_usage 行。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    const first = tokenEvents[0]

    if (typeof first.sessionId !== 'string' || first.sessionId.length === 0) {
      throw new Error(`token_usage.sessionId 不是非空字符串: ${JSON.stringify(first.sessionId)}`)
    }
    if (typeof first.current !== 'number' || first.current <= 0) {
      throw new Error(`token_usage.current 应为正数: ${JSON.stringify(first.current)}`)
    }
    if (typeof first.threshold !== 'number' || first.threshold <= 0) {
      throw new Error(`token_usage.threshold 应为正数: ${JSON.stringify(first.threshold)}`)
    }
    if (!first.model || typeof first.model !== 'string') {
      throw new Error(`token_usage.model 不是非空字符串: ${JSON.stringify(first.model)}`)
    }
  },
}

export default testCase
