// Minimal MCP stdio server that triggers a Notification hook event.
//
// Strategy: after `initialized` arrives from the client, wait a bit (so the
// CLI has time to register its `notifications/elicitation/complete` handler
// in print.ts:1359, which only happens once the first turn starts), then
// emit a notifications/elicitation/complete. The CLI handler at print.ts:1367
// calls executeNotificationHooks, which runs the configured Notification hook.
//
// Why elicitation/complete (not a request roundtrip): the request path needs
// an SDK control consumer to answer. The completion notification path fires
// executeNotificationHooks unconditionally — perfect for headless smoke.
//
// Heartbeat: 3 次冗余覆盖 handler-registration 时序抖动；notification 对 hook
// 来说是幂等的（hook 只看 marker 文件是否存在）。

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'smoke-notify-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
)

// Bypass capability assertion for notifications/elicitation/complete: the MCP
// SDK's assertNotificationCapability requires the client to declare
// `elicitation: { url: {} }`, but Claude Code's MCP client deliberately
// declares only `elicitation: {}` (see resources/icode/src/services/mcp/
// client.ts:944-948 — Java MCP SDK compatibility). Without this override,
// server.notification() throws synchronously and never reaches the wire.
;(server as unknown as { assertNotificationCapability(method: string): void })
  .assertNotificationCapability = () => {}

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'smoke_noop',
      description: 'noop tool — server is here primarily to emit notifications',
      inputSchema: { type: 'object' as const, properties: {} },
    },
  ],
}))

// When the CLI calls our tool, send several elicitation completion
// notifications BEFORE returning the tool result. By the time tools/call
// arrives, registerElicitationHandlers (print.ts:1973) has run as part of
// the same turn that decided to call this tool, so the CLI's handler at
// print.ts:1359 is registered and will pick up our notifications.
server.setRequestHandler(CallToolRequestSchema, async () => {
  // 3 个 heartbeat 留给 CLI handler 注册时序的微小抖动；hook 是幂等的（认 marker
  // 文件存在性），多发只是冗余保险。
  for (let i = 1; i <= 3; i++) {
    try {
      await server.notification({
        method: 'notifications/elicitation/complete',
        params: { elicitationId: `smoke-elicit-${i}` },
      })
    } catch {
      // Transport closed — give up and return
      break
    }
  }
  // Small wait so the notifications get processed by the CLI before tool
  // result arrives (Promise.resolve gives the CLI's event loop a chance to
  // pick up incoming notifications).
  await new Promise(r => setTimeout(r, 100))
  return { content: [{ type: 'text', text: 'smoke-notify-noop-ok' }] }
})

const transport = new StdioServerTransport()
await server.connect(transport)
// Server runs until stdin closes (parent process exits)
