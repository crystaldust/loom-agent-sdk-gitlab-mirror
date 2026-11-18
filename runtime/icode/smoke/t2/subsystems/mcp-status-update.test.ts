// T2 subsystems/mcp-status-update
// 验证：CLI 在 MCP server 状态变更时主动 emit mcp_status_update 事件。
// 启 stdio mock MCP server，断言至少收到一条 mcp_status_update，且最后一条
// 的 servers 中包含 smoke-stdio（status=connected, tools 非空）。
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/mcp-status-update',
  async run(ctx: T2Context) {
    const stdioPath = join(ctx.icodeDir, 'smoke/mock-mcp/stdio-server.ts')
    await writeFile(
      join(ctx.workspace, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            'smoke-stdio': { command: 'bun', args: ['run', stdioPath] },
          },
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
        '--output-format',
        'stream-json',
        '--verbose',
        '--dangerously-skip-permissions',
        'hi',
      ],
      {
        env: {
          ...process.env,
          HOME: ctx.workspace,
          ICODE_PROXY_URL: ctx.mockUrl,
          ANTHROPIC_API_KEY: 'k',
        },
        cwd: ctx.workspace,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const out = await new Response(child.stdout).text()
    await child.exited

    const updates = out
      .split('\n')
      .filter(l => l.trim().startsWith('{'))
      .map(l => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(
        (
          m,
        ): m is {
          type: string
          servers: Array<{ name: string; status: string; tools?: unknown[] }>
        } => m && m.type === 'mcp_status_update',
      )

    if (updates.length === 0)
      throw new Error('没有收到 mcp_status_update 事件')
    const last = updates[updates.length - 1]
    const s = last.servers.find(x => x.name === 'smoke-stdio')
    if (!s)
      throw new Error(`smoke-stdio 缺失：${JSON.stringify(last.servers)}`)
    if (s.status !== 'connected')
      throw new Error(`status 应 connected，实际 ${s.status}`)
    if (!Array.isArray(s.tools) || s.tools.length === 0)
      throw new Error('connected 时应带 tools 数组')
  },
}
export default testCase
