// Minimal MCP HTTP (Streamable HTTP 2025-03-26) server for smoke tests.
// Listens on port given by argv[2] (default 18888).
// Tool: smoke_echo — returns "smoke-mcp-http-ok" for any input.
//
// Uses the official MCP SDK Server + WebStandardStreamableHTTPServerTransport.
// Stateless mode: separate server+transport per request to avoid ID collisions.
// The transport's internal SSE stream keeps the response open until the server
// finishes processing; we must NOT call server.close() prematurely.

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const PORT = Number(process.argv[2] ?? 18888)

function buildServer(transport: WebStandardStreamableHTTPServerTransport): Server {
  const server = new Server(
    { name: 'smoke-http-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'smoke_echo',
        description: 'echo input — smoke test tool',
        inputSchema: {
          type: 'object' as const,
          properties: {
            message: { type: 'string', description: 'message to echo' },
          },
        },
      },
    ],
  }))

  server.setRequestHandler(CallToolRequestSchema, async req => {
    if (req.params.name === 'smoke_echo') {
      return {
        content: [{ type: 'text', text: 'smoke-mcp-http-ok' }],
      }
    }
    throw new Error(`Unknown tool: ${req.params.name}`)
  })

  // Clean up server when transport closes
  transport.onclose = () => {
    server.close().catch(() => {})
  }

  return server
}

// Bun.serve with Web Standard fetch handler
const bunServer = Bun.serve({
  port: PORT,
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)

    if (url.pathname === '/health') {
      return new Response('ok', { status: 200 })
    }

    if (url.pathname === '/mcp' || url.pathname === '/') {
      // Stateless: create a fresh transport per request
      // (WebStandardStreamableHTTPServerTransport stateless mode)
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless
        enableJsonResponse: true,      // return JSON instead of SSE (simpler for smoke)
      })

      const server = buildServer(transport)
      // connect() starts the transport and hooks up message handlers
      await server.connect(transport)
      // handleRequest processes the request and returns a Response
      // In JSON mode, it resolves once all responses are ready
      return transport.handleRequest(req)
    }

    return new Response('Not Found', { status: 404 })
  },
})

process.stderr.write(`smoke-http-mcp listening on port ${bunServer.port}\n`)

// Keep alive until parent kills us
await new Promise(() => {})
