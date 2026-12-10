/**
 * 媒体块变换。**两组语义，别混用**（spec 2026-08-05 §4.2）：
 *
 * - 纯函数版（`withImagesReplaced` / `withParamImagesReplaced`）：出站门控用。返回新对象、
 *   绝不改写入参 —— 门控是"这次请求不发图"，不是"这张图不要了"，改写会话历史会把用户的原图
 *   永久抹掉。
 * - 就地版（`replaceRawImagesInPlace`）：两阶段解析用。**有意**改写 `mutableMessages` ——
 *   图已经被解析成文本，那段文本就是它此后在上下文里的形态，写进历史正是目的（也让 transcript
 *   不再存 base64）。像素的真相在宿主图片仓（`~/.loom/image-store`，内容寻址），不在上下文里，
 *   所以"就地改写 = 永久销毁"这条旧顾虑在两阶段下不成立。
 *
 * ⚠️ 别把就地版"顺手"改回纯函数：两阶段会静默失效（图每轮重新解析、主请求仍带图 → 服务端
 * has_image 命中 → 整个会话被路由去多模态模型），且没有任何编译或类型检查拦得住。
 *
 * 刻意不 import claude.ts：出站流水线要在 claude.ts 内部调用本模块，反向依赖会成环。
 *
 * 媒体块谓词与深度 2 遍历不在本文件重造，一律取 utils/mediaBlocks.ts 这个叶子 SSOT ——
 * 此前 claude.ts / compact.ts / errors.ts / 本文件各写一份，注释互相声明「四处必须一起动」
 * 却没有守卫，新增媒体块类型时改一处漏三处不会有测试变红。
 */
import { contentHasBlock, isFileDocumentBlock, isImageBlock, isMediaBlock, isToolResultBlock } from '../../utils/mediaBlocks.js'

/** 能力 unsupported 时的剥图占位：措辞让模型能自解释，而非只见 "[图片]"。 */
export const STRIP_PLACEHOLDER_TEXT = '[图片：当前 ADE 未配置多模态，已剔除]'

/** 失败图片从有效上下文移除；保留说明，避免模型猜测未见过的内容。 */
export const PARSE_FAILED_PLACEHOLDER_TEXT = '[图片：解析失败，模型看不到其内容，请勿凭空推测图中信息]'

/**
 * supported 下仍有 raw 图走到出站口时的占位（spec §4.6 fail-closed 收紧）。
 *
 * 走到这条说明**编排器漏了这条出站路径**——它本该在 queryLoop 里把图换成解析文本。放行的代价
 * 不是"模型多看一张图"，而是服务端 `has_image` 命中、整个请求被静默换成多模态模型：长上下文
 * 推理与工具调用全由它承担，而且没有任何用户可见信号。宁可让模型看不到这张图。
 */
export const UNORCHESTRATED_PLACEHOLDER_TEXT =
  '[图片：本次请求未经两阶段解析，已剔除以避免整轮被路由到多模态模型]'

// Cloud document references belong to the configured Messages provider.
function isRawMediaBlock(block: unknown): boolean {
  return isMediaBlock(block) && !isFileDocumentBlock(block)
}

/** 非图片媒体块（如 document / PDF），在基座图片直传模式下仍走门控剥除。 */
function isNonImageMediaBlock(b: unknown): boolean {
  return isRawMediaBlock(b) && !isImageBlock(b)
}

/**
 * 核心判别：content 数组里有无媒体块。深度 2（顶层 + tool_result.content）——
 * `Read screenshot.png` 的图正落在后者，只扫顶层会漏。
 */
function contentHasMedia(content: unknown): boolean {
  return contentHasBlock(content, isRawMediaBlock)
}

function contentHasImage(content: unknown): boolean {
  return contentHasBlock(content, isImageBlock)
}

function contentHasNonImageMedia(content: unknown): boolean {
  return contentHasBlock(content, isNonImageMediaBlock)
}

/**
 * 核心变换：返回替换后的新 content 数组；无匹配媒体块返回 null（调用方据此保持原引用）。
 * 两种消息形状（内核 Message 的 `.message.content` 与 SDK MessageParam 的 `.content`）
 * 共用它，避免遍历口径漂移。
 */
function replaceMediaInContent(
  content: unknown,
  text: string,
  predicate: (b: unknown) => boolean = isRawMediaBlock,
): unknown[] | null {
  if (!Array.isArray(content)) return null
  let changed = false
  let placed = false
  const next: unknown[] = []
  for (const block of content) {
    if (predicate(block)) {
      changed = true
      if (!placed) {
        next.push({ type: 'text', text })
        placed = true
      }
      continue
    }
    if (isToolResultBlock(block)) {
      // 与顶层同款折叠：同一条 tool_result 里的多个媒体块只落**一个** text（首个媒体块原位），
      // 其余丢弃。
      //
      // ⚠️ 早先这里是逐块替换。那时 `text` 只可能是三十来字的剥图占位，重复几份无感；两阶段
      // 之后传进来的是整批解析结果（上限 2048 token/批），一条 tool_result 带 N 张图就会把整段
      // 描述复制 N 份 —— 而 outbound 的 `textOf` 把 tool_result 的 text 块无分隔符 join 起来，
      // 模型会收到 N 段首尾相接、各自自称"共 N 张"的重复描述。NotebookRead 一个含多图 notebook
      // 就命中（notebook.ts 把整个 notebook 压成一条 tool_result）。
      //
      // 折叠不破坏原有约束：媒体块仍留在自己的 tool_result 里，tool_use/result 配对不受影响。
      let nestedChanged = false
      let nestedPlaced = false
      const nested: unknown[] = []
      for (const n of block.content) {
        if (!predicate(n)) {
          nested.push(n)
          continue
        }
        nestedChanged = true
        if (!nestedPlaced) {
          nested.push({ type: 'text', text })
          nestedPlaced = true
        }
      }
      if (nestedChanged) {
        changed = true
        next.push({ ...block, content: nested })
        continue
      }
    }
    next.push(block)
  }
  return changed ? next : null
}

/** 内核 Message 形状（`.message.content`）。 */
export function messageHasRawImages(m: unknown): boolean {
  return contentHasMedia((m as { message?: { content?: unknown } })?.message?.content)
}

/** 内核 Message 是否含 raw `image` 块（不含 document/PDF）。 */
export function messageHasRawImageBlocks(m: unknown): boolean {
  return contentHasImage((m as { message?: { content?: unknown } })?.message?.content)
}

/** 内核 Message 是否含非图片媒体块（如 document/PDF）。 */
export function messageHasNonImageMedia(m: unknown): boolean {
  return contentHasNonImageMedia((m as { message?: { content?: unknown } })?.message?.content)
}

/**
 * 收集消息里全部媒体块（深度 2，含 tool_result 嵌套），供阶段一解析请求原样转发。
 *
 * 返回的是**块本身的引用**而非拷贝：阶段一要发出去的就是这些块，多一次深拷贝等于把每张图的
 * base64 在内存里再复制一份。顺序按原 content 排（解析指令里的 [图1][图2] 编号依赖它）。
 */
export function collectRawImages(m: unknown): unknown[] {
  const content = (m as { message?: { content?: unknown } })?.message?.content
  if (!Array.isArray(content)) return []
  const out: unknown[] = []
  for (const b of content) {
    if (isRawMediaBlock(b)) out.push(b)
    else if (isToolResultBlock(b)) for (const n of b.content) if (isRawMediaBlock(n)) out.push(n)
  }
  return out
}

/**
 * 就地把消息里全部媒体块换成 text（折叠规则与 {@link withImagesReplaced} 完全一致，共用同一个
 * `replaceMediaInContent`，避免两份遍历口径漂移）。
 *
 * 无媒体块时零改动、连 content 引用都不动 —— 挂点在 `queryLoop` 每次 LLM 调用前都会跑，靠这条
 * 保证重入幂等（第二次进来已无 raw 图，不会把上一次的解析文本再包一层）。
 */
export function replaceRawImagesInPlace(m: unknown, text: string): void {
  const msg = (m as { message?: { content?: unknown } })?.message
  const next = replaceMediaInContent(msg?.content, text)
  if (next === null) return
  ;(msg as { content: unknown }).content = next
}

/** SDK MessageParam 形状（`.content`）——sideQuery 直调 SDK 时用。 */
export function messageParamHasRawImages(p: unknown): boolean {
  return contentHasMedia((p as { content?: unknown })?.content)
}

/** SDK MessageParam 是否含 raw `image` 块（不含 document/PDF）。 */
export function messageParamHasRawImageBlocks(p: unknown): boolean {
  return contentHasImage((p as { content?: unknown })?.content)
}

/** SDK MessageParam 是否含非图片媒体块（如 document/PDF）。 */
export function messageParamHasNonImageMedia(p: unknown): boolean {
  return contentHasNonImageMedia((p as { content?: unknown })?.content)
}

/** MessageParam 版替换：无媒体块返回入参本身。 */
export function withParamImagesReplaced<T>(p: T, text: string): T {
  const next = replaceMediaInContent((p as { content?: unknown })?.content, text)
  return next === null ? p : ({ ...(p as object), content: next } as T)
}

/** MessageParam 版仅替换非图片媒体块（如 document/PDF），保留 image 块。 */
export function withParamNonImageMediaReplaced<T>(p: T, text: string): T {
  const next = replaceMediaInContent((p as { content?: unknown })?.content, text, isNonImageMediaBlock)
  return next === null ? p : ({ ...(p as object), content: next } as T)
}

/**
 * 返回一条**新**消息：顶层媒体块折叠成一个 text 占位（落在首个媒体块原位，其余块保序）；
 * tool_result 内的媒体块**同款折叠**成一个 text（落在该 tool_result 内首个媒体块原位），
 * 且必须留在自己的 tool_result 里以维持 tool_use/result 配对。
 *
 * ⚠️ 这里曾写"tool_result 内逐块换成 text（不折叠）"——与代码不符。折叠是有意的，理由见
 * `replaceMediaInContent` 里那段注释（两阶段之后传进来的可能是整批解析结果，逐块替换会把同一段
 * 描述复制 N 份，而 outbound 的 `textOf` 把 tool_result 的 text 块无分隔符 join 起来）。
 *
 * 顶层落在原位而不是追加到末尾：图与文本的相对语序是语义的一部分（"这是什么错 + 截图" vs
 * "截图 + 这是什么错"），重排会让模型误判指代关系。
 *
 * 无媒体块时返回**入参本身**（同一引用）：调用方可据此判断有无改动，也让无图消息零分配。
 */
export function withImagesReplaced<T>(m: T, text: string): T {
  const msg = (m as { message?: { content?: unknown } })?.message
  const next = replaceMediaInContent(msg?.content, text)
  if (next === null) return m
  return { ...(m as object), message: { ...(msg as object), content: next } } as T
}

/** 内核 Message 版仅替换非图片媒体块（如 document/PDF），保留 image 块。 */
export function withNonImageMediaReplaced<T>(m: T, text: string): T {
  const msg = (m as { message?: { content?: unknown } })?.message
  const next = replaceMediaInContent(msg?.content, text, isNonImageMediaBlock)
  if (next === null) return m
  return { ...(m as object), message: { ...(msg as object), content: next } } as T
}
