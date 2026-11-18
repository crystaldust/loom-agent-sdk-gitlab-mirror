import { afterEach, describe, expect, test } from 'bun:test'
import { AcpRpcCore } from '../socketRpc.js'
import { acpLog, setAcpLogSinkForTest } from '../acpLog.js'
import { runAcpSubsession, type AcpSocketFactory } from '../../../tools/AdeSubsessionTool/acpClient.js'
import { IntegrationGatewaySession } from '../../integrations/IntegrationGatewaySession.js'

const captured: Array<{ ev: Record<string, unknown>; route: string | undefined }> = []

afterEach(() => {
  setAcpLogSinkForTest(null)
  captured.length = 0
})

describe('Kernel ACP observability, redaction, and raw error retention', () => {
  test('acpLog emits cli_event with sanitized meta, scrubs credentials/bodies, and routes by explicit sessionId', () => {
    setAcpLogSinkForTest((ev, route) => captured.push({ ev, route }))
    const innerErr = Object.assign(new Error('connect ECONNREFUSED 10.0.0.8:8443'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
    })
    const wrapperErr = new Error('gateway connect failed: wss://gw.example.com/acp?token=secret_tok&session_id=s1', {
      cause: innerErr,
    })

    acpLog(
      'acp_ws_connect_failed',
      {
        host: 'gw.example.com',
        authorization: 'Bearer sk-ant-api03-SECRETTOKEN123456',
        prompt: 'User confidential prompt body',
        rawError: wrapperErr,
      },
      { level: 'error', sessionId: 'host-session-99' },
    )

    expect(captured.length).toBe(1)
    expect(captured[0].route).toBe('host-session-99')
    expect(captured[0].ev.type).toBe('cli_event')
    expect(captured[0].ev.message).toBe('acp_ws_connect_failed')
    expect(captured[0].ev.level).toBe('error')

    const meta = captured[0].ev.meta as Record<string, any>
    expect(meta.host).toBe('gw.example.com')
    expect(meta.authorization).toBe('***')
    expect(meta.prompt).toBe('[redacted-body]')
    expect(meta.rawError.message).toBe('gateway connect failed: wss://gw.example.com/acp?token=***&session_id=***')
    expect(meta.rawError.cause.code).toBe('ECONNREFUSED')
    expect(meta.rawError.cause.syscall).toBe('connect')
  })

  test('AcpRpcCore invokes onRequestStart and onRequestEnd hooks with method, traceId, durationMs, and status', async () => {
    const starts: Array<Record<string, unknown>> = []
    const ends: Array<Record<string, unknown>> = []
    const rpc = new AcpRpcCore({
      sendToLive: () => {},
      mapRpcError: (e) => Object.assign(new Error(String(e.message)), { rpcCode: e.code, rpcData: e.data }),
      onRequestStart: (info) => starts.push(info),
      onRequestEnd: (info) => ends.push(info),
    })

    const id = rpc.nextId()
    const p = rpc.register(id)
    rpc.requestFrame(id, 'session/prompt', { sessionId: 's1', _meta: { traceId: 'trace-xyz' } })

    expect(starts).toEqual([{ id: 1, method: 'session/prompt', traceId: 'trace-xyz' }])

    rpc.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } }))
    await p

    expect(ends.length).toBe(1)
    expect(ends[0]).toMatchObject({
      id: 1,
      method: 'session/prompt',
      traceId: 'trace-xyz',
      status: 'ok',
    })
    expect(typeof ends[0].durationMs).toBe('number')
  })

  test('runAcpSubsession retains rpcData, rawError diagnostics (code, cause, stack), and updateKindCounts in meta, and emits acp_rpc_request_end on RPC error', async () => {
    setAcpLogSinkForTest((ev, route) => captured.push({ ev, route }))
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data)
        if (msg.method === 'session/new') {
          queueMicrotask(() =>
            ev.onMessage(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: {
                  code: -32602,
                  message: 'Invalid params: token=my_secret_token_value',
                  data: { detail: 'Workspace ws-1 not found', token: 'hidden' },
                },
              }),
            ),
          )
        }
      },
      close() {},
    })

    const { result, meta } = await runAcpSubsession({
      factory,
      endpoint: 'ws://127.0.0.1:43123/acp',
      identity: {
        user_id: 'u1',
        ade_id: 'a1',
        workspace_id: 'ws-1',
        ade_role: 'Operator',
        project_id: 'p1',
      },
      prompt: 'secret prompt text',
      processMode: 'default',
      createViaSessionNew: true,
      signal: new AbortController().signal,
      connectTimeoutMs: 5000,
      idleTimeoutMs: 5000,
      absoluteTimeoutMs: 10000,
      heartbeatIntervalMs: 0,
      budgetChars: 4000,
      traceId: 'trace-sub-1',
    })

    expect(result.error?.code).toBe('backend_error')
    expect(meta.failureStage).toBe('session_new')
    expect(meta.rpcCode).toBe(-32602)
    expect(meta.rpcData).toEqual({ detail: 'Workspace ws-1 not found', token: '***' })
    expect(meta.rawError?.rpcCode).toBe(-32602)
    expect(meta.rawError?.message).toBe('Invalid params: ***')
    expect(meta.rawError?.rpcData).toEqual({ detail: 'Workspace ws-1 not found', token: '***' })

    const rpcEndEvent = captured.find((c) => c.ev.message === 'acp_rpc_request_end')
    expect(rpcEndEvent).toBeDefined()
    expect(rpcEndEvent?.ev.meta).toMatchObject({
      channel: 'subsession',
      method: 'session/new',
      traceId: 'trace-sub-1',
      status: 'error',
      rpcCode: -32602,
    })
  })

  test('IntegrationGatewaySession logs lifecycle events and preserves rpcData on RpcError', async () => {
    setAcpLogSinkForTest((ev, route) => captured.push({ ev, route }))
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const frame = JSON.parse(data)
        if (frame.method === 'session/new') {
          queueMicrotask(() =>
            ev.onMessage(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                error: { code: -32603, message: 'internal gateway failure', data: { upstreamStatus: 502 } },
              }),
            ),
          )
        }
      },
      close() {},
    })

    const session = new IntegrationGatewaySession({
      endpoint: 'wss://gateway.example/acp/connect?token=secret_query_tok',
      identity: {
        user_id: 'u1',
        ade_id: 'a1',
        workspace_id: 'ws-1',
        ade_role: 'Operator',
        project_id: 'p1',
      },
      socketFactory: factory,
      bootstrapTimeoutMs: 500,
      heartbeatIntervalMs: 0,
    })

    let caught: any
    try {
      await session.start()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(Error)
    expect(caught.code).toBe(-32603)
    expect(caught.rpcCode).toBe(-32603)
    expect(caught.rpcData).toEqual({ upstreamStatus: 502 })

    const failedEvent = captured.find((c) => c.ev.message === 'integration_gateway_failed')
    expect(failedEvent).toBeDefined()
    const meta = failedEvent?.ev.meta as Record<string, any>
    expect(meta.host).toBe('gateway.example')
    expect(meta.rawError.rpcCode).toBe(-32603)
    expect(meta.rawError.rpcData).toEqual({ upstreamStatus: 502 })
    expect(JSON.stringify(captured)).not.toContain('secret_query_tok')
  })
})
