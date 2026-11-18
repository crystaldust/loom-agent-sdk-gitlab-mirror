import { describe, expect, test } from 'bun:test'
import { createUserMessage } from '../../../utils/messages.js'
import {
  collectRawImages,
  messageHasRawImages,
  replaceRawImagesInPlace,
  withImagesReplaced,
} from '../imageOps.js'

const imgBlock = () => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } })
const contentOf = (m: unknown) => (m as any).message.content

describe('imageOps（spec 2026-08-04 §6.3）', () => {
  test('messageHasRawImages：含 image block true；纯文本数组与 string content false', () => {
    expect(messageHasRawImages(createUserMessage({ content: [{ type: 'text', text: 'hi' }, imgBlock()] as any }))).toBe(true)
    expect(messageHasRawImages(createUserMessage({ content: 'hi' }))).toBe(false)
    expect(messageHasRawImages(createUserMessage({ content: [{ type: 'text', text: 'hi' }] as any }))).toBe(false)
  })

  test('withImagesReplaced：多图折叠为单 text block（首图位置），保留其余块与顺序', () => {
    const m = createUserMessage({ content: [{ type: 'text', text: '看图' }, imgBlock(), imgBlock()] as any })
    const out = withImagesReplaced(m, '<解析>')
    expect(contentOf(m).some((b: any) => b.type === 'image')).toBe(true) // 入参不被改写
    expect(contentOf(out)).toEqual([
      { type: 'text', text: '看图' },
      { type: 'text', text: '<解析>' },
    ])
  })

  test('withImagesReplaced：图在文本之前时占位落在原位（不重排语序）', () => {
    const m = createUserMessage({ content: [imgBlock(), { type: 'text', text: '这是什么' }] as any })
    expect(contentOf(withImagesReplaced(m, '<解析>'))).toEqual([
      { type: 'text', text: '<解析>' },
      { type: 'text', text: '这是什么' },
    ])
  })

  test('withImagesReplaced：无媒体块返回入参本身（同一引用，调用方据此判断有无改动）', () => {
    const m = createUserMessage({ content: [{ type: 'text', text: 'hi' }] as any })
    expect(withImagesReplaced(m, 'x')).toBe(m)
  })

  test('withImagesReplaced：string content 不适用（返回入参本身）', () => {
    const m = createUserMessage({ content: 'plain' })
    expect(withImagesReplaced(m, 'x')).toBe(m)
  })
})

const toolResultWith = (...blocks: unknown[]) => ({ type: 'tool_result', tool_use_id: 't1', content: blocks })
const docBlock = () => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBER' } })

describe('imageOps 深度 2 遍历（review 修复：tool_result 嵌套 + document）', () => {
  test('messageHasRawImages 认得 tool_result 里的图（Read screenshot.png 的形状）', () => {
    const m = createUserMessage({ content: [toolResultWith({ type: 'text', text: 'ok' }, imgBlock())] as any })
    expect(messageHasRawImages(m)).toBe(true)
  })

  test('messageHasRawImages 认得 document 块（Read 一个 PDF）', () => {
    expect(messageHasRawImages(createUserMessage({ content: [docBlock()] as any }))).toBe(true)
    expect(messageHasRawImages(createUserMessage({ content: [toolResultWith(docBlock())] as any }))).toBe(true)
  })

  test('withImagesReplaced：tool_result 内多图折叠成一个 text 且留在原 tool_result 里（保 tool_use/result 配对）', () => {
    // 折叠而非逐块：两阶段下 text 是整批解析结果（上限 2048 token），逐块会把整段描述复制 N 份，
    // 而 outbound 的 textOf 会把它们无分隔符拼起来 —— 模型收到 N 段自称「共 N 张」的重复描述。
    const m = createUserMessage({ content: [toolResultWith({ type: 'text', text: 'out' }, imgBlock(), imgBlock())] as any })
    expect(contentOf(withImagesReplaced(m, '<X>'))).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 't1',
        content: [
          { type: 'text', text: 'out' },
          { type: 'text', text: '<X>' },
        ],
      },
    ])
  })

  test('withImagesReplaced：顶层与 tool_result 内各折叠一次，两层都覆盖', () => {
    const m = createUserMessage({
      content: [imgBlock(), imgBlock(), toolResultWith(imgBlock())] as any,
    })
    expect(contentOf(withImagesReplaced(m, '<X>'))).toEqual([
      { type: 'text', text: '<X>' },
      { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '<X>' }] },
    ])
  })

  test('无媒体块的 tool_result：返回入参本身', () => {
    const m = createUserMessage({ content: [toolResultWith({ type: 'text', text: 'plain' })] as any })
    expect(withImagesReplaced(m, '<X>')).toBe(m)
  })
})

describe('imageOps 就地版（两阶段解析用，spec 2026-08-05 §4.2）', () => {
  test('collectRawImages：顶层 + tool_result 内层都收集，顺序与原 content 一致', () => {
    const a = imgBlock()
    const b = imgBlock()
    const c = docBlock()
    const m = createUserMessage({
      content: [{ type: 'text', text: '看图' }, a, toolResultWith({ type: 'text', text: 'out' }, b), c] as any,
    })
    // 同一引用原样转发给解析请求，不做拷贝（阶段一要发的就是这些块本身）
    expect(collectRawImages(m)).toEqual([a, b, c])
  })

  test('collectRawImages：无媒体块 / string content 都返回空数组', () => {
    expect(collectRawImages(createUserMessage({ content: [{ type: 'text', text: 'hi' }] as any }))).toEqual([])
    expect(collectRawImages(createUserMessage({ content: 'plain' }))).toEqual([])
  })

  test('replaceRawImagesInPlace：就地改写原消息（同引用），两层各折叠一次', () => {
    const m = createUserMessage({
      content: [imgBlock(), imgBlock(), toolResultWith({ type: 'text', text: 'out' }, imgBlock())] as any,
    })
    replaceRawImagesInPlace(m, '<解析>')
    // 与 withImagesReplaced 的关键差别：改的是入参本身，不返回新对象
    expect(contentOf(m)).toEqual([
      { type: 'text', text: '<解析>' },
      { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'out' }, { type: 'text', text: '<解析>' }] },
    ])
  })

  test('replaceRawImagesInPlace：图在文本之前时占位落在原位（不重排语序）', () => {
    const m = createUserMessage({ content: [imgBlock(), { type: 'text', text: '这是什么' }] as any })
    replaceRawImagesInPlace(m, '<解析>')
    expect(contentOf(m)).toEqual([
      { type: 'text', text: '<解析>' },
      { type: 'text', text: '这是什么' },
    ])
  })

  test('replaceRawImagesInPlace：无媒体块时零改动（content 引用都不动）', () => {
    const m = createUserMessage({ content: [{ type: 'text', text: 'hi' }] as any })
    const before = contentOf(m)
    replaceRawImagesInPlace(m, '<X>')
    expect(contentOf(m)).toBe(before)
  })

  test('replaceRawImagesInPlace：string content 不适用，不抛也不改', () => {
    const m = createUserMessage({ content: 'plain' })
    replaceRawImagesInPlace(m, '<X>')
    expect(contentOf(m)).toBe('plain')
  })

  test('replaceRawImagesInPlace 幂等：重入时已无 raw 图可替换（挂点每次 LLM 调用都会跑）', () => {
    const m = createUserMessage({ content: [imgBlock(), { type: 'text', text: 'q' }] as any })
    replaceRawImagesInPlace(m, '<第一次>')
    const afterFirst = contentOf(m)
    replaceRawImagesInPlace(m, '<第二次>')
    expect(contentOf(m)).toBe(afterFirst)
    expect(contentOf(m)).toEqual([
      { type: 'text', text: '<第一次>' },
      { type: 'text', text: 'q' },
    ])
  })
})
