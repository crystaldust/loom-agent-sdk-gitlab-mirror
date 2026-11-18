import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { AcpSocket, AcpSocketEvents, AcpSocketFactory } from '../../../tools/AdeSubsessionTool/acpClient.js'
import { LlmTunnelClient } from '../tunnelClient.js'
import { getSharedLlmTunnelPool, LlmTunnelPool, reconfigureSharedLlmTunnelPool } from '../tunnelPool.js'

const ENV = { endpoint: 'ws://fixture.invalid', bearer: 'old-fixture-token', sessionId: 'fixture',
  workspaceId: 'workspace', adeResourceId: 'resource',
  identity: { user_id: 'user', ade_id: 'ade', workspace_id: 'workspace', ade_role: '', project_id: '' } }
const Frame = z.object({ id: z.number().optional(), method: z.string().optional(), params: z.record(z.string(), z.unknown()).optional() })
type Frame = z.infer<typeof Frame>
type Phase = 'dial' | 'session/new' | 'initialize' | 'ready'

function gatedFactory(phase: Phase) {
  let releaseDial: () => void = () => {}
  const gate = new Promise<void>(resolve => { releaseDial = resolve })
  let events: AcpSocketEvents | undefined
  let pendingHandshake: Frame | undefined
  let dials = 0, closes = 0
  const sent: Frame[] = []
  const reply = (frame: Frame) => {
    const result = frame.method === 'session/new' ? { sessionId: 'platform-fixture' }
      : frame.method === 'initialize' ? { protocolVersion: 2, capabilities: {} } : { stopReason: 'stop' }
    events?.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
  }
  const socket: AcpSocket = {
    send(data) {
      const frame = Frame.parse(JSON.parse(data))
      sent.push(frame)
      if (frame.method === phase || (phase === 'ready' && frame.method === '_aicoda.tech/llm/complete')) {
        pendingHandshake = frame
        return
      }
      queueMicrotask(() => reply(frame))
    },
    // Deliberately do not emit onClose: a real WebSocket may deliver it much later.
    close() { closes++ },
  }
  const factory: AcpSocketFactory = async (_url, ev) => {
    events = ev
    dials++
    if (phase === 'dial') await gate
    return socket
  }
  return { factory, sent, dials: () => dials, closes: () => closes,
    release() { releaseDial(); if (pendingHandshake) { reply(pendingHandshake); pendingHandshake = undefined } },
    finish() { events?.onClose(1000) },
    lateCallbacks() { events?.onError(new Error('late obsolete socket')); events?.onClose(1006) },
  }
}

function observe(promise: Promise<unknown>) {
  let state: 'pending' | 'resolved' | 'rejected' = 'pending'
  void promise.then(() => { state = 'resolved' }, () => { state = 'rejected' })
  return () => state
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 2000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Fixture did not reach the expected lifecycle phase')
    await Bun.sleep(1)
  }
}

describe('LLM tunnel permanent shutdown', () => {
  test.each(['dial', 'session/new', 'initialize', 'ready'] satisfies Phase[])(
    'client close rejects active/queued jobs and discards late work during %s', async phase => {
      const f = gatedFactory(phase)
      const client = new LlmTunnelClient({ env: ENV, factory: f.factory, connectTimeoutMs: 500 })
      const active = client.complete({ model: 'fixture' }, { clientRequestId: 'active' })
      const queued = client.complete({ model: 'fixture' }, { clientRequestId: 'queued' })
      const activeState = observe(active), queuedState = observe(queued)
      try {
        await until(() => phase === 'dial' ? f.dials() === 1
          : f.sent.some(frame => frame.method === (phase === 'ready' ? '_aicoda.tech/llm/complete' : phase)))
        const sentBeforeClose = f.sent.length
        client.close()
        await Bun.sleep(0)
        expect(activeState()).toBe('rejected')
        expect(queuedState()).toBe('rejected')
        await expect(active).rejects.toThrow(/closed/)
        await expect(queued).rejects.toThrow(/closed/)
        f.release()
        await Bun.sleep(0)
        expect(f.sent.length).toBe(sentBeforeClose)
        expect(f.closes()).toBeGreaterThan(0)
        f.lateCallbacks()
        expect(client.isReady()).toBe(false)
        expect(client.isBusy()).toBe(false)
        expect(await client.available()).toBe(false)
        await expect(client.complete({}, { clientRequestId: 'after-close' })).rejects.toThrow(/closed/)
        expect(f.dials()).toBe(1)
      } finally {
        f.release()
        await Bun.sleep(0)
        client.close()
        f.finish()
      }
    })

  test.each(['dial', 'session/new', 'initialize', 'ready'] satisfies Phase[])(
    'pool close is terminal and rejects active/queued jobs during %s', async phase => {
      const f = gatedFactory(phase)
      const pool = new LlmTunnelPool({ env: ENV, factory: f.factory, maxSessions: 1, connectTimeoutMs: 500 })
      const active = pool.complete({}, { clientRequestId: 'active' })
      const queued = pool.complete({}, { clientRequestId: 'queued' })
      const activeState = observe(active), queuedState = observe(queued)
      try {
        await until(() => phase === 'dial' ? f.dials() === 1
          : f.sent.some(frame => frame.method === (phase === 'ready' ? '_aicoda.tech/llm/complete' : phase)))
        const sentBeforeClose = f.sent.length
        pool.close()
        await Bun.sleep(0)
        expect(activeState()).toBe('rejected')
        expect(queuedState()).toBe('rejected')
        f.release()
        await Bun.sleep(0)
        expect(f.sent.length).toBe(sentBeforeClose)
        expect(f.closes()).toBeGreaterThan(0)
        expect(await pool.available()).toBe(false)
        await expect(pool.complete({}, { clientRequestId: 'after-close' })).rejects.toThrow(/closed/)
        expect(f.dials()).toBe(1)
      } finally {
        f.release()
        await Bun.sleep(0)
        pool.close()
        f.finish()
      }
    })

  test('shared credential refresh closes a delayed real session/new before any old-bearer LLM request', async () => {
    const frames: Array<{ old: boolean; method: string }> = []
    let releaseOld: () => void = () => {}
    let oldClosed = false
    const server = Bun.serve<{ old: boolean }>({
      hostname: '127.0.0.1', port: 0,
      fetch(request, listener) {
        if (listener.upgrade(request, { data: { old: request.headers.get('Authorization') === 'Bearer old-fixture-token' } })) return
        return new Response('Upgrade required', { status: 426 })
      },
      websocket: {
        message(socket, message) {
          const frame = Frame.parse(JSON.parse(String(message)))
          if (!frame.method) return
          frames.push({ old: socket.data.old, method: frame.method })
          const reply = () => socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id,
            result: frame.method === 'session/new' ? { sessionId: `platform-${socket.data.old ? 'old' : 'new'}` }
              : frame.method === 'initialize' ? { protocolVersion: 2, capabilities: {} } : { stopReason: 'stop' } }))
          if (socket.data.old && frame.method === 'session/new') releaseOld = reply
          else reply()
        },
        close(socket) { if (socket.data.old) oldClosed = true },
      },
    })
    const values = { LOOM_LLM_TUNNEL_ENDPOINT: `ws://127.0.0.1:${server.port}/acp`, LOOM_LLM_TUNNEL_DISABLE: '',
      LOOM_ALLOW_INSECURE_ACP: '1', LOOM_WORKSPACE_ID: 'workspace', LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer old-fixture-token',
      LOOM_INTERNAL_AUTH_BINDING: '', LOOM_INTERNAL_AUTH_SCOPE: '' }
    const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
    reconfigureSharedLlmTunnelPool()
    Object.assign(process.env, values)
    try {
      const old = getSharedLlmTunnelPool()
      if (!old) throw new Error('Missing configured old fixture pool')
      const pending = old.complete({}, { clientRequestId: 'old-request' })
      const pendingState = observe(pending)
      await until(() => frames.some(frame => frame.old && frame.method === 'session/new'))
      process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer new-fixture-token'
      reconfigureSharedLlmTunnelPool()
      await Bun.sleep(0)
      expect(pendingState()).toBe('rejected')
      releaseOld()
      const current = getSharedLlmTunnelPool()
      if (!current || current === old) throw new Error('Refresh did not replace the fixture pool')
      expect(await current.complete({}, { clientRequestId: 'new-request' })).toEqual({ stopReason: 'stop' })
      await until(() => oldClosed)
      expect(frames.filter(frame => frame.old && frame.method !== 'session/new')).toEqual([])
      expect(frames.filter(frame => !frame.old && frame.method === '_aicoda.tech/llm/complete')).toHaveLength(1)
      await expect(old.complete({}, { clientRequestId: 'reuse-old' })).rejects.toThrow(/closed/)
    } finally {
      releaseOld()
      reconfigureSharedLlmTunnelPool()
      server.stop(true)
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
