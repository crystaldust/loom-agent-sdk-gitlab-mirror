import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../../../bootstrap/state.js'
import { createUserMessage } from '../../../utils/messages.js'
import { drainSdkEvents } from '../../../utils/sdkEventQueue.js'
import { multimodalNotConfiguredNotice } from '../../api/errorNotice.js'
import {
  __setMultimodalProbeForTest,
  __setMultimodalSupportForTest,
  auxiliaryMultimodalSupport,
  effectiveMultimodalSupport,
  ensureMultimodalCapabilityProbed,
  handleMultimodalNotConfigured,
  prewarmMultimodalCapability,
  resetMultimodalCapabilityForTest,
} from '../capability.js'
import {
  isMultimodalApiError,
  isMultimodalBaseModelUnsupportedApiError,
  isMultimodalNotConfiguredApiError,
} from '../errorContract.js'
import { STRIP_PLACEHOLDER_TEXT, UNORCHESTRATED_PLACEHOLDER_TEXT } from '../imageOps.js'
import { resetMultimodalNoticesForTest } from '../notices.js'
import { applyMultimodalImagePolicy, applyMultimodalImagePolicyToParams } from '../outboundGuard.js'
import {
  createBaseModelFirstContext,
  runInBaseModelFirstRequest,
  runInParseRequest,
} from '../parseRequestContext.js'

let prevInteractive = getIsInteractive()
beforeAll(() => {
  prevInteractive = getIsInteractive()
  setIsInteractive(false) // enqueueSdkEvent 只在非交互下入队
})
afterAll(() => {
  setIsInteractive(prevInteractive)
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  drainSdkEvents()
})
beforeEach(() => {
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  drainSdkEvents()
})

const imgBlock = (data = 'AAAA') => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
const toolResultWith = (...blocks: unknown[]) => ({ type: 'tool_result', tool_use_id: 't1', content: blocks })
const contentOf = (m: unknown) => (m as any).message.content as any[]
const hasImage = (m: unknown) => JSON.stringify(contentOf(m)).includes('"image"')
const notices = () => drainSdkEvents().filter((e: any) => e.subtype === 'error_notice') as any[]

describe('applyMultimodalImagePolicy 纯函数语义', () => {
  test('unsupported：返回新数组，**入参消息对象不被改写**（原图不丢）', () => {
    __setMultimodalSupportForTest('unsupported')
    const m = createUserMessage({ content: [{ type: 'text', text: 'q' }, imgBlock()] as any })
    const before = JSON.stringify(contentOf(m))
    const out = applyMultimodalImagePolicy([m])

    expect(out[0]).not.toBe(m) // 新对象
    expect(JSON.stringify(contentOf(m))).toBe(before) // 原消息一字未动，原图还在
    expect(contentOf(out[0])).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: STRIP_PLACEHOLDER_TEXT },
    ])
  })

  // 「会话恢复带进来的历史图」也走这条路，没有任何特例（codex R1 P1）：早期两阶段方案给 seed
  // 消息打 WeakSet 标记、出站换"历史会话图片"占位，理由是省服务端每轮重复 describe 的成本。
  // 单阶段透传下那条成本不存在（服务端只把整个请求路由给多模态模型，不再逐图 describe），
  // 而占位的代价是功能回归：恢复带截图的会话再追问，模型收不到像素，比 legacy 还差。
  test('unknown：原样返回同一数组引用（零分配）—— 这是 LOOM_MULTIMODAL_GATE=0 的退路，别收紧', () => {
    __setMultimodalSupportForTest('unknown')
    const msgs = [createUserMessage({ content: [imgBlock()] as any })]
    expect(applyMultimodalImagePolicy(msgs)).toBe(msgs)
  })

  // spec §4.6 fail-closed：走到这里说明编排器漏了这条出站路径。放行的代价不是「模型多看一张
  // 图」，而是服务端 has_image 命中、整个请求被静默换成多模态模型（长上下文推理 + 工具调用
  // 全由它承担），且没有任何用户可见信号。
  test('supported 且仍带 raw 图：剥成"未经两阶段"占位，且**不**打扰用户', () => {
    __setMultimodalSupportForTest('supported')
    const m = createUserMessage({ content: [{ type: 'text', text: 'q' }, imgBlock()] as any })
    const out = applyMultimodalImagePolicy([m])

    expect(out[0]).not.toBe(m)
    expect(hasImage(m)).toBe(true) // 纯函数语义不变：原消息一字未动
    expect(contentOf(out[0])).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: UNORCHESTRATED_PLACEHOLDER_TEXT },
    ])
    // 这是实现缺陷不是用户能处置的事，只落日志、不发 error_notice
    expect(notices().length).toBe(0)
  })

  test('supported 且已被编排器换成文本（常态）：同一引用返回，零分配', () => {
    __setMultimodalSupportForTest('supported')
    const msgs = [createUserMessage({ content: [{ type: 'text', text: '[图片解析结果|共 1 张]…' }] as any })]
    expect(applyMultimodalImagePolicy(msgs)).toBe(msgs)
  })

  test('无图消息：即便 unsupported 也返回同一引用，且不发通知', () => {
    __setMultimodalSupportForTest('unsupported')
    const msgs = [createUserMessage({ content: 'hi' })]
    expect(applyMultimodalImagePolicy(msgs)).toBe(msgs)
    expect(notices().length).toBe(0) // 没剥图就不该提示
  })

  test('unsupported：只有真剥了图才发通知，且每 thread 一次', () => {
    __setMultimodalSupportForTest('unsupported')
    const mk = () => createUserMessage({ content: [imgBlock()] as any })
    applyMultimodalImagePolicy([mk(), mk()])
    applyMultimodalImagePolicy([mk()])
    expect(notices().map((e) => e.error_code)).toEqual(['multimodal_not_configured'])
  })

  test('tool_result 嵌套图：剥进 tool_result 内部，保 tool_use/result 配对', () => {
    __setMultimodalSupportForTest('unsupported')
    const m = createUserMessage({ content: [toolResultWith({ type: 'text', text: 'out' }, imgBlock())] as any })
    const out = applyMultimodalImagePolicy([m])
    expect(contentOf(out[0])[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 't1',
      content: [
        { type: 'text', text: 'out' },
        { type: 'text', text: STRIP_PLACEHOLDER_TEXT },
      ],
    })
    expect(hasImage(m)).toBe(true) // 原消息未动
  })

  test('混合数组：只替换命中的那条，其余保持同一引用', () => {
    __setMultimodalSupportForTest('unsupported')
    const plain = createUserMessage({ content: 'no image' })
    const withImg = createUserMessage({ content: [imgBlock()] as any })
    const out = applyMultimodalImagePolicy([plain, withImg])
    expect(out[0]).toBe(plain)
    expect(out[1]).not.toBe(withImg)
  })

  test('env 退路 LOOM_MULTIMODAL_GATE=0：恒 unknown，不剥不提示', () => {
    const prev = process.env.LOOM_MULTIMODAL_GATE
    process.env.LOOM_MULTIMODAL_GATE = '0'
    try {
      __setMultimodalSupportForTest('unsupported')
      expect(effectiveMultimodalSupport()).toBe('unknown')
      const msgs = [createUserMessage({ content: [imgBlock()] as any })]
      expect(applyMultimodalImagePolicy(msgs)).toBe(msgs)
    } finally {
      if (prev === undefined) delete process.env.LOOM_MULTIMODAL_GATE
      else process.env.LOOM_MULTIMODAL_GATE = prev
    }
  })
})

describe('applyMultimodalImagePolicyToParams（sideQuery 的 MessageParam 形状）', () => {
  const param = (content: unknown) => ({ role: 'user', content })

  test('unsupported：剥图并返回新对象，入参不被改写', () => {
    __setMultimodalSupportForTest('unsupported')
    const p = param([{ type: 'text', text: 'q' }, imgBlock()])
    const before = JSON.stringify(p)
    const out = applyMultimodalImagePolicyToParams([p])
    expect(out[0]).not.toBe(p)
    expect(JSON.stringify(p)).toBe(before)
    expect((out[0] as any).content).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: STRIP_PLACEHOLDER_TEXT },
    ])
  })

  test('unsupported + tool_result 嵌套图：同样剥净', () => {
    __setMultimodalSupportForTest('unsupported')
    const out = applyMultimodalImagePolicyToParams([param([toolResultWith(imgBlock())])])
    expect((out[0] as any).content[0].content).toEqual([{ type: 'text', text: STRIP_PLACEHOLDER_TEXT }])
  })

  test('unknown / 无图：同一引用返回', () => {
    __setMultimodalSupportForTest('unknown')
    const ps = [param([imgBlock()])]
    expect(applyMultimodalImagePolicyToParams(ps)).toBe(ps)

    __setMultimodalSupportForTest('unsupported')
    const textOnly = [param('hi')]
    expect(applyMultimodalImagePolicyToParams(textOnly)).toBe(textOnly)
  })

  // 与 queryModel 版同款 fail-closed。这条覆盖的现实路径是 countTokensViaHaikuFallback
  // （/context 必经）：它直调 SDK、不经 queryLoop，恢复一个多图老会话后立刻按 /context 就命中。
  test('supported 且仍带 raw 图：剥成"未经两阶段"占位，不发通知', () => {
    __setMultimodalSupportForTest('supported')
    const out = applyMultimodalImagePolicyToParams([param([imgBlock()])])
    expect((out[0] as any).content).toEqual([{ type: 'text', text: UNORCHESTRATED_PLACEHOLDER_TEXT }])
    expect(notices().length).toBe(0)
  })
})

describe('handleMultimodalNotConfigured（服务端 -32052 事中兜底）', () => {
  test('降级本会话 + 提示；后续出站开始剥图', () => {
    __setMultimodalSupportForTest('supported')
    handleMultimodalNotConfigured()
    expect(notices().map((e) => e.error_code)).toEqual(['multimodal_not_configured'])
    expect(effectiveMultimodalSupport()).toBe('unsupported')

    const m = createUserMessage({ content: [imgBlock()] as any })
    expect(hasImage(applyMultimodalImagePolicy([m])[0])).toBe(false)
  })

  test('服务端 detail 优先用作提示文案（比本地文案更具体）', () => {
    const detail = 'ADE未配置多模态模型，请在个人设置中修改ADE配置或联系管理员配置多模态模型'
    handleMultimodalNotConfigured(detail)
    expect(notices()[0]!.message).toBe(detail)
  })

  test('无 detail 回落本地文案；重复触发只提示一次', () => {
    handleMultimodalNotConfigured()
    handleMultimodalNotConfigured()
    const n = notices()
    expect(n.length).toBe(1)
    expect(n[0]!.message).toBe(multimodalNotConfiguredNotice().message)
  })

  /**
   * sticky 必须真的 sticky（codex R1 P2）。
   *
   * prewarm 曾在 `available()` 之后读 `multimodalSupported() === 'supported'` 就清降级，
   * 但 `available()` 在已连上的 socket 上直接返回、不重新 initialize —— 读回的是握手那一刻
   * 冻结的、刚被服务端用 -32052 否掉的那个 supported。于是每个 turn 起点都会：清降级 →
   * 放行图 → 再收 -32052 → 再降级，sticky 名存实亡。
   */
  test('降级后 prewarm 不因陈旧的 supported 读数解除降级', async () => {
    // 探针替身必须注入：不注入的话 prewarm 走 `provider == null` 早退，这条用例是假绿
    // （实测把已修的 bug 加回去，用例照样通过）。available() 成功 = 复用已连上的 socket，
    // multimodalSupported() 仍返回握手那刻冻结的 supported —— 正是漂移现场。
    __setMultimodalProbeForTest({
      available: async () => true,
      multimodalSupported: () => 'supported',
    })
    handleMultimodalNotConfigured()
    expect(effectiveMultimodalSupport()).toBe('unsupported')

    prewarmMultimodalCapability()
    await new Promise((r) => setTimeout(r, 0)) // 放过 available().then 那一拍
    expect(effectiveMultimodalSupport()).toBe('unsupported')
  })
})

describe('ensureMultimodalCapabilityProbed（含图 turn 起点等握手）', () => {
  test('辅助能力未知时等待握手，辅助未配置仍允许主模型图片首试', async () => {
    let advertised: 'supported' | 'unsupported' | 'unknown' = 'unknown'
    __setMultimodalProbeForTest({
      available: async () => {
        // 必须**跨一次异步往返**再落广告值：真实握手是网络 I/O，同步赋值会让
        // "不 await"（旧的 fire-and-forget 行为）也照样读到新值 = 假绿（实测踩过）。
        await Bun.sleep(0)
        advertised = 'unsupported' // 握手落地才知道这个 ADE 没配多模态
        return true
      },
      multimodalSupported: () => advertised,
    })
    // 辅助能力必须等到握手后再读取，不能将主模型首试的 supported 当成辅助模型已配置。
    await ensureMultimodalCapabilityProbed()
    expect(auxiliaryMultimodalSupport()).toBe('unsupported')
    expect(effectiveMultimodalSupport()).toBe('supported')

    const msgs = [createUserMessage({ content: [imgBlock()] as any })]
    expect(hasImage(applyMultimodalImagePolicy(msgs)[0])).toBe(false) // 干净剥图，而非发出去等 -32052
  })

  test('已知能力时不再拨号（零额外延迟）', async () => {
    let dialed = 0
    let advertised: 'supported' | 'unknown' = 'unknown' // 握手前恒 unknown，与真实 client 一致
    __setMultimodalProbeForTest({
      available: async () => {
        dialed++
        advertised = 'supported'
        return true
      },
      multimodalSupported: () => advertised,
    })
    await ensureMultimodalCapabilityProbed() // 首次：unknown → 拨号
    await ensureMultimodalCapabilityProbed() // 再来：已 supported → 不拨
    expect(dialed).toBe(1)
  })

  test('握手失败保留辅助能力 unknown，仍允许主模型图片首试', async () => {
    __setMultimodalProbeForTest({
      available: async () => {
        throw new Error('dial failed')
      },
      multimodalSupported: () => 'unknown',
    })
    await ensureMultimodalCapabilityProbed()
    expect(auxiliaryMultimodalSupport()).toBe('unknown')
    expect(effectiveMultimodalSupport()).toBe('supported')
  })
})

describe('多模态 422 的 SDK 侧回读（决定聊天正文是可读文案还是裸 JSON）', () => {
  const bodyOf = (reason: string) =>
    `422 ${JSON.stringify({ error: { type: 'multimodal_error', reason, message: 'multimodal model not configured' } })}`

  test('not_configured 认得出', () => {
    expect(isMultimodalNotConfiguredApiError(new Error(bodyOf('not_configured')))).toBe(true)
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(bodyOf('not_configured')))).toBe(false)
    expect(isMultimodalApiError(new Error(bodyOf('not_configured')))).toBe(true)
  })

  test('base_model_unsupported 独立识别且不与 not_configured 混淆', () => {
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(bodyOf('base_model_unsupported')))).toBe(true)
    expect(isMultimodalNotConfiguredApiError(new Error(bodyOf('base_model_unsupported')))).toBe(false)
    expect(isMultimodalApiError(new Error(bodyOf('base_model_unsupported')))).toBe(true)
  })

  test('其它 reason 不认（不该套用"去掉图片重发"的引导）', () => {
    expect(isMultimodalNotConfiguredApiError(new Error(bodyOf('unknown')))).toBe(false)
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(bodyOf('unknown')))).toBe(false)
  })

  test('无关错误不误判', () => {
    expect(isMultimodalNotConfiguredApiError(new Error('422 something else'))).toBe(false)
    expect(isMultimodalNotConfiguredApiError(undefined)).toBe(false)
    expect(isMultimodalApiError(new Error('422 something else'))).toBe(false)
  })
})

describe('阶段一解析请求豁免出站门控（spec 2026-08-05 §4.6）', () => {
  test('supported 下解析请求的图必须原样放行 —— 收紧后这条豁免是必需项', async () => {
    // 阶段一走的正是 supported 分支。收紧后没有这条豁免，每一次解析请求都会被自己的门控剥空，
    // 两阶段整体失效（且不会有任何测试以外的信号）。
    __setMultimodalSupportForTest('supported')
    const parseMsg = createUserMessage({ content: [imgBlock()] as any })
    expect(hasImage(applyMultimodalImagePolicy([parseMsg])[0])).toBe(false) // 门控外：剥
    await runInParseRequest(async () => {
      expect(applyMultimodalImagePolicy([parseMsg])[0]).toBe(parseMsg) // 作用域内：原样
    })
  })

  test('unsupported 下解析请求的图仍原样放行（两条 API 都是）', async () => {
    __setMultimodalSupportForTest('unsupported')
    const m = createUserMessage({ content: [imgBlock()] as any })
    const param = { role: 'user', content: [imgBlock()] }

    // 门控外：照常剥
    expect(hasImage(applyMultimodalImagePolicy([m])[0])).toBe(false)
    expect(JSON.stringify(applyMultimodalImagePolicyToParams([param]))).not.toContain('"image"')

    // 解析请求作用域内：原样返回（连引用都不换）
    await runInParseRequest(async () => {
      const m2 = createUserMessage({ content: [imgBlock()] as any })
      expect(applyMultimodalImagePolicy([m2])[0]).toBe(m2)
      const p2 = { role: 'user', content: [imgBlock()] }
      expect(applyMultimodalImagePolicyToParams([p2])[0]).toBe(p2)
    })
  })

  test('豁免判据用 ALS 而非参数：tunnelFetch 总闸手里只有 HTTP body，拿不到 querySource', async () => {
    __setMultimodalSupportForTest('unsupported')
    // 模拟总闸调用形状（已 JSON.parse 出来的 body.messages，无任何 query 层参数）
    const body = { messages: [{ role: 'user', content: [imgBlock()] }] }
    await runInParseRequest(async () => {
      expect(applyMultimodalImagePolicyToParams(body.messages)[0]).toBe(body.messages[0])
    })
  })
})

describe('基座模型直发作用域出站门控（spec 2026-11-09 §4.2）', () => {
  const docBlock = () => ({
    type: 'document',
    source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' },
  })

  test('runInBaseModelFirstRequest 放行顶层与 tool_result 内的 image 块，但照常剥离 document（PDF）块', async () => {
    __setMultimodalSupportForTest('supported')
    const pureImgMsg = createUserMessage({
      content: [imgBlock(), toolResultWith(imgBlock())] as any,
    })
    const mixedMsg = createUserMessage({
      content: [imgBlock(), docBlock(), toolResultWith(imgBlock(), docBlock())] as any,
    })

    await runInBaseModelFirstRequest(async () => {
      // 仅含 image 块时原样返回同一引用
      expect(applyMultimodalImagePolicy([pureImgMsg])[0]).toBe(pureImgMsg)

      // 混合 image + document 时保留 image，仅把 document 替换为占位文本
      const out = applyMultimodalImagePolicy([mixedMsg])[0]
      expect(out).not.toBe(mixedMsg)
      expect(contentOf(out)).toEqual([
        imgBlock(),
        { type: 'text', text: UNORCHESTRATED_PLACEHOLDER_TEXT },
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            imgBlock(),
            { type: 'text', text: UNORCHESTRATED_PLACEHOLDER_TEXT },
          ],
        },
      ])

      // MessageParam 形状（tunnelFetch 总闸）一致放行 image、剥离 document
      const paramsOut = applyMultimodalImagePolicyToParams([
        { role: 'user', content: [imgBlock(), docBlock()] },
      ])
      expect((paramsOut[0] as any).content).toEqual([
        imgBlock(),
        { type: 'text', text: UNORCHESTRATED_PLACEHOLDER_TEXT },
      ])
    })
  })

  test('辅助模型未配置但默认主模型首试时：runInBaseModelFirstRequest 内放行 image，但将 document 替换为 STRIP_PLACEHOLDER_TEXT 并告警', async () => {
    __setMultimodalSupportForTest('unsupported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const mixedMsg = createUserMessage({
      content: [imgBlock(), docBlock()] as any,
    })

    await runInBaseModelFirstRequest(async () => {
      const out = applyMultimodalImagePolicy([mixedMsg])[0]
      expect(contentOf(out)).toEqual([
        imgBlock(),
        { type: 'text', text: STRIP_PLACEHOLDER_TEXT },
      ])
    })
  })
})
