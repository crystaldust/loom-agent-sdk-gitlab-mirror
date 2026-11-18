// structuredIO 入站图片兜底 resize 的三分支语义（spec 2026-07-29 §5.3）：
// 不超预算直通（零分配）/ 超预算走 resize 且只在变小时采用 / resize 抛错 fail-open 保留原图。
import { describe, expect, test } from 'bun:test'
import { LOOM_IMAGE_TARGET_BASE64_SIZE } from '../../constants/apiLimits.js'
import { resizeInboundImages, type WireImage } from '../inboundImageResize.js'

const small: WireImage = { mediaType: 'image/png', data: 'A'.repeat(100) }
const big: WireImage = {
  mediaType: 'image/png',
  data: 'B'.repeat(LOOM_IMAGE_TARGET_BASE64_SIZE + 1),
}

function resizedTo(data: string) {
  return async () => ({
    block: {
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data },
    },
  })
}

describe('resizeInboundImages', () => {
  test('undefined / 空数组原样返回', async () => {
    expect(await resizeInboundImages(undefined)).toBeUndefined()
    const empty: WireImage[] = []
    expect(await resizeInboundImages(empty)).toBe(empty)
  })

  test('全部不超预算：返回原数组引用，不触发 resize', async () => {
    let called = 0
    const images = [small, small]
    const out = await resizeInboundImages(images, {
      resizeBlock: async b => {
        called++
        return { block: b }
      },
    })
    expect(out).toBe(images)
    expect(called).toBe(0)
  })

  test('超预算的图走 resize，变小则采用（含 mediaType 回读），达标的图原样保留', async () => {
    const out = await resizeInboundImages([small, big], { resizeBlock: resizedTo('C'.repeat(50)) })
    expect(out).toHaveLength(2)
    expect(out![0]).toBe(small)
    expect(out![1]).toEqual({ mediaType: 'image/jpeg', data: 'C'.repeat(50) })
  })

  test('resize 结果没变小：保留原图（防 sharp 对压不动的图产出更大结果）', async () => {
    const out = await resizeInboundImages([big], {
      resizeBlock: resizedTo('D'.repeat(big.data.length + 10)),
    })
    expect(out![0]).toBe(big)
  })

  test('resize 抛错：fail-open 保留原图，不影响其余图片', async () => {
    const out = await resizeInboundImages([big, small], {
      resizeBlock: async () => {
        throw new Error('sharp unavailable')
      },
    })
    expect(out![0]).toBe(big)
    expect(out![1]).toBe(small)
  })

  test('目标预算常量为 1MB（与 @loom/chat-helpers TARGET_IMAGE_BASE64 同值，跨仓无法直接 import，数值钉死）', () => {
    expect(LOOM_IMAGE_TARGET_BASE64_SIZE).toBe(1 * 1024 * 1024)
  })
})
