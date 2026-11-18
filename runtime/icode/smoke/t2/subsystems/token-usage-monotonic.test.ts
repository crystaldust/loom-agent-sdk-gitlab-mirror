// T2 subsystems/token-usage-monotonic
// 验证：连发 3 条 query 后，每轮最后一个 token_usage 事件的 current 单调递增。
// 每轮对话上下文累积，token count 只增不减（无 compact 触发的情况下）。
// mock-api 固定返回 hello-smoke-ok，3 轮 hello-smoke-1/2/3 分别匹配 lastUserContains 通配。
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

/** 从 CLI --print 输出提取所有 token_usage 对象 */
function extractTokenEvents(stdout: string): Array<{
  type: 'token_usage'
  sessionId: string
  current: number
  threshold: number
  model: string
  warning?: string
}> {
  return stdout
    .split('\n')
    .filter(l => l.trim().startsWith('{'))
    .map(l => { try { return JSON.parse(l) } catch { return null } })
    .filter((obj): obj is ReturnType<typeof extractTokenEvents>[number] =>
      obj !== null && obj.type === 'token_usage',
    )
}

const testCase: T2Case = {
  name: 'subsystems/token-usage-monotonic',
  async run(ctx: T2Context) {
    const currents: number[] = []

    // 连发 3 条独立 --print query，每次新起进程模拟"新消息追加到同一 session"。
    // 由于 --print 每次都是全新进程，token_usage.current 反映本次对话的 token 数。
    // 为了验证单调性，我们用 3 条不同长度的 query（逐条加长），期望 token count 递增。
    const queries = [
      'hello-smoke',
      'hello-smoke hello-smoke',
      'hello-smoke hello-smoke hello-smoke',
    ]

    for (let i = 0; i < queries.length; i++) {
      const child = spawn([
        'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--dangerously-skip-permissions',
        queries[i],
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
          `轮次 ${i + 1} stdout 未包含 hello-smoke-ok。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
        )
      }

      const events = extractTokenEvents(out)
      if (events.length === 0) {
        throw new Error(
          `轮次 ${i + 1} 未发现 token_usage 事件。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
        )
      }

      // 取最后一个（最新计数）
      const last = events[events.length - 1]
      currents.push(last.current)
    }

    // 断言单调递增：更长的 query 应当产生更多 token
    for (let i = 1; i < currents.length; i++) {
      if (currents[i] <= currents[i - 1]) {
        throw new Error(
          `token_usage.current 未单调递增：轮次 ${i}=${currents[i - 1]}，轮次 ${i + 1}=${currents[i]}。` +
          `全部 currents=${JSON.stringify(currents)}`,
        )
      }
    }
  },
}

export default testCase
