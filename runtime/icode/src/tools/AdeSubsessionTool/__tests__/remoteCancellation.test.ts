import { describe, expect, it } from 'bun:test'
import { runAcpSubsession, type AcpSocketFactory } from '../acpClient.js'

describe('remote subsession cancellation', () => {
  for (const terminal of ['response', 'idle'] as const) {
    it(`${terminal}: reports remote cancelled while preserving partial content`, async () => {
      const controller = new AbortController()
      const factory: AcpSocketFactory = async (_url, events) => ({
        send(data) {
          const frame = JSON.parse(data)
          const reply = (result: unknown) => queueMicrotask(() => events.onMessage(JSON.stringify({
            jsonrpc: '2.0', id: frame.id, result,
          })))
          if (frame.method === 'session/new') reply({ sessionId: 'S' })
          else if (frame.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: {} })
          else if (frame.method === 'session/prompt') {
            queueMicrotask(() => {
              const update = (body: unknown) => events.onMessage(JSON.stringify({
                jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: body },
              }))
              update({ sessionUpdate: 'agent_message_chunk', messageId: 'M', content: { type: 'text', text: 'partial result' } })
              if (terminal === 'idle') update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
              reply({ stopReason: 'cancelled' })
            })
          } else if (frame.method === 'session/close' || frame.method === 'session/delete') reply(null)
        },
        close() { events.onClose(1000) },
      })
      const { result } = await runAcpSubsession({
        factory, endpoint: 'ws://fixture',
        identity: { user_id: 'U', ade_id: 'A', workspace_id: 'W', ade_role: 'Op', project_id: '' },
        prompt: 'test', processMode: 'default', createViaSessionNew: true,
        signal: controller.signal, connectTimeoutMs: 1000, idleTimeoutMs: 1000,
        absoluteTimeoutMs: 2000, heartbeatIntervalMs: 0, budgetChars: 16000, deleteOnClose: true,
      })
      expect(controller.signal.aborted).toBe(false)
      expect(result).toMatchObject({
        content: 'partial result', stop_reason: 'cancelled',
        error: { code: 'cancelled', retryable: false },
      })
    })
  }
})
