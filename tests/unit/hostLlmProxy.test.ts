import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { HostLlmProxy } from '../../src/container/hostLlmProxy.js'
import { PriorityNdjsonWriter } from '../../src/container/priorityWriter.js'
import { BridgeContainerToHostFrameSchema, BridgeHostToContainerFrameSchema } from '../../src/protocol/bridgeV1.js'

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

it('rejects malformed thinking payloads at the bridge frame boundary', () => {
  const payload = {
    type: 'thinking.discarded',
    sessionId: 'session', sessionInstanceId: 'instance', sequence: 8, runId: 'run', timestamp: 1,
  }
  const frame = { kind: 'evt', channel: 'agent.event' }
  expect(BridgeContainerToHostFrameSchema.safeParse({ ...frame, payload: { ...payload, blockIds: ['block-1'] } }).success).toBe(true)
  expect(BridgeContainerToHostFrameSchema.safeParse({ ...frame, payload: { ...payload, blockIds: 7 } }).success).toBe(false)
})

describe('host model proxy redirects', () => {
  it('rejects a 307 before sending the credential or body to the redirected origin', async () => {
    const apiKey = 'fixture-model-key'
    const receivedDestination = vi.fn()
    const destination = createServer((_req, res) => {
      receivedDestination()
      res.end('fixture response')
    })
    const receivedUpstream = vi.fn()
    let destinationUrl = ''
    const upstream = createServer((req, res) => {
      receivedUpstream(req.headers['x-api-key'])
      req.resume()
      res.writeHead(307, { location: destinationUrl })
      res.end()
    })
    const output = new PassThrough()
    const writer = new PriorityNdjsonWriter(output)
    const frames: unknown[] = []
    output.setEncoding('utf8')
    output.on('data', (lines: string) => {
      for (const line of lines.split('\n').filter(Boolean)) {
        frames.push(BridgeHostToContainerFrameSchema.parse(JSON.parse(line)))
      }
    })
    let proxy: HostLlmProxy | undefined
    try {
      destinationUrl = `${await listen(destination)}/redirected`
      proxy = new HostLlmProxy({
        protocol: 'anthropic-messages',
        baseUrl: await listen(upstream),
        model: 'fixture',
        apiKey,
        maxContextTokens: 1000,
        maxOutputTokens: 100,
      }, writer)
      proxy.handleRequest({
        kind: 'llm.req',
        reqId: 'redirect-test',
        method: 'POST',
        path: '/v1/messages',
        headers: { 'content-type': 'application/json' },
        body: '{"fixture":true}',
      })

      await vi.waitFor(() => {
        expect(frames.at(-1)).toMatchObject({ kind: expect.stringMatching(/^llm\.res\.(end|err)$/) })
      })
      expect(receivedUpstream).toHaveBeenCalledExactlyOnceWith(apiKey)
      expect(receivedDestination).not.toHaveBeenCalled()
      expect(frames).toEqual([{
        kind: 'llm.res.err',
        reqId: 'redirect-test',
        code: 'upstream_redirect_rejected',
        message: expect.stringContaining('HTTP 307'),
      }])
    } finally {
      proxy?.dispose()
      writer.close()
      output.destroy()
      await Promise.all([close(upstream), close(destination)])
    }
  })
})

it('forwards an active stream that lasts longer than the configured response and idle timeout', async () => {
  const upstream = createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: 0\n\n')
    let chunk = 0
    const stream = setInterval(() => {
      res.write(`data: ${++chunk}\n\n`)
      if (chunk === 5) res.end()
    }, 40)
    res.once('close', () => clearInterval(stream))
  })
  const output = new PassThrough()
  const writer = new PriorityNdjsonWriter(output)
  const frames: Array<{ kind: string }> = []
  output.setEncoding('utf8')
  output.on('data', (lines: string) => {
    for (const line of lines.split('\n').filter(Boolean)) frames.push(JSON.parse(line))
  })
  const proxy = new HostLlmProxy({
    protocol: 'anthropic-messages',
    baseUrl: await listen(upstream),
    model: 'fixture',
    apiKey: 'fixture-model-key',
    maxContextTokens: 1000,
    maxOutputTokens: 100,
    requestTimeoutMs: 150,
  }, writer)
  try {
    proxy.handleRequest({
      kind: 'llm.req',
      reqId: 'steady-stream-test',
      method: 'POST',
      path: '/v1/messages',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    await vi.waitFor(() => expect(frames.at(-1)?.kind).toBe('llm.res.end'))
    expect(frames.filter((frame) => frame.kind === 'llm.res.chunk')).toHaveLength(6)
  } finally {
    proxy.dispose()
    writer.close()
    output.destroy()
    await close(upstream)
  }
})
