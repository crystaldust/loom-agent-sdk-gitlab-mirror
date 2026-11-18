// T2 subsystems/permission-exit-plan
// 验证：plan 模式下 mock 返回 ExitPlanMode 工具调用，
// 测试通过 stdio 审批通道 allow，工具成功退出 plan 模式，
// stdout 最终包含 exit-plan-ok。
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/permission-exit-plan',
  async run(ctx: T2Context) {
    // 以 plan 模式启动，mock 返回 ExitPlanMode 工具调用
    // ExitPlanMode.requiresUserInteraction() = true，必走 stdio 审批
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-mode', 'plan',
      '--permission-prompt-tool', 'stdio',
      'smoke-exit-plan',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'pipe',
    })

    const decoder = new TextDecoder()
    const reader = child.stdout.getReader()
    let lineBuffer = ''
    let allOut = ''
    let permissionHandled = false

    // 流式读取 stdout：收到 control_request (can_use_tool) 时立即回应 allow
    outer: while (true) {
      const { value, done } = await reader.read()
      if (value) {
        const chunk = decoder.decode(value, { stream: !done })
        allOut += chunk
        lineBuffer += chunk

        const lines = lineBuffer.split('\n')
        lineBuffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const msg = JSON.parse(line) as Record<string, unknown>
            if (
              !permissionHandled &&
              msg.type === 'control_request' &&
              typeof msg.request_id === 'string'
            ) {
              const req = msg.request as Record<string, unknown>
              if (req.subtype === 'can_use_tool') {
                permissionHandled = true
                // 通过 stdin 回应 allow，ExitPlanMode 退出 plan 模式
                const response = {
                  type: 'control_response',
                  response: {
                    subtype: 'success',
                    request_id: msg.request_id,
                    response: {
                      behavior: 'allow',
                      updatedInput: (req.input as Record<string, unknown>) ?? {},
                      toolUseID: req.tool_use_id,
                    },
                  },
                }
                child.stdin.write(JSON.stringify(response) + '\n')
              }
            }
          } catch {
            // 非 JSON 行，跳过
          }
        }
      }
      if (done) break outer
    }

    child.stdin.end()

    const err = await new Response(child.stderr).text()
    await child.exited

    // 验证最终响应包含成功标记
    if (!allOut.includes('exit-plan-ok')) {
      throw new Error(
        `stdout did not include exit-plan-ok. stdout=${allOut.slice(0, 800)} stderr=${err.slice(0, 500)}`
      )
    }
  },
}

export default testCase
