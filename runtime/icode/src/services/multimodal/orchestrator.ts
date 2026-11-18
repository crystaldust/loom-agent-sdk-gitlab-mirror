import { getEmptyToolPermissionContext } from '../../Tool.js'
import { createUserMessage, extractTextContent, preserveImageResubmitContent } from '../../utils/messages.js'
import type { UserMessage } from '../../types/message.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import {
  multimodalNotConfiguredNotice,
  multimodalParseFailedNotice,
} from '../api/errorNotice.js'
import { queryModelWithoutStreaming } from '../api/claude.js'
import {
  auxiliaryMultimodalSupport,
  demoteMultimodalUnsupported,
  effectiveMultimodalSupport,
  ensureMultimodalCapabilityProbed,
  shouldAttemptDirectBaseModel,
} from './capability.js'
import {
  collectRawImages,
  messageHasRawImageBlocks,
  messageHasRawImages,
  PARSE_FAILED_PLACEHOLDER_TEXT,
  replaceRawImagesInPlace,
  STRIP_PLACEHOLDER_TEXT,
} from './imageOps.js'
import { notifyMultimodalOnce } from './notices.js'
import { readParseCache, refOfBlock, writeParseCache } from './parseCache.js'
import { contentHasBlock, isMediaBlock, isToolResultBlock } from '../../utils/mediaBlocks.js'
import { runInParseRequest, takeMultimodalError } from './parseRequestContext.js'
import { enqueueSdkEvent, type ImageContextSdkEvent } from '../../utils/sdkEventQueue.js'
import { resolveParseTimeoutMs } from './parseTimeout.js'

/**
 * 两阶段图片解析编排（spec 2026-08-05-multimodal-two-phase-and-image-locality §4）。
 *
 * 阶段一：把图单独发一次「解析请求」——单条 user 消息 = 解析指令 + 图，tools 为空。服务端
 * `ImagePreprocessFilter` 的判据是「messages 里任一 role=="user" 消息含 image_url」，这条形状
 * 天然命中，于是整个请求被路由给 ADE 配置的多模态模型。**不需要任何契约键或帧标记**。
 *
 * 阶段二：解析文本原位替换掉图块，主请求照常出站。此时请求里已无 image_url，判据不命中 →
 * 走基座模型。于是长上下文推理与工具调用永远由基座模型承担，不管会话里出现过多少张图。
 *
 * 附带解掉一个既有缺口：`llmTunnel/outbound.ts` 把 tool_result 转成 OpenAI 的 `role:"tool"`
 * 消息，而那种消息没有媒体载体，`Read screenshot.png` 的图会被丢成一句占位、模型看不到像素。
 * 本编排器遍历深度 2，图在转 OpenAI **之前**就已经是文本了。
 */

/** 解析请求输出上限：描述任务，不需要长生成。 */
export const MULTIMODAL_PARSE_MAX_TOKENS = 2048

/**
 * 每批图数。不一次全塞的两个理由：单请求 10 张图（MAX_IMAGES 上限）容易撞多模态模型的输入
 * 上限；且失败粒度太粗——一张解析失败就得中止整轮。
 */
export const PARSE_BATCH_SIZE = 4

export type ParseOutcome = 'ok' | 'not_configured' | 'parse_failed' | 'aborted'

/** 依赖注入口（测试替身走这里，不用 bun spyOn——它拦不住模块内部调用会造成假绿）。 */
export interface ParseDeps {
  query?: typeof queryModelWithoutStreaming
  /** 仅测试：缩短超时或用 0 表示立即超时，不必等待完整生成时限。 */
  timeoutMs?: number
}

export interface ParseOpts {
  /** 沿用当前主模型 id；服务端按 has_image 覆写为 ADE 配置的多模态模型（客户端不维护模型名）。 */
  model: string
  signal: AbortSignal
  /**
   * 定向解析的关注点。主链路不传（走通用描述）；「就这张图再问」入口传用户的新问题，让多模态
   * 模型只针对它转写。进缓存键 —— 换关注点是另一条缓存，不会覆盖通用描述。
   */
  focus?: string
  deps?: ParseDeps
}

/**
 * 解析指令。`startIndex` 让分批时的图片编号跨批连续——否则第二批也从 [图1] 开始，模型对不上
 * 用户说的"第五张图"。
 */
export function buildParseInstruction(
  imageCount: number,
  userText: string,
  startIndex: number,
  focus?: string,
): string {
  const first = startIndex + 1
  const last = startIndex + imageCount
  const head =
    `你将收到 ${imageCount} 张图片（编号 [图${first}] 到 [图${last}]）。逐张输出客观描述供后续文本模型推理使用：` +
    `按编号分段；图中文字（代码、报错、日志、界面文案）逐字转写；` +
    `描述界面布局、图表数据与关键视觉要素；不回答用户的问题本身。`
  return focus === undefined
    ? `${head}用户原话仅作为关注点参考：\n${userText}`
    : `${head}本次重点转写与下面这个问题相关的部分（仍然只描述、不作答）：\n${focus}`
}

/** 用户主动中断：不是失败，不该弹「解析失败」也不该走 sticky 降级。 */
function isAbortError(e: unknown): boolean {
  const name = (e as { name?: unknown })?.name
  if (name === 'AbortError' || name === 'APIUserAbortError') return true
  return (e as { constructor?: { name?: string } })?.constructor?.name === 'APIUserAbortError'
}

/** 服务端 reason → ParseOutcome。未知值 fail-closed 到 parse_failed（中止本轮而非剥图续跑）。 */
function outcomeFromReason(reason: string): ParseOutcome {
  return reason === 'not_configured' ? 'not_configured' : 'parse_failed'
}

/**
 * 发一批图的解析请求。成功返回 `{ text }`，否则返回具体失败原因。
 *
 * ⚠️ 判定顺序是「成功优先、失败才查槽」，两个方向都不能反：
 * - 不能只看文本非空就当成功：内核把 API 错误 yield 成 assistant 消息而非抛出，
 *   `"API Error: 422 {...}"` 也是非空文本，会被当图片描述拼进上下文。`isApiErrorMessage`
 *   是内核对「这条是错误消息」的权威标志。
 * - 也不能先查槽：请求内部可能重试（流中失败会回落重发），首次尝试写进槽的错误在重试成功后
 *   已经作废，先查槽会把一次成功的解析误判成失败。
 */
async function parseBatch(
  images: readonly unknown[],
  userText: string,
  startIndex: number,
  opts: ParseOpts,
): Promise<{ text: string } | ParseOutcome> {
  if (opts.signal.aborted) return 'aborted'
  const query = opts.deps?.query ?? queryModelWithoutStreaming
  const timeoutMs = opts.deps?.timeoutMs
    ?? resolveParseTimeoutMs(process.env.LOOM_MULTIMODAL_PARSE_TIMEOUT_MS)

  const parseMessage = createUserMessage({
    content: [
      { type: 'text', text: buildParseInstruction(images.length, userText, startIndex, opts.focus) },
      ...images,
    ] as never,
  })

  // 超时与用户中断必须能区分：超时是失败（parse_failed），中断不是。所以用两个独立的 signal
  // 合并出去，事后按「哪个 aborted」归因，而不是从一个合并信号反推。
  const timeoutCtl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  if (timeoutMs <= 0) timeoutCtl.abort()
  else timer = setTimeout(() => timeoutCtl.abort(), timeoutMs)

  try {
    return await runInParseRequest<{ text: string } | ParseOutcome>(async () => {
      let result: unknown
      try {
        result = await query({
          messages: [parseMessage],
          systemPrompt: asSystemPrompt([]),
          thinkingConfig: { type: 'disabled' },
          tools: [],
          signal: AbortSignal.any([opts.signal, timeoutCtl.signal]),
          options: {
            model: opts.model,
            maxOutputTokensOverride: MULTIMODAL_PARSE_MAX_TOKENS,
            temperatureOverride: 0,
            enablePromptCaching: false,
            isNonInteractiveSession: true,
            // 仅用于可观测（日志 / 计量里能把解析请求与主请求分开）。出站门控的豁免**不**走
            // 它——走 isInParseRequest()，因为门控还挂在 tunnelFetch 总闸上，那里拿不到 query
            // 层参数。见 outboundGuard 的模块注释。
            querySource: 'multimodal_parse',
            agents: [],
            hasAppendSystemPrompt: false,
            mcpTools: [],
            async getToolPermissionContext() {
              return getEmptyToolPermissionContext()
            },
          },
        } as never)
      } catch (e) {
        // 抛出来的路径：先分中断（用户 vs 超时），其余看槽里有没有服务端 reason
        if (isAbortError(e)) {
          if (opts.signal.aborted) return 'aborted'
          if (timeoutCtl.signal.aborted) return 'parse_failed'
          return 'aborted'
        }
        const rec = takeMultimodalError()
        return rec ? outcomeFromReason(rec.reason) : 'parse_failed'
      }

      if (opts.signal.aborted) return 'aborted'
      const isApiError = (result as { isApiErrorMessage?: boolean })?.isApiErrorMessage === true
      if (!isApiError) {
        const blocks = (result as { message?: { content?: unknown } })?.message?.content
        const text = Array.isArray(blocks) ? extractTextContent(blocks as never).trim() : ''
        if (text) {
          takeMultimodalError() // 丢弃重试期间的中间错误：本次请求最终是成功的
          return { text }
        }
        // 空文本按失败：静默拼一段空描述 = 模型「看不见图却以为看见了」，比报错更糟
      }
      const rec = takeMultimodalError()
      return rec ? outcomeFromReason(rec.reason) : 'parse_failed'
    })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 本条消息的文本用于解析关注点与成功缓存键。 */
function userTextOf(message: unknown): string {
  const content = (message as { message?: { content?: unknown } })?.message?.content
  return Array.isArray(content) ? extractTextContent(content as never, '\n') : ''
}

/** 先记录来源，再替换媒体；结果属于会话，缓存仅负责避免重复计算。 */
function finishImageContext(
  message: unknown,
  status: ImageContextSdkEvent['status'],
  text: string,
  replacement: string,
  errorCode?: string,
): void {
  const m = message as { type?: string; uuid?: string; toolUseId?: string; message?: { content?: unknown; is_error?: boolean }; imageContext?: unknown }
  if (!messageHasRawImages(m)) return
  if (m.type === 'user') preserveImageResubmitContent(m as UserMessage)
  const context = { version: 1, status, text, ...(errorCode ? { errorCode } : {}) }
  m.imageContext = context
  if (typeof m.uuid === 'string' && m.uuid !== '') {
    enqueueSdkEvent({
      type: 'system', subtype: 'image_context', sourceMessageId: m.uuid,
      status, text, ...(errorCode ? { errorCode } : {}),
      ...(m.toolUseId ? { toolUseId: m.toolUseId } : {}),
    })
  }
  if (status !== 'parsed' && m.toolUseId && m.message) m.message.is_error = true
  replaceRawImagesInPlace(m, replacement)
}

/** 工具结果各自解析，防止并行工具的图片描述被复制到其它工具结果。 */
function imageTargets(message: unknown): unknown[] {
  const m = message as { uuid?: string; message?: { content?: unknown } }
  const content = m.message?.content
  if (!Array.isArray(content)) return []
  const targets: unknown[] = content
    .filter(block => isToolResultBlock(block) && contentHasBlock(block.content, isMediaBlock))
    .map(block => ({ uuid: m.uuid, toolUseId: block.tool_use_id, message: block }))
  // 工具先处理，顶层附件随后处理；此时嵌套媒体已被消费，不会被重复收集。
  if (content.some(isMediaBlock)) targets.push(m)
  return targets
}

/** 恢复旧历史只允许读取已有成功缓存，不把旧附件重新变成本轮的解析任务。 */
export function restoreImagesForContext(message: unknown): void {
  if ((message as { type?: string }).type === 'user') preserveImageResubmitContent(message as UserMessage)
  const context = (message as { imageContext?: { status?: string; text?: string } }).imageContext
  if (context) {
    replaceRawImagesInPlace(message, context.status === 'parsed' && typeof context.text === 'string' ? context.text : '')
    return
  }
  for (const target of imageTargets(message)) restoreImageTarget(target)
}

function restoreImageTarget(message: unknown): void {
  const images = collectRawImages(message)
  if (images.length === 0) return
  const texts: string[] = []
  for (let i = 0; i < images.length; i += PARSE_BATCH_SIZE) {
    const refs = images.slice(i, i + PARSE_BATCH_SIZE).map(refOfBlock)
    const text = refs.every((ref): ref is string => ref !== null)
      ? readParseCache(refs, userTextOf(message))
      : null
    if (text === null) {
      finishImageContext(message, 'failed', '', '[历史图片没有可恢复的解析结果；如需查看，请重新附上图片。]', 'history_image_unresolved')
      return
    }
    texts.push(text)
  }
  const description = `[图片解析结果|共 ${images.length} 张]（原图已解析为下文，不再随请求发送）\n${texts.join('\n')}`
  finishImageContext(message, 'parsed', description, description)
}

export async function parseAndSpliceImages(message: unknown, opts: ParseOpts): Promise<ParseOutcome> {
  for (const target of imageTargets(message)) {
    const result = await parseImageTarget(target, opts)
    if (result !== 'ok') return result
  }
  return 'ok'
}

async function parseImageTarget(message: unknown, opts: ParseOpts): Promise<ParseOutcome> {
  const images = collectRawImages(message)
  if (images.length === 0) return 'ok'

  const userText = userTextOf(message)

  // 缓存键里的关注点：默认取本轮消息文本。
  //
  // ⚠️ 不能只用 refs 当键：`buildParseInstruction` 把用户原话当关注点参考，同一张图配不同问题
  // 应当得到不同侧重的描述。只按 refs 缓存的话，「把历史里那张图重新附上、换个问题再问」会命中
  // 第一次那条通用描述 —— 模型拿到的还是它已经有的那段文字，这个入口就成了 no-op。
  //
  // 恢复零请求仍然成立：恢复时消息文本与首次逐字相同（宿主原样持久化 content 并 seed 回来），
  // 键照样命中。代价只是「同一张图配不同问法」各解析一次 —— 那本来就该是两条不同的描述。
  const focus = opts.focus ?? userText

  const texts: string[] = []
  for (let i = 0; i < images.length; i += PARSE_BATCH_SIZE) {
    const batch = images.slice(i, i + PARSE_BATCH_SIZE)

    // 缓存查在发请求之前。会话恢复是主要受益场景：历史图的描述直接从盘上取，零额外请求。
    // 任一张图拿不到 ref（非 base64 source）就整批放弃缓存 —— 宁可重解析，也不要用一个
    // 不完整的键去命中别批的描述。
    const refs = batch.map(refOfBlock)
    const cacheable = refs.every((r): r is string => r !== null)
    if (cacheable) {
      const hit = readParseCache(refs as string[], focus)
      if (hit !== null) {
        texts.push(hit)
        continue
      }
    }

    const r = await parseBatch(batch, userText, i, opts)
    if (typeof r === 'string') return r // 任一批失败即整条失败，原消息保持不动
    texts.push(r.text)
    if (cacheable) writeParseCache(refs as string[], r.text, focus)
  }

  const header = `[图片解析结果|共 ${images.length} 张]（原图已解析为下文，不再随请求发送）`
  const description = `${header}\n${texts.join('\n')}`
  finishImageContext(message, 'parsed', description, description)
  return 'ok'
}

/** 把所有仍带 raw 图的消息剥成占位（降级路径复用）。 */
function stripAllToPlaceholder(messages: readonly unknown[]): void {
  for (const m of messages) {
    finishImageContext(m, 'failed', '', STRIP_PLACEHOLDER_TEXT, 'not_configured')
  }
}

/**
 * 出站前的图片编排入口。挂在 `query.ts` 的 `queryLoop` 循环体内、重试循环之外。
 *
 * 用户附件失败中止当前请求，同时消费待处理媒体，后续纯文本不会自动重试旧图。
 * 工具图片失败保留调用配对，以失败结果交回主模型。重新附上图片属于新的解析尝试。
 */
export async function prepareImagesForOutbound(
  messages: readonly unknown[],
  opts: ParseOpts,
): Promise<{ abortTurn: boolean }> {
  const withImages = messages.flatMap(imageTargets)
  if (withImages.length === 0) return { abortTurn: false }

  // 判定前确保能力已解析：门控是同步读数，早于 tunnelFetch 的 available()，不等就恒读 unknown。
  await ensureMultimodalCapabilityProbed(opts.signal)

  if (opts.signal.aborted) {
    for (const pending of withImages) finishImageContext(pending, 'cancelled', '', '[图片解析已取消]', 'aborted')
    return { abortTurn: false }
  }

  const support = effectiveMultimodalSupport(opts.model)

  // unknown：图原样随主请求出站（= 单阶段行为）。这条同时是退路 `LOOM_MULTIMODAL_GATE=0` 的
  // 实现方式——该 env 让 effectiveMultimodalSupport() 恒回 unknown。把 unknown 也走两阶段会
  // 堵死退路，别改。
  if (support === 'unknown') return { abortTurn: false }

  // spec 2026-11-09 §4.1 & §5.2：当前模型路由处于 direct_base 策略态时，含 raw image 块的目标跳过
  // 阶段一图片解析、保持原位出站，由主请求携带 `_meta.purpose = "base_model_first"` 首次尝试基座模型。
  // 仅含非图片媒体（如 document/PDF）的目标不走 direct_base，继续按辅助多模态模型能力处理。
  const directBase = shouldAttemptDirectBaseModel(opts.model)
  const targetsToProcess = directBase
    ? withImages.filter((m) => !messageHasRawImageBlocks(m))
    : withImages
  if (targetsToProcess.length === 0) {
    return { abortTurn: false }
  }

  const targetSupport = directBase ? auxiliaryMultimodalSupport() : support
  if (targetSupport === 'unknown') return { abortTurn: false }
  if (targetSupport === 'unsupported') {
    stripAllToPlaceholder(targetsToProcess)
    notifyMultimodalOnce(multimodalNotConfiguredNotice())
    return { abortTurn: false }
  }

  for (const m of targetsToProcess) {
    const r = await parseImageTarget(m, opts)
    if (r === 'ok') continue
    if (r === 'aborted') {
      // 取消只结束本次请求；原图仍由宿主保留，不能留下下一轮自动重试的任务。
      for (const pending of withImages) {
        finishImageContext(pending, 'cancelled', '', '[图片解析已取消；如需查看，请重新附上图片。]', 'aborted')
      }
      return { abortTurn: false }
    }
    if (r === 'not_configured') {
      // 广告与实际漂移：以实际为准，本会话起 UI 也开始拦截附图
      demoteMultimodalUnsupported()
      stripAllToPlaceholder(withImages)
      notifyMultimodalOnce(multimodalNotConfiguredNotice())
      return { abortTurn: false }
    }
    const hasUserAttachment = !(m as { toolUseId?: string }).toolUseId
    finishImageContext(m, 'failed', '', PARSE_FAILED_PLACEHOLDER_TEXT, 'parse_failed')
    if (!hasUserAttachment) continue
    // 本轮其它未解析附件也不能遗留到下一条纯文本请求中。
    for (const pending of withImages) finishImageContext(pending, 'cancelled', '', PARSE_FAILED_PLACEHOLDER_TEXT, 'turn_aborted')
    notifyMultimodalOnce(multimodalParseFailedNotice())
    return { abortTurn: true }
  }
  return { abortTurn: false }
}
