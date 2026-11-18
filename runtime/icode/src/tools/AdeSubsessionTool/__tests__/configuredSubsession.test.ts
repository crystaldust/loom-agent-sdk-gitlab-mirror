import { describe, expect, it } from 'bun:test'
import type { AcpSocket, AcpSocketFactory } from '../acpClient.js'
import { runConfiguredSubsession } from '../configuredSubsession.js'
import type { SubsessionEnv } from '../types.js'

const TEST_ENV: SubsessionEnv = {
  endpoint: 'ws://127.0.0.1:43123/api/acp/connect',
  createMode: 'acp',
  serverUrl: 'https://loom.example',
  adeResourceId: '29',
  bearer: 'test-bearer',
  identity: {
    user_id: '100',
    ade_id: '200',
    workspace_id: 'workspace-1',
    ade_role: 'Operator',
    project_id: 'project-1',
  },
}

describe('runConfiguredSubsession', () => {
  it('使用显式 environment/socketFactory 并原样转发 activity', async () => {
    const activities: unknown[] = []
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const message = JSON.parse(data)
          const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })))
          const notify = (params: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params })))
          if (message.method === 'initialize') reply({ protocolVersion: 2, agentCapabilities: {} })
          if (message.method === 'session/new') reply({ sessionId: 'child-session-1' })
          if (message.method === 'session/prompt') {
            notify({
              sessionId: message.params.sessionId,
              update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'in_progress', title: 'search', kind: 'search', rawInput: { query: 'query' } },
            })
            notify({ sessionId: message.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'done' } } })
            notify({ sessionId: message.params.sessionId, update: { sessionUpdate: 'state_update', state: 'idle' } })
            reply({ stopReason: 'end_turn' })
          }
          if (message.method === 'session/close' || message.method === 'session/delete') reply({})
        },
        close() {},
      }
      return socket
    }

    const { result } = await runConfiguredSubsession(
      { prompt: 'query', title: 'integration child' },
      new AbortController().signal,
      {
        environment: TEST_ENV,
        socketFactory: factory,
        onActivity: activity => activities.push(activity),
        deleteOnClose: true,
        caller: 'integration_subsession',
      },
    )

    expect(result.content).toBe('done')
    expect(activities).toContainEqual(expect.objectContaining({ kind: 'tool_use' }))
  })
})
