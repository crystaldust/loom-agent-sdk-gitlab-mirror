// Minimal MCP stdio server for smoke tests.
// Implements initialize, tools/list, tools/call via JSON-RPC 2.0 over stdin/stdout.
// Tool: smoke_echo — returns "smoke-mcp-stdio-ok" for any input.
//
// Uses the official MCP SDK Server + StdioServerTransport so the protocol
// handshake (capability negotiation, protocol version) is handled correctly.

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'smoke-stdio-mcp', version: '0.1.0' },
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
      content: [{ type: 'text', text: 'smoke-mcp-stdio-ok' }],
    }
  }
  throw new Error(`Unknown tool: ${req.params.name}`)
})

const transport = new StdioServerTransport()
await server.connect(transport)
// Server runs until stdin closes (parent process exits)
