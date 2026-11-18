import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { harness, noopRunner, until } from './appServerDaemonTestHarness.js'
import {
  getSharedLlmTunnelPool,
  resetSharedLlmTunnelPoolForTest,
} from '../services/llmTunnel/tunnelPool.js'

describe('appServerDaemon auth/update (Slice U2)', () => {
  const savedEnv: Record<string, string | undefined> = {}
  const trackedKeys = [
    'LOOM_API_CUSTOM_HEADERS',
    'LOOM_API_AUTH_TOKEN',
    'LOOM_API_API_KEY',
    'LOOM_LLM_TUNNEL_ENDPOINT',
    'LOOM_LLM_TUNNEL_REQUIRED',
    'LOOM_LLM_TUNNEL_FALLBACK',
    'LOOM_LLM_TUNNEL_DISABLE',
    'LOOM_WORKSPACE_ID',
    'LOOM_SERVER_URL',
    'LOOM_INTERNAL_AUTH_BINDING',
    'LOOM_INTERNAL_AUTH_SCOPE',
  ]

  beforeEach(() => {
    for (const k of trackedKeys) {
      savedEnv[k] = process.env[k]
    }
    resetSharedLlmTunnelPoolForTest()
  })

  afterEach(() => {
    for (const k of trackedKeys) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
    resetSharedLlmTunnelPoolForTest()
  })

  it('updates whitelisted env keys and reconfigures the shared LLM tunnel pool', async () => {
    process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://old.example.com/llm'
    process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer old-token'
    process.env.LOOM_WORKSPACE_ID = 'ws-1'
    process.env.LOOM_LLM_TUNNEL_DISABLE = ''

    const poolBefore = getSharedLlmTunnelPool()
    expect(poolBefore).not.toBeNull()
    expect(poolBefore?.endpointForTrace()).toBe('wss://old.example.com/llm')

    const h = harness(noopRunner)
    h.ch.push({
      id: 1,
      method: 'auth/update',
      params: {
        env: {
          LOOM_LLM_TUNNEL_ENDPOINT: 'wss://new.example.com/llm',
          LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer new-token',
          LOOM_API_AUTH_TOKEN: 'new-token',
          LOOM_INTERNAL_AUTH_BINDING: '',
          LOOM_INTERNAL_AUTH_SCOPE: '',
        },
      },
    })
    await until(() => !!h.resultFor(1))
    h.ch.close()
    await h.done

    const res = h.resultFor(1)!.result
    expect(res.ok).toBe(true)
    expect(process.env.LOOM_API_AUTH_TOKEN).toBe('new-token')
    expect(process.env.LOOM_INTERNAL_AUTH_BINDING).toBe('')

    const poolAfter = getSharedLlmTunnelPool()
    expect(poolAfter).not.toBeNull()
    expect(poolAfter).not.toBe(poolBefore)
    expect(poolAfter?.endpointForTrace()).toBe('wss://new.example.com/llm')
  })

  it('clears credentials and disables the shared LLM tunnel pool when clear=true', async () => {
    process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://old.example.com/llm'
    process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer old-token'
    process.env.LOOM_API_AUTH_TOKEN = 'old-token'
    process.env.LOOM_WORKSPACE_ID = 'ws-1'
    process.env.LOOM_LLM_TUNNEL_DISABLE = ''

    expect(getSharedLlmTunnelPool()).not.toBeNull()

    const h = harness(noopRunner)
    h.ch.push({
      id: 1,
      method: 'auth/update',
      params: { clear: true },
    })
    await until(() => !!h.resultFor(1))
    h.ch.close()
    await h.done

    expect(h.resultFor(1)!.result.ok).toBe(true)
    expect(process.env.LOOM_API_CUSTOM_HEADERS).toBe('')
    expect(process.env.LOOM_API_AUTH_TOKEN).toBe('')
    expect(getSharedLlmTunnelPool()).toBeNull()
  })

  it('keeps an in-flight inference alive when the same credentials are synchronized again', async () => {
    let completeRequestId: number | undefined
    let replyToComplete: (() => void) | undefined
    const server = Bun.serve({
      port: 0,
      fetch(req, server) {
        if (server.upgrade(req)) return
        return new Response('Expected WebSocket upgrade', { status: 400 })
      },
      websocket: {
        message(socket, data) {
          const frame = JSON.parse(String(data))
          if (frame.method === 'session/new') {
            socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'auth-update-test' } }))
          } else if (frame.method === 'initialize') {
            socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 2, capabilities: {} } }))
          } else if (frame.method === '_aicoda.tech/llm/complete') {
            completeRequestId = frame.id
            replyToComplete = () => socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } }))
          }
        },
      },
    })
    const env = {
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer same-token',
      LOOM_API_AUTH_TOKEN: 'same-token',
      LOOM_LLM_TUNNEL_ENDPOINT: `ws://127.0.0.1:${server.port}/llm`,
      LOOM_SERVER_URL: `http://127.0.0.1:${server.port}`,
      LOOM_WORKSPACE_ID: 'ws-1',
      LOOM_LLM_TUNNEL_DISABLE: '',
    }
    Object.assign(process.env, env)
    const pool = getSharedLlmTunnelPool()!
    const completion = pool.complete({ model: 'test-model', messages: [] }, { clientRequestId: 'inflight-auth-update' })
    // Attach the rejection handler before the update can close the socket.
    const outcome = completion.then(result => ({ result }), error => ({ error }))
    const h = harness(noopRunner)
    try {
      await until(() => completeRequestId !== undefined)
      h.ch.push({ id: 1, method: 'auth/update', params: { env } })
      await until(() => !!h.resultFor(1))
      expect(getSharedLlmTunnelPool()).toBe(pool)
      replyToComplete!()
      expect(await outcome).toEqual({ result: { stopReason: 'stop' } })
    } finally {
      h.ch.close()
      await h.done
      pool.close()
      server.stop(true)
      await outcome
    }
  })

  it('rejects non-whitelisted env keys with invalid_params', async () => {
    const h = harness(noopRunner)
    h.ch.push({
      id: 1,
      method: 'auth/update',
      params: {
        env: {
          PATH: '/tmp/malicious',
        },
      },
    })
    await until(() => !!h.errorFor(1))
    h.ch.close()
    await h.done

    const err = h.errorFor(1)!.error
    expect(err.code).toBe('invalid_params')
    expect(err.message).toContain('PATH')
  })
})
