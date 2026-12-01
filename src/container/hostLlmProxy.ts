import { normalizeBaseUrl } from '../env.js'
import { errorMessage, scrubApiKey } from '../errors.js'
import {
  LLM_STREAM_CHUNK_BYTES,
  type BridgeLlmAbortFrame,
  type BridgeLlmReqFrame,
} from '../protocol/bridgeV1.js'
import { applyDirectProviderThinkingMode, DEEPSEEK_ANTHROPIC_ROOT, isAnthropicMessagesPath } from '../providerRequestPolicy.js'
import type { ModelConfig } from '../types.js'
import type { PriorityNdjsonWriter } from './priorityWriter.js'

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  // Node.js global fetch transparently decompresses response bodies, so strip content-encoding & content-length.
  'content-encoding',
  'content-length',
])

export class HostLlmProxy {
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly baseUrl: string
  private disposed = false

  constructor(
    private readonly model: ModelConfig,
    private readonly writer: PriorityNdjsonWriter,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.baseUrl = normalizeBaseUrl(model.baseUrl)
  }

  handleRequest(frame: BridgeLlmReqFrame): void {
    if (this.disposed) return
    const controller = new AbortController()
    this.activeControllers.set(frame.reqId, controller)
    void this.forward(frame, controller)
  }

  handleAbort(frame: BridgeLlmAbortFrame): void {
    const controller = this.activeControllers.get(frame.reqId)
    if (controller) {
      this.activeControllers.delete(frame.reqId)
      controller.abort()
    }
  }

  dispose(): void {
    this.disposed = true
    for (const [reqId, controller] of this.activeControllers) {
      this.activeControllers.delete(reqId)
      controller.abort()
    }
  }

  private async forward(frame: BridgeLlmReqFrame, controller: AbortController): Promise<void> {
    const targetUrl = `${this.baseUrl}${frame.path.startsWith('/') ? frame.path : `/${frame.path}`}`
    const requestHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(frame.headers)) {
      const lower = k.toLowerCase()
      if (lower === 'host' || lower === 'connection' || lower === 'content-length' || lower === 'x-api-key' || lower === 'authorization') {
        continue
      }
      requestHeaders[lower] = v
    }
    requestHeaders['x-api-key'] = this.model.apiKey

    // The runtime owns response and idle timeouts. Closing its loopback stream
    // sends llm.abort to cancel this request.
    try {
      let body = frame.body
      if (this.baseUrl === DEEPSEEK_ANTHROPIC_ROOT && isAnthropicMessagesPath(frame.path)) {
        // Runtime 看到的是容器回环地址。宿主按真实端点补默认策略，并保留 Runtime 的主对话选择。
        const parsed: { thinking?: { type?: unknown } } | null = JSON.parse(body)
        const request = { method: frame.method, path: frame.path, body: parsed as unknown }
        applyDirectProviderThinkingMode(this.baseUrl, request, this.model.thinking === true && parsed?.thinking?.type === 'enabled')
        body = JSON.stringify(request.body)
      }
      const response = await this.fetchImpl(targetUrl, {
        method: 'POST',
        headers: requestHeaders,
        body,
        signal: controller.signal,
        redirect: 'manual',
      })

      if (controller.signal.aborted || this.disposed) return

      if (REDIRECT_STATUS_CODES.has(response.status)) {
        // Do not relay Location or follow it with the host credential and request body.
        void response.body?.cancel().catch(() => {})
        this.writer.writeBulk({
          kind: 'llm.res.err',
          reqId: frame.reqId,
          code: 'upstream_redirect_rejected',
          message: `Upstream model endpoint returned HTTP ${response.status}. Configure baseUrl with the final endpoint.`,
        })
        return
      }

      const responseHeaders: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (!HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) {
          responseHeaders[lower] = value
        }
      })

      this.writer.writeBulk({
        kind: 'llm.res.head',
        reqId: frame.reqId,
        status: response.status,
        headers: responseHeaders,
      })

      if (!response.body) {
        this.writer.writeBulk({ kind: 'llm.res.end', reqId: frame.reqId })
        return
      }

      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (controller.signal.aborted || this.disposed) {
            await reader.cancel().catch(() => {})
            return
          }
          if (!value || value.byteLength === 0) continue

          for (let offset = 0; offset < value.byteLength; offset += LLM_STREAM_CHUNK_BYTES) {
            const slice = value.subarray(offset, Math.min(value.byteLength, offset + LLM_STREAM_CHUNK_BYTES))
            this.writer.writeBulk({
              kind: 'llm.res.chunk',
              reqId: frame.reqId,
              encoding: 'base64',
              data: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('base64'),
            })
          }
        }
        if (!controller.signal.aborted && !this.disposed) {
          this.writer.writeBulk({ kind: 'llm.res.end', reqId: frame.reqId })
        }
      } finally {
        reader.releaseLock()
      }
    } catch (err) {
      if (controller.signal.aborted || this.disposed) return
      const cleanMessage = scrubApiKey(errorMessage(err), this.model.apiKey)
      this.writer.writeBulk({
        kind: 'llm.res.err',
        reqId: frame.reqId,
        code: 'upstream_network_error',
        message: cleanMessage,
      })
    } finally {
      this.activeControllers.delete(frame.reqId)
    }
  }
}
