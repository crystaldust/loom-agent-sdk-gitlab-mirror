// LOOM PATCH: structuredIO（app-server）入站图片兜底 resize。
// GUI 宿主（VSCode/IntelliJ/VS/loomx）应在客户端压缩（@loom/chat-helpers，1MB base64 目标），
// 本模块是第二道防线：宿主漏接压缩、或历史会话 seed 携带旧客户端的超大图时，
// 在进入 mutableMessages / prompt 前压到预算内，对齐 TUI 粘贴路径已有的 resize 兜底。
// 失败语义 = fail-open：这是可用性数据处理不是安全判定，sharp（native）不可用时
// 保留原图继续发送（由 API 出口 validateImagesForAPI 5MB 硬校验做最终把关），
// 不把「压不了」升级成「发不出」。spec docs/specs/2026-07-29-image-upload-compression-design.md §5.3。

import type { ImageBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { LOOM_IMAGE_TARGET_BASE64_SIZE } from '../constants/apiLimits.js'
import { maybeResizeAndDownsampleImageBlock } from '../utils/imageResizer.js'
import { logError } from '../utils/log.js'

/** app-server wire 形状（appServerClient turn/send / thread.start.initialMessages 的 images 元素）。 */
export interface WireImage {
  mediaType: string
  data: string
}

type ResizeBlockFn = typeof maybeResizeAndDownsampleImageBlock

/**
 * 逐张检查入站图片：base64 长度超目标预算才走 sharp resize；结果只在真变小时采用。
 * 任何一张失败都不影响其余图片与消息发送（fail-open，logError 记录一次）。
 * 无图 / 全部达标时返回原数组引用（零分配快路径）。
 */
export async function resizeInboundImages(
  images: WireImage[] | undefined,
  opts: { targetBase64?: number; resizeBlock?: ResizeBlockFn } = {},
): Promise<WireImage[] | undefined> {
  if (images === undefined || images.length === 0) return images
  const target = opts.targetBase64 ?? LOOM_IMAGE_TARGET_BASE64_SIZE
  if (!images.some(img => img.data.length > target)) return images

  const resizeBlock = opts.resizeBlock ?? maybeResizeAndDownsampleImageBlock
  const out: WireImage[] = []
  for (const img of images) {
    if (img.data.length <= target) {
      out.push(img)
      continue
    }
    try {
      const block: ImageBlockParam = {
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mediaType as 'image/png',
          data: img.data,
        },
      }
      const resized = await resizeBlock(block)
      const source = resized.block.source
      if (source.type === 'base64' && source.data.length < img.data.length) {
        out.push({ mediaType: source.media_type, data: source.data })
      } else {
        out.push(img)
      }
    } catch (err) {
      logError(err)
      out.push(img)
    }
  }
  return out
}
