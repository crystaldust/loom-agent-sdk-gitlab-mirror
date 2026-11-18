import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '../../../utils/messages.js'
import { anthropicToOpenAiRequest } from '../../llmTunnel/outbound.js'
import {
  __setMultimodalProbeForTest,
  __setMultimodalSupportForTest,
  markBaseModelImageUnsupported,
  resetMultimodalCapabilityForTest,
} from '../capability.js'
import { resetMultimodalNoticesForTest } from '../notices.js'
import { prepareImagesForOutbound } from '../orchestrator.js'

/**
 * 端到端不变式：**主请求出网时不含任何 image_url**。
 *
 * 这条是整个两阶段方案的支点 —— 服务端 `ImagePreprocessFilter.apply` 的判据就是「messages 里
 * 任一 role=="user" 消息的顶层块含 image_url」，不含即走基座模型。所以断言必须落在**转成
 * OpenAI 形状之后**的 body 上，而不是内核 Message 上：中间隔着 outbound.ts 的转换，只断言
 * 内核侧「没有 image block」证明不了 wire 上没有 image_url。
 */

// 每张图 base64 唯一：解析结果按 ref 组合缓存，复用同一份会让后续用例命中前面写的缓存
let imgSeq = 0
const imgBlock = () => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: `QUFBQQ${imgSeq++}` },
})
const msgWith = (...blocks: unknown[]) => createUserMessage({ content: blocks as any })

function fakeQuery(texts: string[]) {
  const calls: any[] = []
  let i = 0
  const query = async (args: any) => {
    calls.push(args)
    const text = texts[Math.min(i, texts.length - 1)]
    i++
    return { type: 'assistant', message: { content: [{ type: 'text', text }] }, isApiErrorMessage: false } as any
  }
  return { query, calls }
}

/** 把内核 messages 转成隧道实际发出去的 OpenAI body（与 tunnelFetch 同一条转换）。 */
function toWire(messages: unknown[]): string {
  return JSON.stringify(
    anthropicToOpenAiRequest({
      model: 'test',
      messages: messages.map((m: any) => ({ role: m.message.role ?? 'user', content: m.message.content })),
    }),
  )
}

let home: string
let prevConfigDir: string | undefined

beforeEach(() => {
  prevConfigDir = process.env.LOOM_CONFIG_DIR
  home = mkdtempSync(join(tmpdir(), 'loom-e2e-'))
  process.env.LOOM_CONFIG_DIR = home
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  __setMultimodalSupportForTest('supported')
})
afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = prevConfigDir
  rmSync(home, { recursive: true, force: true })
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
})

describe('两阶段端到端（spec 2026-08-05 §11）', () => {
  test('用户附件图：阶段一带图 + tools 空；阶段二 wire 上无 image_url', async () => {
    const { query, calls } = fakeQuery(['图里是一段 TypeError 栈回溯'])
    const m = msgWith({ type: 'text', text: '这个报错怎么回事' }, imgBlock())

    // 编排前：wire 上确实有 image_url（证明这条断言有区分力，不是恒真）
    expect(toWire([m])).toContain('image_url')

    expect(await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } }))
      .toEqual({ abortTurn: false })

    // 阶段一：只有一条 user 消息、带图、tools 为空 → 服务端 has_image 命中 → 多模态模型
    expect(calls).toHaveLength(1)
    expect(calls[0].messages).toHaveLength(1)
    expect(calls[0].tools).toEqual([])
    expect(toWire(calls[0].messages)).toContain('image_url')

    // 阶段二：wire 上一个 image_url 都没有 → 判据不命中 → 基座模型
    const wire = toWire([m])
    expect(wire).not.toContain('image_url')
    expect(wire).toContain('图里是一段 TypeError 栈回溯')
    // 原始 base64 也不该残留在 wire 上（它已经不在上下文里了）
    expect(wire).not.toContain('QUFBQQ==')
  })

  test('tool_result 里的图：direct_base 阶段提取到后续 user 消息；两阶段回退后转成工具文本描述，wire 上无 image_url', async () => {
    const { query } = fakeQuery(['截图内容：一个 404 Not Found 页面，右上角有 request-id abc123'])
    const m = msgWith({ type: 'tool_result', tool_use_id: 't1', content: [imgBlock()] })

    // 编排前（direct_base 出站形状）：tool_result 内的 base64 image 被提取为后续 role:"user" 消息中的 image_url
    expect(toWire([m])).toContain('image_url')
    expect(toWire([m])).toContain('工具返回图片已附在后续用户消息中')

    await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } })

    // 两阶段编排后：图片已就地替换为文本描述，wire 上不再有 image_url
    const wire = toWire([m])
    expect(wire).not.toContain('image_url')
    expect(wire).not.toContain('工具返回图片已附在后续用户消息中')
    expect(wire).toContain('request-id abc123')
  })

  test('LLM 隧道默认主模型首试：首次直发保留 image_url，基座拒图回退后走两阶段使主请求不含 image_url', async () => {
    __setMultimodalProbeForTest({ available: async () => true, multimodalSupported: () => 'unknown' })
    const { query, calls } = fakeQuery(['图里是一段 TypeError 栈回溯'])
    const m = msgWith({ type: 'text', text: '看图' }, imgBlock())

    // 首次尝试 direct_base：跳过阶段一，主请求 wire 携带 image_url
    expect(await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } }))
      .toEqual({ abortTurn: false })
    expect(calls).toHaveLength(0)
    expect(toWire([m])).toContain('image_url')

    // 服务端返回 -32052 base_model_unsupported → 标记当前路由不支持直发并重入 prepareImagesForOutbound
    markBaseModelImageUnsupported('x')
    expect(await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } }))
      .toEqual({ abortTurn: false })
    expect(calls).toHaveLength(1)
    const wireAfterFallback = toWire([m])
    expect(wireAfterFallback).not.toContain('image_url')
    expect(wireAfterFallback).toContain('图里是一段 TypeError 栈回溯')
  })

  test('unsupported：wire 上无图也无描述，只有可自解释的占位', async () => {
    __setMultimodalSupportForTest('unsupported')
    const { query, calls } = fakeQuery(['不该被调用'])
    const m = msgWith(imgBlock())

    await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } })

    expect(calls).toHaveLength(0)
    const wire = toWire([m])
    expect(wire).not.toContain('image_url')
    expect(wire).toContain('当前 ADE 未配置多模态')
  })

  test('unknown：图原样出到 wire（LOOM_MULTIMODAL_GATE=0 退路依赖这条）', async () => {
    __setMultimodalSupportForTest('unknown')
    const { query, calls } = fakeQuery(['不该被调用'])
    const m = msgWith(imgBlock())

    await prepareImagesForOutbound([m], { model: 'x', signal: new AbortController().signal, deps: { query } })

    expect(calls).toHaveLength(0)
    expect(toWire([m])).toContain('image_url')
  })
})
