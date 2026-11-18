import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { resetSharedLlmTunnelPoolForTest } from '../../llmTunnel/tunnelPool.js'
import type { MultimodalSupport } from '../../llmTunnel/tunnelClient.js'
import {
  __setMultimodalProbeForTest,
  effectiveMultimodalSupport,
  markBaseModelImageUnsupported,
  resetMultimodalCapabilityForTest,
  shouldAttemptDirectBaseModel,
} from '../capability.js'

const previousDisable = process.env.LOOM_LLM_TUNNEL_DISABLE
const previousGate = process.env.LOOM_MULTIMODAL_GATE

beforeEach(() => {
  process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
  delete process.env.LOOM_MULTIMODAL_GATE
  resetSharedLlmTunnelPoolForTest()
  resetMultimodalCapabilityForTest()
})

afterEach(() => {
  if (previousDisable === undefined) delete process.env.LOOM_LLM_TUNNEL_DISABLE
  else process.env.LOOM_LLM_TUNNEL_DISABLE = previousDisable
  if (previousGate === undefined) delete process.env.LOOM_MULTIMODAL_GATE
  else process.env.LOOM_MULTIMODAL_GATE = previousGate
  resetSharedLlmTunnelPoolForTest()
  resetMultimodalCapabilityForTest()
})

describe('LLM 隧道默认主模型首试', () => {
  test.each<MultimodalSupport>(['supported', 'unsupported', 'unknown'])(
    '没有首试能力广告，辅助能力为 %s 时仍先试主模型', support => {
      __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => support })
      expect(shouldAttemptDirectBaseModel('model-a')).toBe(true)
      expect(effectiveMultimodalSupport('model-a')).toBe('supported')
      markBaseModelImageUnsupported('model-a')
      expect(shouldAttemptDirectBaseModel('model-a')).toBe(false)
      expect(effectiveMultimodalSupport('model-a')).toBe(support)
      expect(shouldAttemptDirectBaseModel('model-b')).toBe(true)
    },
  )

  test('未配置 LLM 隧道时保留原有出站策略', () => {
    expect(shouldAttemptDirectBaseModel('model-a')).toBe(false)
    expect(effectiveMultimodalSupport('model-a')).toBe('unknown')
  })

  test('显式关闭多模态门控时保留退路', () => {
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unsupported' })
    process.env.LOOM_MULTIMODAL_GATE = '0'
    expect(shouldAttemptDirectBaseModel('model-a')).toBe(false)
    expect(effectiveMultimodalSupport('model-a')).toBe('unknown')
  })
})
