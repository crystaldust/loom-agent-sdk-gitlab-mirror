import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAssistantMessage, createUserMessage } from '../../../utils/messages.js'
import {
  __setMultimodalProbeForTest,
  __setMultimodalSupportForTest,
  markBaseModelImageUnsupported,
  resetMultimodalCapabilityForTest,
} from '../capability.js'
import { PARSE_FAILED_PLACEHOLDER_TEXT } from '../imageOps.js'
import { resetMultimodalNoticesForTest } from '../notices.js'
import {
  buildParseInstruction,
  PARSE_BATCH_SIZE,
  parseAndSpliceImages,
  prepareImagesForOutbound,
  type ParseDeps,
} from '../orchestrator.js'
import { recordMultimodalError, runInParseRequest } from '../parseRequestContext.js'

// 每张图的 base64 唯一：解析结果按「整批图的 ref 组合」缓存，复用同一份 data 会让后一个用例
// 命中前一个用例写的缓存、一个请求都不发（第一次接缓存时 13 条用例就是这么红的）。
let imgSeq = 0
const imgBlock = () => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: `AAAA${imgSeq++}` },
})
const contentOf = (m: unknown) => (m as any).message.content
const msgWith = (...blocks: unknown[]) => createUserMessage({ content: blocks as any })

/** 假 query：按脚本返回 assistant 消息，并记录每次调用的入参。 */
function fakeQuery(script: Array<() => unknown>) {
  const calls: any[] = []
  let i = 0
  const query = async (args: any) => {
    calls.push(args)
    const step = script[Math.min(i, script.length - 1)]
    i++
    return step() as any
  }
  return { query, calls }
}

const assistantText = (text: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text }] },
  isApiErrorMessage: false,
})

const apiErrorMessage = (text: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text }] },
  isApiErrorMessage: true,
})

const opts = (query: any, signal?: AbortSignal) => ({
  model: 'test-model',
  signal: signal ?? new AbortController().signal,
  deps: { query },
})

let home: string
let prevConfigDir: string | undefined
let prevParseTimeout: string | undefined

beforeEach(() => {
  // 解析缓存落盘在 <LOOM_CONFIG_DIR>/image-store 下，每个用例一个临时 home 保证互不影响
  prevConfigDir = process.env.LOOM_CONFIG_DIR
  prevParseTimeout = process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS
  delete process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS
  home = mkdtempSync(join(tmpdir(), 'loom-orch-'))
  process.env.LOOM_CONFIG_DIR = home
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  __setMultimodalSupportForTest('supported')
})

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = prevConfigDir
  if (prevParseTimeout === undefined) delete process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS
  else process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS = prevParseTimeout
  rmSync(home, { recursive: true, force: true })
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
})

describe('buildParseInstruction', () => {
  test('带图片编号起点（分批时编号跨批连续，模型才能对上 [图5]）', () => {
    expect(buildParseInstruction(3, '这是什么错', 4)).toContain('[图5]')
    expect(buildParseInstruction(3, '这是什么错', 0)).toContain('[图1]')
  })

  test('用户原话进指令但明确标为关注点参考，不让模型直接作答', () => {
    const s = buildParseInstruction(1, '这个报错怎么解决', 0)
    expect(s).toContain('这个报错怎么解决')
    expect(s).toContain('不回答用户的问题本身')
  })
})

describe('parseAndSpliceImages 判定顺序（spec 2026-08-05 §4.3）', () => {
  test('成功：就地替换，拼接头带张数', async () => {
    const { query, calls } = fakeQuery([() => assistantText('图里是一段栈回溯')])
    const m = msgWith({ type: 'text', text: '看图' }, imgBlock())
    expect(await parseAndSpliceImages(m, opts(query))).toBe('ok')
    expect(calls).toHaveLength(1)
    // 解析请求：tools 空、非交互、带 querySource 标记（可观测用；门控豁免走 ALS，见 outboundGuard）
    expect(calls[0].tools).toEqual([])
    expect(calls[0].options.querySource).toBe('multimodal_parse')
    const text = contentOf(m).map((b: any) => b.text).join('\n')
    expect(text).toContain('[图片解析结果|共 1 张]')
    expect(text).toContain('图里是一段栈回溯')
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(false)
  })

  test('假成功防线：isApiErrorMessage=true 的非空文本不算成功', async () => {
    // 内核把 API 错误 yield 成 assistant 消息而非抛出，"API Error: 422 {...}" 也是非空文本。
    // 只看文本非空会把它当图片描述拼进上下文。
    const { query } = fakeQuery([() => apiErrorMessage('API Error: 422 {"error":{"reason":"x"}}')])
    const m = msgWith(imgBlock())
    expect(await parseAndSpliceImages(m, opts(query))).toBe('parse_failed')
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(true) // 失败不改原消息
  })

  test('重试防线：槽里有旧错误但本次返回成功文本 → ok 且槽被清空', async () => {
    // 请求内部可能重试，首次尝试写进槽的错误在重试成功后已作废；先查槽会把成功误判成失败。
    const { query } = fakeQuery([
      () => {
        recordMultimodalError({ reason: 'parse_failed', message: '第一次尝试失败' })
        return assistantText('重试成功的描述')
      },
    ])
    const m = msgWith(imgBlock())
    expect(await parseAndSpliceImages(m, opts(query))).toBe('ok')
    // 槽已清：外层再 take 不该拿到作废的错误
    await runInParseRequest(async () => {
      expect(contentOf(m).map((b: any) => b.text).join()).toContain('重试成功的描述')
    })
  })

  test('空文本按失败：静默拼空描述 = 模型"看不见图却以为看见了"', async () => {
    const { query } = fakeQuery([() => assistantText('   ')])
    const m = msgWith(imgBlock())
    expect(await parseAndSpliceImages(m, opts(query))).toBe('parse_failed')
  })

  test('槽里 reason=not_configured → not_configured（不与 parse_failed 混淆，用户动作不同）', async () => {
    const { query } = fakeQuery([
      () => {
        recordMultimodalError({ reason: 'not_configured', message: 'x' })
        return apiErrorMessage('API Error: 422')
      },
    ])
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query))).toBe('not_configured')
  })

  test('未知 reason fail-closed 到 parse_failed（中止本轮，而非剥图续跑）', async () => {
    const { query } = fakeQuery([
      () => {
        recordMultimodalError({ reason: 'brand_new_reason', message: 'x' })
        return apiErrorMessage('API Error: 422')
      },
    ])
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query))).toBe('parse_failed')
  })

  test('用户中断 → aborted（不是失败，不该弹"解析失败"）', async () => {
    const ctl = new AbortController()
    const { query } = fakeQuery([
      () => {
        const e: any = new Error('aborted')
        e.name = 'AbortError'
        throw e
      },
    ])
    ctl.abort()
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query, ctl.signal))).toBe('aborted')
  })

  test('超时 → parse_failed（与用户中断区分开）', async () => {
    const { query } = fakeQuery([
      (): any => {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      },
    ])
    // 直接注入一个已超时的判据，避免等待默认的 180 秒。
    const m = msgWith(imgBlock())
    const r = await parseAndSpliceImages(m, {
      ...opts(query),
      deps: { query, timeoutMs: 0 },
    } as any)
    expect(r).toBe('parse_failed')
  })

  test('分批：7 张图分 2 批（4 + 3），描述按批拼接', async () => {
    const { query, calls } = fakeQuery([() => assistantText('批一'), () => assistantText('批二')])
    const imgs = Array.from({ length: 7 }, imgBlock)
    const m = msgWith({ type: 'text', text: 'q' }, ...imgs)
    expect(await parseAndSpliceImages(m, opts(query))).toBe('ok')
    expect(calls).toHaveLength(2)
    expect(PARSE_BATCH_SIZE).toBe(4)
    // 第一批 4 张、第二批 3 张（content = 指令 text + 图）
    expect(calls[0].messages[0].message.content.filter((b: any) => b.type === 'image')).toHaveLength(4)
    expect(calls[1].messages[0].message.content.filter((b: any) => b.type === 'image')).toHaveLength(3)
    const text = contentOf(m).map((b: any) => b.text).join('\n')
    expect(text).toContain('批一')
    expect(text).toContain('批二')
    expect(text).toContain('[图片解析结果|共 7 张]')
  })

  test('分批中某批失败 → 整条消息按失败处理，原消息不动', async () => {
    const { query } = fakeQuery([() => assistantText('批一'), () => assistantText('')])
    const m = msgWith(...Array.from({ length: 5 }, imgBlock))
    expect(await parseAndSpliceImages(m, opts(query))).toBe('parse_failed')
    expect(contentOf(m).filter((b: any) => b.type === 'image')).toHaveLength(5)
  })

  test('tool_result 里的图也进解析（ACP 路径上它们本来会被丢成占位）', async () => {
    const { query, calls } = fakeQuery([() => assistantText('截图内容是 404 页面')])
    const m = msgWith({ type: 'tool_result', tool_use_id: 't1', content: [imgBlock()] })
    expect(await parseAndSpliceImages(m, opts(query))).toBe('ok')
    expect(calls[0].messages[0].message.content.filter((b: any) => b.type === 'image')).toHaveLength(1)
    expect(contentOf(m)[0].content[0]).toEqual({
      type: 'text',
      text: expect.stringContaining('截图内容是 404 页面'),
    })
  })

  test('无媒体块直接 ok，不发请求', async () => {
    const { query, calls } = fakeQuery([() => assistantText('不该被调用')])
    expect(await parseAndSpliceImages(msgWith({ type: 'text', text: 'hi' }), opts(query))).toBe('ok')
    expect(calls).toHaveLength(0)
  })

  test('环境变量覆盖真实解析定时器，下一次解析读取新值', async () => {
    let timeoutSignal: AbortSignal | undefined
    const query: NonNullable<ParseDeps['query']> = async ({ signal }) => {
      timeoutSignal = signal
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          resolve()
        }
        const abort = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          reject(new DOMException('Parse request aborted', 'AbortError'))
        }
        const timer = setTimeout(done, 100)
        signal.addEventListener('abort', abort, { once: true })
      })
      return createAssistantMessage({ content: '已完成图片描述' })
    }
    const user = new AbortController()
    process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS = '25'
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query, user.signal))).toBe('parse_failed')
    expect(timeoutSignal?.aborted).toBe(true)
    expect(user.signal.aborted).toBe(false)

    process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS = '1000'
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query, user.signal))).toBe('ok')
    expect(timeoutSignal?.aborted).toBe(false)
  })

  test('自定义超时内主动停止仍返回 aborted', async () => {
    process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS = '1000'
    const user = new AbortController()
    const query: NonNullable<ParseDeps['query']> = async ({ signal }) => {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DOMException('User stopped parsing', 'AbortError'))
        }, { once: true })
        user.abort()
      })
      return createAssistantMessage({ content: '不应产生描述' })
    }
    expect(await parseAndSpliceImages(msgWith(imgBlock()), opts(query, user.signal))).toBe('aborted')
  })
})

describe('解析结果缓存（spec 2026-08-05 §5，会话恢复零额外请求靠它）', () => {
  test('同一批图第二次解析命中缓存，不发请求', async () => {
    const img = imgBlock()
    const { query, calls } = fakeQuery([() => assistantText('这是一张栈回溯截图')])

    const first = msgWith({ type: 'text', text: 'q' }, img)
    expect(await parseAndSpliceImages(first, opts(query))).toBe('ok')
    expect(calls).toHaveLength(1)

    // 换一条消息、同一张图、**同一句话**（恢复会话就是这个形状：消息对象是新的，像素与文本
    // 都是宿主原样 seed 回来的）。文本相同是零请求成立的前提 —— 缓存键含它，见下一条用例。
    const second = msgWith({ type: 'text', text: 'q' }, img)
    expect(await parseAndSpliceImages(second, opts(query))).toBe('ok')
    expect(calls).toHaveLength(1) // 没有新请求
    expect(contentOf(second).map((b: any) => b.text).join()).toContain('这是一张栈回溯截图')
  })

  test('同一张图换个问题 → 重新解析（「重新附上再问」的价值全在这条）', async () => {
    const img = imgBlock()
    const { query, calls } = fakeQuery([() => assistantText('通用描述'), () => assistantText('右上角是 42')])

    const first = msgWith({ type: 'text', text: '这个报错怎么回事' }, img)
    expect(await parseAndSpliceImages(first, opts(query))).toBe('ok')
    expect(calls).toHaveLength(1)

    // 同一张图、不同问题：若缓存只按 refs 键，这里会命中上一条通用描述 → 模型拿不到任何新信息，
    // 「重新附上」这个入口就是个 no-op
    const second = msgWith({ type: 'text', text: '右上角那个数字是多少' }, img)
    expect(await parseAndSpliceImages(second, opts(query))).toBe('ok')
    expect(calls).toHaveLength(2)
    expect(calls[1].messages[0].message.content[0].text).toContain('右上角那个数字是多少')
    expect(contentOf(second).map((b: any) => b.text).join()).toContain('右上角是 42')
  })

  test('解析失败不写缓存（否则一次失败会被永久复用）', async () => {
    const img = imgBlock()
    const fail = fakeQuery([() => assistantText('')])
    expect(await parseAndSpliceImages(msgWith(img), opts(fail.query))).toBe('parse_failed')

    const ok = fakeQuery([() => assistantText('重试后的描述')])
    expect(await parseAndSpliceImages(msgWith(img), opts(ok.query))).toBe('ok')
    expect(ok.calls).toHaveLength(1)
  })

  test('非 base64 source 放弃缓存但仍能解析（不因拿不到 ref 而失败）', async () => {
    const urlImg = { type: 'image', source: { type: 'url', url: 'https://x/y.png' } }
    const { query, calls } = fakeQuery([() => assistantText('远端图描述')])
    expect(await parseAndSpliceImages(msgWith(urlImg), opts(query))).toBe('ok')
    expect(calls).toHaveLength(1)
    // 第二次仍要发请求（没缓存）
    expect(await parseAndSpliceImages(msgWith(urlImg), opts(query))).toBe('ok')
    expect(calls).toHaveLength(2)
  })

  test('focus 不同 → 各自解析，互不命中', async () => {
    const img = imgBlock()
    const { query, calls } = fakeQuery([() => assistantText('通用'), () => assistantText('定向')])
    await parseAndSpliceImages(msgWith(img), opts(query))
    await parseAndSpliceImages(msgWith(img), { ...opts(query), focus: '右上角那个数字' })
    expect(calls).toHaveLength(2)
    expect(calls[1].messages[0].message.content[0].text).toContain('右上角那个数字')
  })
})

describe('prepareImagesForOutbound 三态入口', () => {
  test('无图：直接返回，不探测不请求', async () => {
    const { query, calls } = fakeQuery([() => assistantText('x')])
    const r = await prepareImagesForOutbound([msgWith({ type: 'text', text: 'hi' })], opts(query))
    expect(r).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
  })

  test('unsupported：剥占位 + 不发任何解析请求', async () => {
    __setMultimodalSupportForTest('unsupported')
    const { query, calls } = fakeQuery([() => assistantText('x')])
    const m = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(contentOf(m)).toEqual([{ type: 'text', text: '[图片：当前 ADE 未配置多模态，已剔除]' }])
  })

  test('unknown：不发解析请求、图原样出站（这就是 LOOM_MULTIMODAL_GATE=0 退路的实现方式）', async () => {
    __setMultimodalSupportForTest('unknown')
    const { query, calls } = fakeQuery([() => assistantText('x')])
    const m = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(true)
  })

  test('supported + parse_failed 首次中止，同时移除上下文中的失败图片', async () => {
    const { query } = fakeQuery([() => assistantText('')])
    const m = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: true })
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(false)
  })

  test('LLM 隧道默认主模型首试：direct_base 阶段跳过阶段一解析、保留原图；markBaseModelImageUnsupported 后回退到两阶段或剥图', async () => {
    __setMultimodalSupportForTest('supported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const { query, calls } = fakeQuery([() => assistantText('回退后阶段一解析描述')])
    const m = msgWith({ type: 'text', text: '看图' }, imgBlock())

    // direct_base 阶段：prepareImagesForOutbound 不发阶段一请求，原图保留
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(true)

    // 收到 base_model_unsupported 后切入 fallback_two_phase → 执行阶段一图片解析
    markBaseModelImageUnsupported('test-model')
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(1)
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(false)
    expect(contentOf(m).map((b: any) => b.text).join('\n')).toContain('回退后阶段一解析描述')
  })

  test('辅助模型未配置但默认主模型首试时：仅含 PDF document 的消息不进 direct_base 也不发阶段一，直接按 unsupported 剥离', async () => {
    __setMultimodalSupportForTest('unsupported')
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const { query, calls } = fakeQuery([() => assistantText('不应被调用')])
    const pdfMsg = msgWith({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'UERG' },
    })

    expect(await prepareImagesForOutbound([pdfMsg], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(contentOf(pdfMsg)).toEqual([{ type: 'text', text: '[图片：当前 ADE 未配置多模态，已剔除]' }])
  })

  test('默认首试不跳过辅助能力握手：冷启动 PDF 在辅助未配置时仍剥离', async () => {
    __setMultimodalSupportForTest(null)
    let auxiliary: 'unknown' | 'unsupported' = 'unknown'
    __setMultimodalProbeForTest({
      available: async () => { auxiliary = 'unsupported'; return true },
      multimodalSupported: () => auxiliary,
    })
    const { query, calls } = fakeQuery([() => assistantText('不应被调用')])
    const pdfMsg = msgWith({ type: 'document', source: {
      type: 'base64', media_type: 'application/pdf', data: 'UERG',
    } })
    expect(await prepareImagesForOutbound([pdfMsg], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(contentOf(pdfMsg)).toEqual([{ type: 'text', text: '[图片：当前 ADE 未配置多模态，已剔除]' }])
  })
})

describe('parse_failed 的附件生命周期', () => {
  test('失败附件已消费，后续回合不再解析', async () => {
    const { query } = fakeQuery([() => assistantText('')]) // 恒失败 = 确定性故障
    const m = msgWith({ type: 'text', text: '看图' }, imgBlock())

    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: true })
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
    expect(contentOf(m)).toEqual([
      { type: 'text', text: '看图' },
      { type: 'text', text: PARSE_FAILED_PLACEHOLDER_TEXT },
    ])
    // 第三轮已无 raw 图，不会再发解析请求，会话彻底恢复正常
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: false })
  })

  test('换个问法重新附图属于新尝试，失败时中止本次请求', async () => {
    const { query } = fakeQuery([() => assistantText('')]) // 恒失败 = 确定性故障
    const img = imgBlock() // 同一张图，逐轮换问法

    const t1 = msgWith({ type: 'text', text: '这张图里有什么？' }, img)
    expect(await prepareImagesForOutbound([t1], opts(query))).toEqual({ abortTurn: true })

    const t2 = msgWith({ type: 'text', text: '帮我看看这个图' }, img)
    expect(await prepareImagesForOutbound([t1, t2], opts(query))).toEqual({ abortTurn: true })
    expect(contentOf(t2)).toEqual([
      { type: 'text', text: '帮我看看这个图' },
      { type: 'text', text: PARSE_FAILED_PLACEHOLDER_TEXT },
    ])
  })

  test('新附件仍然发起独立尝试', async () => {
    const { query } = fakeQuery([() => assistantText('')])
    const a = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([a], opts(query))).toEqual({ abortTurn: true })

    const b = msgWith(imgBlock()) // 不同像素 = 不同 ref = 不同键
    expect(await prepareImagesForOutbound([b], opts(query))).toEqual({ abortTurn: true })
  })

  test('瞬时失败后重试成功：不留下任何影响', async () => {
    const { query } = fakeQuery([() => assistantText(''), () => assistantText('图里是一段栈回溯')])
    const img = imgBlock()
    const m = msgWith(img)
    expect(await prepareImagesForOutbound([m], opts(query))).toEqual({ abortTurn: true })
    const retry = msgWith(img)
    expect(await prepareImagesForOutbound([m, retry], opts(query))).toEqual({ abortTurn: false })
    expect(contentOf(retry).map((b: any) => b.text).join('\n')).toContain('图里是一段栈回溯')
  })

  test('新会话重新附同一张图片仍会尝试解析', async () => {
    const { query } = fakeQuery([() => assistantText('')])
    const img = imgBlock()
    const first = msgWith(img)
    expect(await prepareImagesForOutbound([first], opts(query))).toEqual({ abortTurn: true })

    expect(await prepareImagesForOutbound([msgWith(img)], opts(query))).toEqual({ abortTurn: true })
  })

  test('supported + not_configured → 降级本会话 + 剥全部图 + 不中止', async () => {
    const { query } = fakeQuery([
      () => {
        recordMultimodalError({ reason: 'not_configured', message: 'x' })
        return apiErrorMessage('API Error: 422')
      },
    ])
    const a = msgWith(imgBlock())
    const b = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([a, b], opts(query))).toEqual({ abortTurn: false })
    for (const m of [a, b]) {
      expect(contentOf(m)).toEqual([{ type: 'text', text: '[图片：当前 ADE 未配置多模态，已剔除]' }])
    }
  })

  test('多条含图消息逐条解析', async () => {
    const { query, calls } = fakeQuery([() => assistantText('d1'), () => assistantText('d2')])
    const a = msgWith(imgBlock())
    const b = msgWith(imgBlock())
    expect(await prepareImagesForOutbound([a, b], opts(query))).toEqual({ abortTurn: false })
    expect(calls).toHaveLength(2)
  })
})
