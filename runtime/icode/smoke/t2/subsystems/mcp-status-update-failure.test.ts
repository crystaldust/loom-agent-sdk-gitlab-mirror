// T2 subsystems/mcp-status-update-failure
// 验证：MCP server 连接失败时也会 emit mcp_status_update，且 servers 中
// 失败 server 带 error 字段。
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/mcp-status-update-failure',
  async run(ctx: T2Context) {
    await writeFile(
      join(ctx.workspace, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            bad: { command: '/nonexistent/binary', args: [] },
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
          servers: Array<{ name: string; status: string; error?: string }>
        } => m && m.type === 'mcp_status_update',
      )

    if (updates.length === 0)
      throw new Error('没有收到 mcp_status_update 事件')
    const bad = updates.flatMap(u => u.servers).find(s => s.name === 'bad')
    if (!bad) throw new Error('bad server 缺失')
    if (bad.status !== 'failed')
      throw new Error(`status 应 failed，实际 ${bad.status}`)
    if (!bad.error) throw new Error('failed 状态必须带 error 字段')
  },
}
export default testCase
