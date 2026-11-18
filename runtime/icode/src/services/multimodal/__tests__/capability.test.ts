import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { getIsInteractive, getMainLoopModelOverride, setIsInteractive, setMainLoopModelOverride } from '../../../bootstrap/state.js'
import { runInThread } from '../../../bootstrap/threadContext.js'
import { parseUserSpecifiedModel } from '../../../utils/model/model.js'
import { drainSdkEvents } from '../../../utils/sdkEventQueue.js'
import {
  __setMultimodalProbeForTest,
  __setMultimodalSupportForTest,
  clearMultimodalStateForThread,
  demoteMultimodalUnsupported,
  effectiveMultimodalSupport,
  emitAdeCapabilitiesIfChanged,
  markBaseModelImageUnsupported,
  resetMultimodalCapabilityForTest,
  shouldAttemptDirectBaseModel,
} from '../capability.js'

let prevInteractive = getIsInteractive()
beforeAll(() => {
  prevInteractive = getIsInteractive()
  setIsInteractive(false) // enqueueSdkEvent 只在非交互下入队
})
afterAll(() => {
  setIsInteractive(prevInteractive)
  resetMultimodalCapabilityForTest()
  drainSdkEvents()
})
beforeEach(() => {
  resetMultimodalCapabilityForTest()
  drainSdkEvents()
})

const caps = () => drainSdkEvents().filter((e: any) => e.subtype === 'ade_capabilities') as any[]

describe('emitAdeCapabilitiesIfChanged（spec 2026-08-04 §5 投递机制）', () => {
  test('force：无条件发一帧，值 = 当前有效能力（turn 起点快照语义）', () => {
    __setMultimodalSupportForTest('supported')
    emitAdeCapabilitiesIfChanged(true)
    const e = caps()
    expect(e.length).toBe(1)
    expect(e[0]).toMatchObject({ type: 'system', subtype: 'ade_capabilities', multimodal: 'supported' })
  })

  test('非 force：值未变不重复入队；值变化才补发', () => {
    __setMultimodalSupportForTest('supported')
    emitAdeCapabilitiesIfChanged(true)
    caps() // 清掉首帧
    emitAdeCapabilitiesIfChanged()
    emitAdeCapabilitiesIfChanged()
    expect(caps().length).toBe(0)

    __setMultimodalSupportForTest('unsupported')
    emitAdeCapabilitiesIfChanged()
    expect(caps().map((e) => e.multimodal)).toEqual(['unsupported'])
  })

  test('force 在值未变时仍发（每 turn 起点都要有一帧，新开面板才拿得到）', () => {
    __setMultimodalSupportForTest('unknown')
    emitAdeCapabilitiesIfChanged(true)
    caps()
    emitAdeCapabilitiesIfChanged(true)
    expect(caps().length).toBe(1)
  })

  test('sticky 降级自动补发一帧 unsupported', () => {
    __setMultimodalSupportForTest('supported')
    emitAdeCapabilitiesIfChanged(true)
    caps()
    __setMultimodalSupportForTest(null) // 走真实读取，让 sticky 生效
    demoteMultimodalUnsupported()
    expect(caps().map((e) => e.multimodal)).toEqual(['unsupported'])
    expect(effectiveMultimodalSupport()).toBe('unsupported')
  })

  test('env 退路开启时 emit 值为 unknown（UI 不该拦截）', () => {
    const prev = process.env.LOOM_MULTIMODAL_GATE
    process.env.LOOM_MULTIMODAL_GATE = '0'
    try {
      emitAdeCapabilitiesIfChanged(true)
      expect(caps().map((e) => e.multimodal)).toEqual(['unknown'])
    } finally {
      if (prev === undefined) delete process.env.LOOM_MULTIMODAL_GATE
      else process.env.LOOM_MULTIMODAL_GATE = prev
    }
  })
})

describe('基座模型直发优先与会话态回退（spec 2026-11-09 §4.1–§4.2）', () => {
  test('辅助模型未配置但默认主模型首试 时：首次允许 direct_base，回退后转为 unsupported 并通知宿主', () => {
    __setMultimodalSupportForTest('unsupported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

    expect(shouldAttemptDirectBaseModel('model-a')).toBe(true)
    expect(effectiveMultimodalSupport('model-a')).toBe('supported')
    emitAdeCapabilitiesIfChanged(true, 'model-a')
    expect(caps().map((e) => e.multimodal)).toEqual(['supported'])

    // 基座模型拒图 → 切入 fallback_two_phase，同时因辅助多模态未配置而变为 unsupported
    markBaseModelImageUnsupported('model-a')
    expect(shouldAttemptDirectBaseModel('model-a')).toBe(false)
    expect(effectiveMultimodalSupport('model-a')).toBe('unsupported')
    expect(caps().map((e) => e.multimodal)).toEqual(['unsupported'])
  })

  test('按 (threadId, modelRouteKey) 隔离：切换模型或路由版本后重新允许 direct_base', () => {
    __setMultimodalSupportForTest('supported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

    markBaseModelImageUnsupported('model-text-only')
    expect(shouldAttemptDirectBaseModel('model-text-only')).toBe(false)
    expect(shouldAttemptDirectBaseModel('model-vision')).toBe(true)

    // 修改路由版本后，同名模型也视为新路由，重新尝试 direct_base
    const prevRev = process.env.LOOM_MODEL_ROUTING_REVISION
    process.env.LOOM_MODEL_ROUTING_REVISION = 'rev-2'
    try {
      expect(shouldAttemptDirectBaseModel('model-text-only')).toBe(true)
    } finally {
      if (prevRev === undefined) delete process.env.LOOM_MODEL_ROUTING_REVISION
      else process.env.LOOM_MODEL_ROUTING_REVISION = prevRev
    }
  })

  test('跨 thread 隔离且 clearMultimodalStateForThread 清理本会话回退状态', () => {
    __setMultimodalSupportForTest('supported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })

    runInThread({ threadId: 't-1', turnGeneration: 1 }, () => {
      markBaseModelImageUnsupported('model-a')
      expect(shouldAttemptDirectBaseModel('model-a')).toBe(false)
    })
    runInThread({ threadId: 't-2', turnGeneration: 1 }, () => {
      expect(shouldAttemptDirectBaseModel('model-a')).toBe(true)
    })
    clearMultimodalStateForThread('t-1')
    runInThread({ threadId: 't-1', turnGeneration: 2 }, () => {
      expect(shouldAttemptDirectBaseModel('model-a')).toBe(true)
    })
  })

  test('模型别名与归一化模型名命中同一路由键，且子代理只读检查不覆盖主线程记忆模型', () => {
    __setMultimodalSupportForTest('unsupported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const prevOverride = getMainLoopModelOverride()
    try {
      setMainLoopModelOverride('opus')
      const resolvedOpus = parseUserSpecifiedModel('opus')
      markBaseModelImageUnsupported(resolvedOpus)

      // 无论传别名、传展开名还是无参调用，均命中已回退路由
      expect(shouldAttemptDirectBaseModel('opus')).toBe(false)
      expect(shouldAttemptDirectBaseModel(resolvedOpus)).toBe(false)
      expect(shouldAttemptDirectBaseModel()).toBe(false)

      // 切到 sonnet 再切回 opus 后，opus 的回退记录依然生效
      setMainLoopModelOverride('sonnet')
      expect(shouldAttemptDirectBaseModel()).toBe(true)
      setMainLoopModelOverride('opus')
      expect(shouldAttemptDirectBaseModel()).toBe(false)
      expect(effectiveMultimodalSupport()).toBe('unsupported')

      // 子代理只读查询 haiku 不污染主会话无参有效读数
      expect(shouldAttemptDirectBaseModel('haiku')).toBe(true)
      expect(effectiveMultimodalSupport()).toBe('unsupported')
    } finally {
      setMainLoopModelOverride(prevOverride)
    }
  })
})
