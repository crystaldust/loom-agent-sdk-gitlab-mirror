// T2 subsystems/mcp-disabled-field
// 验证：.mcp.json 中带 disabled: true 的 server 不被连接，但仍以 status=disabled
// 出现在 init.mcp_servers 列表中（让 UI 能展示"已禁用"并提供"一键启用"）。
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

async function readInitMessage(stdout: ReadableStream<Uint8Array>, timeoutMs = 20000) {
  const decoder = new TextDecoder()
  const reader = stdout.getReader()
  let buf = ''
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const r = await Promise.race([
      reader.read(),
      new Promise<{ value: undefined; done: true }>((_, rej) =>
        setTimeout(() => rej(new Error('timeout')), deadline - Date.now()),
      ),
    ])
    if (r.value) {
      buf += decoder.decode(r.value, { stream: !r.done })
      const lines = buf.split('\n'); buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const m = JSON.parse(line)
          if (m.type === 'system' && m.subtype === 'init') {
            reader.cancel(); return m
          }
        } catch {}
      }
    }
    if (r.done) break
  }
  reader.cancel(); throw new Error('no init')
}

const testCase: T2Case = {
  name: 'subsystems/mcp-disabled-field',
  async run(ctx: T2Context) {
    const stdioPath = join(ctx.icodeDir, 'smoke/mock-mcp/stdio-server.ts')
    await writeFile(
      join(ctx.workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'on-server':  { command: 'bun', args: ['run', stdioPath] },
          'off-server': { command: 'bun', args: ['run', stdioPath], disabled: true },
        },
      }, null, 2),
    )
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print', '--output-format', 'stream-json', '--verbose',
      '--dangerously-skip-permissions', 'hello',
    ], {
      env: { ...process.env, HOME: ctx.workspace, ICODE_PROXY_URL: ctx.mockUrl, ANTHROPIC_API_KEY: 'k' },
      cwd: ctx.workspace, stdout: 'pipe', stderr: 'pipe',
    })
    const init = await readInitMessage(child.stdout)
    child.kill(); child.exited.catch(() => {})

    const servers = (init.mcp_servers ?? []) as Array<{ name: string; status: string }>
    const off = servers.find(s => s.name === 'off-server')
    if (!off) throw new Error('off-server 应该出现在 mcp_servers 列表中（仅 status=disabled）')
    if (off.status !== 'disabled') throw new Error(`off-server status 应为 disabled，实际 ${off.status}`)

    const on = servers.find(s => s.name === 'on-server')
    if (!on) throw new Error('on-server 缺失')
    if (on.status !== 'connected') throw new Error(`on-server status 应为 connected，实际 ${on.status}`)
  },
}
export default testCase
