// T2 subsystems/mcp-http
// 验证：icode 通过 Streamable HTTP 连接最小 MCP server，并在 system/init 消息中发现其工具。
//
// 流程：
// 1. 启动 smoke/mock-mcp/http-server.ts（Bun 内置 HTTP 服务）监听随机端口
// 2. 在 workspace 下创建 .mcp.json，type=http，指向该端口
// 3. 启动 icode（stream-json + --print 模式），读取第一个 system/init 消息
// 4. 断言：init.mcp_servers 包含 smoke-http（status=connected）
//    并且 init.tools 包含 mcp__smoke-http__smoke_echo
import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

// 使用随机端口，避免与 mock-api（18080）冲突
const HTTP_MCP_PORT = 18889

async function waitForHttpServer(port: number, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`)
      if (r.ok) return
    } catch {
      // 服务还未就绪
    }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`HTTP MCP server (port=${port}) did not start within ${timeoutMs}ms`)
}

async function readInitMessage(
  stdout: ReadableStream<Uint8Array>,
  timeoutMs = 25000,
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
  name: 'subsystems/mcp-http',
  async run(ctx: T2Context) {
    const httpServerPath = join(ctx.icodeDir, 'smoke/mock-mcp/http-server.ts')
    const port = HTTP_MCP_PORT

    // 启动 HTTP MCP server
    const httpServer = spawn([
      'bun', 'run', httpServerPath, String(port),
    ], {
      env: { ...process.env },
      stdout: 'pipe',
      stderr: 'pipe',
    })

    try {
      // 等待 server 就绪
      await waitForHttpServer(port)

      // 创建 .mcp.json，type=http
      await writeFile(
        join(ctx.workspace, '.mcp.json'),
        JSON.stringify({
          mcpServers: {
            'smoke-http': {
              type: 'http',
              url: `http://127.0.0.1:${port}/mcp`,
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

      // 断言1：mcp_servers 包含 smoke-http，且 status=connected
      const mcpServers = initMsg.mcp_servers as Array<{ name: string; status: string }> | undefined
      if (!Array.isArray(mcpServers)) {
        throw new Error(
          `init 消息中 mcp_servers 不是数组: ${JSON.stringify(mcpServers)}`
        )
      }
      const smokeServer = mcpServers.find(s => s.name === 'smoke-http')
      if (!smokeServer) {
        throw new Error(
          `mcp_servers 中未找到 smoke-http。当前列表: ${JSON.stringify(mcpServers.map(s => s.name))}`
        )
      }
      if (smokeServer.status !== 'connected') {
        throw new Error(
          `smoke-http 的 status 应为 connected，实际为 ${smokeServer.status}`
        )
      }

      // 断言2：tools 包含 mcp__smoke-http__smoke_echo
      const tools = initMsg.tools as string[] | undefined
      if (!Array.isArray(tools)) {
        throw new Error(
          `init 消息中 tools 不是数组: ${JSON.stringify(tools)}`
        )
      }
      const mcpToolName = 'mcp__smoke-http__smoke_echo'
      if (!tools.includes(mcpToolName)) {
        throw new Error(
          `tools 中未找到 ${mcpToolName}。当前工具列表: ${JSON.stringify(tools)}`
        )
      }
    } finally {
      httpServer.kill()
    }
  },
}

export default testCase
