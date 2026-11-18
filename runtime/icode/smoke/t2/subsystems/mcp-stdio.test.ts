// T2 subsystems/mcp-stdio
// 验证：icode 通过 stdio 连接最小 MCP server，并在 system/init 消息中发现其工具。
//
// 流程：
// 1. 在 workspace 下创建 .mcp.json，指向 smoke/mock-mcp/stdio-server.ts
// 2. 启动 icode（stream-json + --print 模式），读取第一个 system/init 消息
// 3. 断言：init.mcp_servers 包含 smoke-stdio（status=connected）
//    并且 init.tools 包含 mcp__smoke-stdio__smoke_echo
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

async function readInitMessage(
  stdout: ReadableStream<Uint8Array>,
  timeoutMs = 20000,
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder()
  const reader = stdout.getReader()
  let lineBuffer = ''
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now()
    const readResult = await Promise.race([
      reader.read(),
      new Promise<{ value: undefined; done: true }>((_res, reject) =>
        setTimeout(() => reject(new Error('timeout reading init message')), remaining),
      ),
    ])

    if (readResult.value) {
      const chunk = decoder.decode(readResult.value, { stream: !readResult.done })
      lineBuffer += chunk
      const lines = lineBuffer.split('\n')
      lineBuffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const msg = JSON.parse(line) as Record<string, unknown>
          if (msg.type === 'system' && msg.subtype === 'init') {
            reader.cancel()
            return msg
          }
        } catch {
          // 非 JSON 行，跳过
        }
      }
    }
    if (readResult.done) break
  }

  reader.cancel()
  throw new Error('未找到 system/init 消息（timeout 或 EOF）')
}

const testCase: T2Case = {
  name: 'subsystems/mcp-stdio',
  async run(ctx: T2Context) {
    const stdioServerPath = join(ctx.icodeDir, 'smoke/mock-mcp/stdio-server.ts')

    // 创建 .mcp.json，使用 bun run 启动 stdio MCP server
    await writeFile(
      join(ctx.workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'smoke-stdio': {
            command: 'bun',
            args: ['run', stdioServerPath],
          },
        },
      }, null, 2),
    )

    // 启动 icode，读取 init 消息
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--output-format', 'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      'hello-smoke',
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

    let initMsg: Record<string, unknown>
    try {
      initMsg = await readInitMessage(child.stdout)
    } catch (e) {
      const err = await new Response(child.stderr).text()
      child.kill()
      throw new Error(
        `读取 init 消息失败: ${(e as Error).message}\nstderr=${err.slice(0, 800)}`
      )
    }
    child.exited.catch(() => {})

    // 断言1：mcp_servers 包含 smoke-stdio，且 status=connected
    const mcpServers = initMsg.mcp_servers as Array<{ name: string; status: string }> | undefined
    if (!Array.isArray(mcpServers)) {
      throw new Error(
        `init 消息中 mcp_servers 不是数组: ${JSON.stringify(mcpServers)}`
      )
    }
    const smokeServer = mcpServers.find(s => s.name === 'smoke-stdio')
    if (!smokeServer) {
      throw new Error(
        `mcp_servers 中未找到 smoke-stdio。当前列表: ${JSON.stringify(mcpServers.map(s => s.name))}`
      )
    }
    if (smokeServer.status !== 'connected') {
      throw new Error(
        `smoke-stdio 的 status 应为 connected，实际为 ${smokeServer.status}`
      )
    }

    // 断言2：tools 包含 mcp__smoke-stdio__smoke_echo
    const tools = initMsg.tools as string[] | undefined
    if (!Array.isArray(tools)) {
      throw new Error(
        `init 消息中 tools 不是数组: ${JSON.stringify(tools)}`
      )
    }
    const mcpToolName = 'mcp__smoke-stdio__smoke_echo'
    if (!tools.includes(mcpToolName)) {
      throw new Error(
        `tools 中未找到 ${mcpToolName}。当前工具列表: ${JSON.stringify(tools)}`
      )
    }
  },
}

export default testCase
