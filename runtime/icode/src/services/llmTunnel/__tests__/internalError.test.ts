import { describe, expect, test } from 'bun:test'
import Anthropic, { APIError } from '@anthropic-ai/sdk'
import {
  buildLlmTunnelInternalErrorDetail,
  extractLlmTunnelInternalError,
  isLlmTunnelInternalApiError,
  isLlmTunnelInternalRpcError,
  LLM_TUNNEL_INTERNAL_ERROR_TYPE,
} from '../internalError.js'
import { LlmTunnelRpcError } from '../tunnelClient.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'

const DIAGNOSTIC_ID = '5bb7f8be2bde4f099028dd6244d7fe41'

describe('LLM Tunnel 内部错误契约', () => {
  test('只把 -32603 识别为内部错误，不扩大到既有网关/上游错误', () => {
    expect(isLlmTunnelInternalRpcError(new LlmTunnelRpcError(-32603, {}, '内部错误'))).toBe(true)
    expect(isLlmTunnelInternalRpcError(new LlmTunnelRpcError(-32051, {}, 'gateway'))).toBe(false)
    expect(isLlmTunnelInternalRpcError(new LlmTunnelRpcError(-32050, {}, 'upstream'))).toBe(false)
    expect(isLlmTunnelInternalRpcError(new Error('内部错误'))).toBe(false)
  })

  test('只把 32 位十六进制 trace ID 放进可展示错误体', () => {
    expect(buildLlmTunnelInternalErrorDetail(DIAGNOSTIC_ID)).toEqual({
      type: LLM_TUNNEL_INTERNAL_ERROR_TYPE,
      message: '模型服务内部错误（LLM Tunnel -32603）。连接已建立，并非本机断网。',
      diagnostic_id: DIAGNOSTIC_ID,
    })
    expect(buildLlmTunnelInternalErrorDetail('raw backend text')).toEqual({
      type: LLM_TUNNEL_INTERNAL_ERROR_TYPE,
      message: '模型服务内部错误（LLM Tunnel -32603）。连接已建立，并非本机断网。',
    })
  })

  test('从 SDK 的直接与外层 error 包裹形状提取类型和诊断 ID，不匹配人读文案', () => {
    const detail = buildLlmTunnelInternalErrorDetail(DIAGNOSTIC_ID)
    expect(extractLlmTunnelInternalError({ error: detail })).toEqual({ diagnosticId: DIAGNOSTIC_ID })
    expect(extractLlmTunnelInternalError({ error: { error: detail } })).toEqual({ diagnosticId: DIAGNOSTIC_ID })
    expect(extractLlmTunnelInternalError(new Error(JSON.stringify({ type: 'error', error: detail })))).toEqual({
      diagnosticId: DIAGNOSTIC_ID,
    })
    expect(extractLlmTunnelInternalError({ message: 'llm_tunnel_internal_error' })).toBeNull()
    expect(extractLlmTunnelInternalError({ error: { type: 'api_error', diagnostic_id: DIAGNOSTIC_ID } })).toBeNull()
  })

  test('首帧后 -32603 穿过真实 SDK SSE 边界后仍可识别并提取诊断 ID', async () => {
    const fetch = wrapFetchWithLlmTunnel(
      async () => new Response('unused'),
      () => ({
        available: async () => true,
        complete: async (_body: unknown, options: { onChunk: (chunk: unknown) => void }) => {
          options.onChunk({
            id: 'c1',
            model: 'm',
            choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }],
          })
          throw new LlmTunnelRpcError(-32603, {}, '内部错误')
        },
        cacheControlSupported: () => false,
        multimodalSupported: () => 'unknown' as const,
      }) as any,
    )
    const client = new Anthropic({
      apiKey: 'test',
      baseURL: 'https://api.example',
      fetch: fetch as typeof globalThis.fetch,
      maxRetries: 0,
    })
    let thrown: unknown = null
    try {
      const result = await client.beta.messages.create({
        model: 'm',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }).withResponse()
      for await (const _ of result.data) {
        // consume
      }
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(APIError)
    const extracted = extractLlmTunnelInternalError(thrown)
    expect(extracted?.diagnosticId).toMatch(/^[0-9a-f]{32}$/)
    expect(isLlmTunnelInternalApiError(thrown)).toBe(true)
  })
})
