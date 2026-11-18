import { describe, expect, test } from 'bun:test'
import {
  contentHasBlock,
  isImageBlock,
  isMediaBlock,
  isToolResultBlock,
  mediaBlockKind,
} from './mediaBlocks.js'

/**
 * 媒体块判别 SSOT 的守卫用例。
 *
 * 存在理由：此前 claude.ts 的 isMedia、compact.ts 的 stripImagesFromMessages、
 * errors.ts 的 requestCarriedImages、multimodal/imageOps.ts 的 isMediaBlock 是四份同构实现，
 * 注释互相声明「改判别口径时四处必须一起动」，但没有任何测试会因为改一处漏三处而变红。
 * 收口到本模块后，这里钉死两条口径与深度 2 遍历形状；四处调用点都只引用它，
 * 新增媒体块类型时只需改这里 + 本文件，分叉不再可能悄悄发生。
 */

const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }
const doc = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BB' } }
const txt = { type: 'text', text: 'hi' }
const toolResult = (...blocks: unknown[]) => ({ type: 'tool_result', tool_use_id: 't1', content: blocks })

describe('mediaBlockKind / isMediaBlock（image | document 口径）', () => {
  test('image 与 document 都算媒体块，种类原样返回', () => {
    expect(mediaBlockKind(img)).toBe('image')
    expect(mediaBlockKind(doc)).toBe('document')
    expect(isMediaBlock(img)).toBe(true)
    expect(isMediaBlock(doc)).toBe(true)
  })

  test('text / tool_use / 非对象 / null 都不算', () => {
    for (const b of [txt, { type: 'tool_use' }, toolResult(img), 'image', 42, null, undefined]) {
      expect(mediaBlockKind(b)).toBeNull()
      expect(isMediaBlock(b)).toBe(false)
    }
  })

  test('compact 的占位文案由 kind 直接拼出（[image] / [document] 逐字节不变）', () => {
    expect(`[${mediaBlockKind(img)}]`).toBe('[image]')
    expect(`[${mediaBlockKind(doc)}]`).toBe('[document]')
  })
})

describe('isImageBlock（errors.ts requestCarriedImages 专用的窄口径）', () => {
  test('只认 image，document 不算 —— 与 isMediaBlock 的差异是有意的', () => {
    expect(isImageBlock(img)).toBe(true)
    expect(isImageBlock(doc)).toBe(false)
    expect(isMediaBlock(doc)).toBe(true) // 两条口径确实不同，改动时别顺手统一
  })
})

describe('contentHasBlock 深度 2 遍历', () => {
  test('顶层媒体块命中', () => {
    expect(contentHasBlock([txt, img], isMediaBlock)).toBe(true)
  })

  test('tool_result 内层媒体块命中（Read screenshot.png 的形状，只扫顶层会漏）', () => {
    expect(contentHasBlock([toolResult(txt, img)], isMediaBlock)).toBe(true)
    expect(contentHasBlock([toolResult(doc)], isMediaBlock)).toBe(true)
  })

  test('窄口径在嵌套层同样生效：tool_result 里的 document 不算「带了图片」', () => {
    expect(contentHasBlock([toolResult(doc)], isImageBlock)).toBe(false)
    expect(contentHasBlock([toolResult(img)], isImageBlock)).toBe(true)
  })

  test('不递归到第三层（tool_result 里套 tool_result 不是真实形状，不为它付遍历成本）', () => {
    expect(contentHasBlock([toolResult(toolResult(img))], isMediaBlock)).toBe(false)
  })

  test('string content 与非数组一律 false', () => {
    expect(contentHasBlock('plain', isMediaBlock)).toBe(false)
    expect(contentHasBlock(undefined, isMediaBlock)).toBe(false)
  })
})

describe('isToolResultBlock', () => {
  test('content 必须是数组才算（字符串 content 的 tool_result 无内层可遍历）', () => {
    expect(isToolResultBlock(toolResult(img))).toBe(true)
    expect(isToolResultBlock({ type: 'tool_result', tool_use_id: 't1', content: 'text' })).toBe(false)
    expect(isToolResultBlock(img)).toBe(false)
  })
})
