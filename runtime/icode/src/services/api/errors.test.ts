import { describe, it, expect } from 'bun:test'
import { APIError } from '@anthropic-ai/sdk'
import {
  getAssistantMessageFromError,
  IMAGE_UNSUPPORTED_ERROR_MESSAGE,
  isImageUnsupportedByModelError,
  isImageUnsupportedMessage,
  isMediaSizeError,
  MULTIMODAL_NOT_CONFIGURED_ERROR_MESSAGE,
} from './errors.js'
import {
  buildLlmTunnelInternalErrorDetail,
  LLM_TUNNEL_INTERNAL_ERROR_MESSAGE,
} from '../llmTunnel/internalError.js'

describe('isImageUnsupportedByModelError', () => {
  it('matches capability-rejection wording across the keyword families', () => {
    expect(
      isImageUnsupportedByModelError('This model does not support image input'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('Vision is not supported by this model'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('multimodal input is unsupported here'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('model does not have vision capabilities'),
    ).toBe(true)
    expect(isImageUnsupportedByModelError('cannot process image')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isImageUnsupportedByModelError('IMAGE NOT SUPPORTED')).toBe(true)
  })

  it('requires an image/vision/multimodal keyword (no false positive on generic errors)', () => {
    expect(isImageUnsupportedByModelError('This operation is not supported')).toBe(
      false,
    )
    expect(isImageUnsupportedByModelError('rate limit exceeded')).toBe(false)
  })

  it('requires a not-supported phrase (image mention alone is not enough)', () => {
    expect(isImageUnsupportedByModelError('image received successfully')).toBe(
      false,
    )
  })

  it('excludes media-size errors so an oversized image is not misread as unsupported', () => {
    const sizeErr = 'image exceeds 5 MB maximum: 5316852 bytes > 5242880 bytes'
    expect(isMediaSizeError(sizeErr)).toBe(true)
    expect(isImageUnsupportedByModelError(sizeErr)).toBe(false)
  })

  it('returns false on empty input', () => {
    expect(isImageUnsupportedByModelError('')).toBe(false)
  })

  it('matches "disabled" wording for vision/multimodal (gated by L1 keyword)', () => {
    // 部分代理 / LiteLLM router 关闭多模态时返回 "multimodal capability disabled"
    // / "vision disabled" 等措辞，原 not-support 短语集漏判。补 'disabled' 后命中。
    expect(
      isImageUnsupportedByModelError('multimodal capability disabled'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('vision capabilities disabled for this model'),
    ).toBe(true)
    expect(isImageUnsupportedByModelError('image input disabled')).toBe(true)
  })

  it('does NOT match generic "disabled" without a vision/image/multimodal L1 keyword', () => {
    // false-positive 守门：L1 双层 AND 结构必须保留，避免把"功能 X disabled"误报。
    expect(isImageUnsupportedByModelError('feature disabled')).toBe(false)
    expect(
      isImageUnsupportedByModelError('streaming has been disabled by admin'),
    ).toBe(false)
    expect(isImageUnsupportedByModelError('account disabled')).toBe(false)
  })

  it('matches additional defensive phrases for non-vision model rejection', () => {
    expect(isImageUnsupportedByModelError('image cannot handle this input')).toBe(
      true,
    )
    expect(isImageUnsupportedByModelError('model not capable of vision')).toBe(
      true,
    )
    expect(
      isImageUnsupportedByModelError('multimodal feature not enabled'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('image content not allowed by this model'),
    ).toBe(true)
    expect(
      isImageUnsupportedByModelError('visual input rejected by provider'),
    ).toBe(true)
  })

  it('does NOT match defensive phrases without image/vision/multimodal keyword', () => {
    expect(isImageUnsupportedByModelError('cannot handle request')).toBe(false)
    expect(isImageUnsupportedByModelError('not capable of processing')).toBe(
      false,
    )
    expect(isImageUnsupportedByModelError('feature not enabled')).toBe(false)
  })

  it('recognizes the inferred-400 fallback phrase set by getAssistantMessageFromError (方案A contract)', () => {
    // The unclassified-400-with-images fallback writes this canonical errorDetails
    // so QueryEngine strips images via this predicate. If the phrase or the
    // matcher drifts apart, the poison-recovery path silently breaks.
    expect(
      isImageUnsupportedByModelError(
        'image input not supported (inferred from unclassified 400): 400 bad request',
      ),
    ).toBe(true)
  })
})

describe('isImageUnsupportedMessage', () => {
  it('is true only for API error messages whose errorDetails match', () => {
    expect(
      isImageUnsupportedMessage({
        isApiErrorMessage: true,
        errorDetails: 'This model does not support image input',
      }),
    ).toBe(true)
    expect(
      isImageUnsupportedMessage({
        isApiErrorMessage: true,
        errorDetails:
          'image input not supported (inferred from unclassified 400): boom',
      }),
    ).toBe(true)
  })

  it('is false when not flagged as an API error message', () => {
    expect(
      isImageUnsupportedMessage({
        isApiErrorMessage: false,
        errorDetails: 'model does not support image input',
      }),
    ).toBe(false)
    // Ordinary assistant prose mentioning "doesn't support images" must not strip.
    expect(
      isImageUnsupportedMessage({
        errorDetails: "I'm sorry, this model doesn't support image input",
      }),
    ).toBe(false)
  })

  it('is false when errorDetails is missing or non-matching', () => {
    expect(isImageUnsupportedMessage({})).toBe(false)
    expect(isImageUnsupportedMessage({ isApiErrorMessage: true })).toBe(false)
    expect(
      isImageUnsupportedMessage({
        isApiErrorMessage: true,
        errorDetails: 'rate limit exceeded',
      }),
    ).toBe(false)
  })
})

describe('ADE 未配置多模态（-32052 → 422）在聊天正文里的形态', () => {
  const body = JSON.stringify({
    error: {
      type: 'multimodal_error',
      reason: 'not_configured',
      message: 'multimodal model not configured for this ADE',
      detail: 'ADE未配置多模态模型，请在个人设置中修改ADE配置或联系管理员配置多模态模型',
    },
  })

  it('返回可读引导，而不是把 422 响应体裸 JSON 甩给用户', () => {
    // tunnelFetch 合成 422 → SDK 抛 APIError，实例身份已丢，只剩响应体折进 message。
    // 不认下来的话正文就是 `API Error: 422 {"error":{...}}`（spec §0 点名要消灭的形态）。
    const msg = getAssistantMessageFromError(new Error(`422 ${body}`), 'm')
    const content = (msg as any).message.content[0].text as string
    expect(content).toBe(MULTIMODAL_NOT_CONFIGURED_ERROR_MESSAGE)
    expect(content).not.toContain('multimodal_error') // 裸 JSON 没漏进正文
  })

  it('文案不承诺"以纯文本继续"——带图那轮已经以错误收尾了', () => {
    expect(MULTIMODAL_NOT_CONFIGURED_ERROR_MESSAGE).not.toContain('继续')
    expect(MULTIMODAL_NOT_CONFIGURED_ERROR_MESSAGE).toContain('重新发送')
  })

  it('与"模型不支持图片"是两条不同引导（换模型 vs 补 ADE 配置）', () => {
    expect(MULTIMODAL_NOT_CONFIGURED_ERROR_MESSAGE).not.toBe(IMAGE_UNSUPPORTED_ERROR_MESSAGE)
  })
})

describe('LLM Tunnel -32603 在聊天正文里的形态', () => {
  it('保留服务端内部错误语义，不显示 Unable to connect 或网络排查建议', () => {
    const error = new APIError(
      502,
      {
        type: 'error',
        error: buildLlmTunnelInternalErrorDetail('5bb7f8be2bde4f099028dd6244d7fe41'),
      },
      undefined,
      new Headers(),
    )
    const msg = getAssistantMessageFromError(error, 'm')
    const content = (msg as any).message.content[0].text as string
    expect(content).toBe(LLM_TUNNEL_INTERNAL_ERROR_MESSAGE)
    expect(content).not.toContain('Unable to connect')
    expect(content).not.toContain('internet connection')
  })
})

describe('LLM Tunnel unavailable 在聊天正文里的形态', () => {
  it('含图片的请求仍保留结构化错误，不误判为模型不支持图片', () => {
    const error = new APIError(
      400,
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          code: 'llm_tunnel_unavailable',
          message: '[llmTunnel] SSE 降级已关闭，本次请求因隧道不可用而中止。',
          reason: 'capability_unavailable',
          suggested_action: 'retry',
          diagnostic_id: '5bb7f8be2bde4f099028dd6244d7fe41',
        },
      },
      undefined,
      new Headers(),
    )

    const savedApiKey = process.env.LOOM_API_API_KEY
    process.env.LOOM_API_API_KEY = 'test-placeholder-key'
    let msg: ReturnType<typeof getAssistantMessageFromError>
    try {
      msg = getAssistantMessageFromError(error, 'm', {
        messagesForAPI: [
          {
            type: 'user',
            message: {
              content: [
                {
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/png', data: 'AA==' },
                },
              ],
            },
          },
        ],
      })
    } finally {
      if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY
      else process.env.LOOM_API_API_KEY = savedApiKey
    }
    const content = (msg as any).message.content[0].text as string

    expect(content).toContain('API Error: 400')
    expect(content).toContain('"code":"llm_tunnel_unavailable"')
    expect(content).toContain('"diagnostic_id":"5bb7f8be2bde4f099028dd6244d7fe41"')
    expect(content).not.toBe(IMAGE_UNSUPPORTED_ERROR_MESSAGE)
    expect(isImageUnsupportedMessage(msg)).toBe(false)
  })
})
