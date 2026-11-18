// T2 subsystems/mcp-reconnect
// 验证：mcp_reconnect control_request 端到端
// 1. 写入会连接失败的 .mcp.json，CLI 启动后 emit mcp_status_update（flaky:failed）
// 2. 修好 .mcp.json 指向有效 stdio mock，发送 control_request mcp_reconnect
// 3. CLI 重连成功后 emit 新的 mcp_status_update（flaky:connected）
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/mcp-reconnect',
  async run(ctx: T2Context) {
    const cfgPath = join(ctx.workspace, '.mcp.json')
    // 1. 先写一个会连接失败的 server
    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          mcpServers: { flaky: { command: '/no/such/path', args: [] } },
        },
        null,
        2,
      ),
    )

    const child = spawn(
      [
        'bun',
        'run',
        join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--dangerously-skip-permissions',
      ],
      {
        env: {
          ...process.env,
          HOME: ctx.workspace,
          ICODE_PROXY_URL: ctx.mockUrl,
          ANTHROPIC_API_KEY: 'k',
        },
        cwd: ctx.workspace,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )

    const decoder = new TextDecoder()
    const reader = child.stdout.getReader()
    let buf = ''
    let sawFailed = false
    let sawConnected = false
    let sentReload = false
    const deadline = Date.now() + 30000

    const stdioPath = join(ctx.icodeDir, 'smoke/mock-mcp/stdio-server.ts')

    try {
      while (Date.now() < deadline) {
        const r = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: boolean }>((_, rej) =>
            setTimeout(
              () => rej(new Error('read timeout')),
              Math.max(1, deadline - Date.now()),
            ),
          ),
        ]).catch(
          () => ({ value: undefined, done: true }) as const,
        )

        if (r.done) break
        if (!r.value) continue
        buf += decoder.decode(r.value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          let m: any
          try {
            m = JSON.parse(line)
          } catch {
            continue
          }
          if (m.type === 'mcp_status_update') {
            const flaky = (m.servers ?? []).find(
              (s: any) => s.name === 'flaky',
            )
            if (flaky?.status === 'failed' && !sawFailed) {
              sawFailed = true
              // 修好 .mcp.json，使其指向有效 stdio mock
              await writeFile(
                cfgPath,
                JSON.stringify(
                  {
                    mcpServers: {
                      flaky: { command: 'bun', args: ['run', stdioPath] },
                    },
                  },
                  null,
                  2,
                ),
              )
              // 发 control_request 触发 reconnect
              child.stdin!.write(
                JSON.stringify({
                  type: 'control_request',
                  request_id: 'reconnect-1',
                  request: { subtype: 'mcp_reconnect', serverName: 'flaky' },
                }) + '\n',
              )
              sentReload = true
            } else if (sawFailed && flaky?.status === 'connected') {
              sawConnected = true
              break
            }
          }
          if (sawConnected) break
        }
        if (sawConnected) break
      }
    } finally {
      try {
        reader.cancel()
      } catch {}
      child.kill()
      child.exited.catch(() => {})
    }

    if (!sawFailed)
      throw new Error(
        '未观察到 failed 状态（启动初期 mcp_status_update 应包含 flaky:failed）',
      )
    if (!sentReload)
      throw new Error(
        '未发送 mcp_reconnect 控制请求（sawFailed 触发后才会发）',
      )
    if (!sawConnected)
      throw new Error('reconnect 后未在 30s 内观察到 connected 状态')
  },
}
export default testCase
