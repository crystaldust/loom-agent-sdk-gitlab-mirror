/**
 * 媒体块判别的单一来源（SSOT）。
 *
 * 此前内核里散着四份同构实现——claude.ts 的 `isMedia`、compact.ts 的
 * `stripImagesFromMessages`、errors.ts 的 `requestCarriedImages`、
 * multimodal/imageOps.ts 的 `isMediaBlock`——注释互相声明「改判别口径时四处必须一起动」，
 * 却没有任何守卫：今后 API 新增一类媒体块（video / 新 document 变体）时改一处漏三处不会有
 * 测试变红，表现为「出站门控剥掉了但 stripExcessMediaItems 没算进 100 项上限」这类静默分叉。
 *
 * 本模块是叶子（零 import），四处遍历共用同一组谓词。刻意保留**两个**口径而非强行统一：
 * - {@link mediaBlockKind} / {@link isMediaBlock}（image | document）：出站剥图、媒体上限、
 *   compact 占位替换——凡是「这块内容非视觉模型接不住」的判定都用它。
 * - {@link isImageBlock}（仅 image）：errors.ts 的 requestCarriedImages 专用，它回答的是
 *   「本次请求带没带**图片**」，服务于「模型不支持图片输入」这条错误的归因，document 不属该语义。
 *
 * 遍历深度统一为 2（顶层 content + tool_result.content）：工具产出的图落在后者
 * （`Read screenshot.png`），只扫顶层会漏。
 *
 * 契约由 utils/__tests__/mediaBlocks.test.ts 钉死。
 */

/** 媒体块种类；非媒体块返回 null。取值即 compact 占位文案 `[image]` / `[document]` 的来源。 */
export function mediaBlockKind(block: unknown): 'image' | 'document' | null {
  const t = (block as { type?: string } | null | undefined)?.type
  return t === 'image' || t === 'document' ? t : null
}

/** image 或 document。出站剥图 / 媒体上限 / compact 共用。 */
export function isMediaBlock(block: unknown): boolean {
  return mediaBlockKind(block) !== null
}

/** A parsed document reference is resolved by the Messages provider. */
export function isFileDocumentBlock(block: unknown): boolean {
  const value = block as { type?: string; source?: { type?: string } } | null | undefined
  return value?.type === 'document' && value.source?.type === 'file'
}

/** 仅 image（不含 document）。见模块注释里对两个口径的说明。 */
export function isImageBlock(block: unknown): boolean {
  return (block as { type?: string } | null | undefined)?.type === 'image'
}

/** tool_result 块（其 content 是嵌套 block 数组，工具产出的图藏在这一层）。 */
export function isToolResultBlock(
  block: unknown,
): block is { type: 'tool_result'; content: unknown[] } {
  const b = block as { type?: string; content?: unknown } | null | undefined
  return b?.type === 'tool_result' && Array.isArray(b.content)
}

/**
 * 深度 2 判定：content 数组里（含 tool_result 内层）有无满足 `pred` 的块。
 * 调用方传入自己的口径谓词（isMediaBlock / isImageBlock），遍历形状只此一份。
 */
export function contentHasBlock(
  content: unknown,
  pred: (block: unknown) => boolean,
): boolean {
  if (!Array.isArray(content)) return false
  return content.some(
    b => pred(b) || (isToolResultBlock(b) && b.content.some(pred)),
  )
}
