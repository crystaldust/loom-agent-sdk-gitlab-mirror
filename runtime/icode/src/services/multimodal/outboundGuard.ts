import { logError } from '../../sessionLogger.js'
import { multimodalNotConfiguredNotice } from '../api/errorNotice.js'
import {
  auxiliaryMultimodalSupport,
  effectiveMultimodalSupport,
  shouldAttemptDirectBaseModel,
} from './capability.js'
import {
  messageHasNonImageMedia,
  messageHasRawImages,
  messageParamHasNonImageMedia,
  messageParamHasRawImages,
  STRIP_PLACEHOLDER_TEXT,
  UNORCHESTRATED_PLACEHOLDER_TEXT,
  withImagesReplaced,
  withNonImageMediaReplaced,
  withParamImagesReplaced,
  withParamNonImageMediaReplaced,
} from './imageOps.js'
import { notifyMultimodalOnce } from './notices.js'
import { isInBaseModelFirstRequest, isInParseRequest } from './parseRequestContext.js'

/**
 * 出站前的图片整备（spec 2026-08-04-multimodal-client-orchestration §6.4）。
 *
 * 挂在 `queryModel` 的出站消息规整流水线里（`stripExcessMediaItems` 隔壁）—— 那是所有主链路
 * 出站请求的**单一收口**：主循环、compact、microcompact、子代理、标题生成全都经过它。
 * 早期版本挂在 `queryModelWithoutStreaming` / `queryModelWithStreaming` 两个上层 wrapper 上，
 * 既漏掉了 compact（它在门控之前就把含图 messages 发出去了），也要求今后每个新的
 * `queryModelXxx` 变体都有人记得补一行 —— 没有任何 gate 守得住这种记忆。
 *
 * 纯函数：返回新数组，绝不改写调用方持有的消息对象（它们与 session.mutableMessages 同引用，
 * 就地剥图会永久销毁用户原图）。
 *
 * 两条语义，按能力三态分：
 *
 * - **unsupported** → 剥成占位并提示一次（服务端未配多模态，图发过去只会 400 或被静默丢弃）。
 * - **supported** → 也剥成占位，但**不**提示用户，改为记一条 error 级 cli_event（spec §4.6）。
 *   正常情况下编排器已在 queryLoop 里把图换成解析文本，这里一张都不该见到；放行的代价不是
 *   "模型多看一张图"，而是服务端 `has_image` 命中、整个请求被静默换成多模态模型。fail-closed
 *   方向是"宁可让模型看不到图，也不让整个请求被静默换成多模态模型"。两条已知会走到的路径：
 *   `countTokensViaHaikuFallback`（/context 必经）直调 SDK、不经 queryLoop，恢复一个多图老会话
 *   后立刻按 /context 就命中（那一份只是拿去数 token，剥图不影响任何用户可见结果）；以及用户在
 *   阶段一解析中途按停止 —— 编排器按约定原样返回，raw 图留到这里，那一轮随后由 abort 收尾。
 * - **unknown** → 原样出站（= 服务端单阶段透传的行为）。这条同时是退路
 *   `LOOM_MULTIMODAL_GATE=0` 的落点，别把它一起收紧，那会堵死退路。
 *
 * ⚠️ **阶段一解析请求豁免本门控**（spec 2026-08-05 §4.6）。它的全部意义就是把图发给多模态
 * 模型，被门控剥掉就等于两阶段整体失效。收紧 supported 分支后这条豁免从"恰好不需要"变成
 * **必需**——删掉它，每一次阶段一请求都会被自己的门控剥空。
 *
 * 豁免判据用 `isInParseRequest()`（ALS）而不是 `options.querySource`：本模块的 ToParams 版还挂在
 * `tunnelFetch` 的**总闸**上（所有经隧道出网请求的唯一收口），那里手里只有 HTTP body，拿不到
 * 任何 query 层参数。ALS 在整条 await 链上贯通，两个调用点用同一个判据。
 *
 * ⚠️ 也**不**对"会话恢复带进来的历史图"做特例占位：两阶段下它们与普通图走同一条路（解析成
 * 文本），Phase 3 之后宿主更是直接 seed 文本、图根本不会进来。
 */
export function applyMultimodalImagePolicy<T>(messages: readonly T[]): T[] {
  if (isInParseRequest()) return messages as T[]
  // spec 2026-11-09 §4.2 & §5.2：direct_base 首次尝试作用域内放行 image 块（含顶层 user 与 tool_result），
  // 但对 document（PDF）等其它非图片媒体块仍保持现有门控策略，且其能力读数按辅助多模态模型（auxiliaryMultimodalSupport）判定。
  const baseFirst = isInBaseModelFirstRequest()
  const support = baseFirst ? auxiliaryMultimodalSupport() : effectiveMultimodalSupport()
  if (support === 'unknown') return messages as T[]

  const hasTargetMedia = baseFirst ? messageHasNonImageMedia : messageHasRawImages
  const replaceTargetMedia = baseFirst ? withNonImageMediaReplaced : withImagesReplaced

  // 先只扫、不分配。常见路径（supported 且编排器已把图换成文本，或 direct_base 仅含图片）在这里就返回原引用：
  // 每次 queryModel 调用 —— 主循环每一轮、每个子代理、compact、microcompact、标题生成 ——
  // 都对整个会话历史做一次 O(消息×块) 的深度 2 扫描，再分配一个同长度数组原样丢掉是纯浪费。
  if (!messages.some(hasTargetMedia)) return messages as T[]

  const unsupported = support === 'unsupported'
  if (unsupported) {
    // 通知只在真的剥掉了图时发；跨调用的去重（每 turn 一次）由 notices 模块负责
    notifyMultimodalOnce(multimodalNotConfiguredNotice())
  } else if (!baseFirst && !shouldAttemptDirectBaseModel()) {
    // supported 下走到这里几乎总是"编排器漏了这条路径"。不打扰用户（这是实现缺陷，不是他能
    // 处置的），但必须留下可查的痕迹。日志副作用一律不上控制流。
    // 注：direct_base 会话中历史消息有意保留原图，旁路非 baseFirst 调用在此正常剥离历史原图，不属编排遗漏。
    logRawImagesStrippedAtOutbound('queryModel')
  }
  const text = unsupported ? STRIP_PLACEHOLDER_TEXT : UNORCHESTRATED_PLACEHOLDER_TEXT
  return messages.map((m) => (hasTargetMedia(m) ? replaceTargetMedia(m, text) : m))
}

/**
 * supported 下 raw 图走到出站口的唯一记录点。fail-safe：日志绝不上控制流。
 *
 * 事件名只陈述**发生了什么**，不断言"这是 bug"：有一条良性来源 —— 用户在阶段一解析中途按了
 * 停止，编排器按约定「不通知、不降级、不改消息」原样返回，raw 图就会留到出站口（那一轮随后
 * 由 abort 收尾）。除此之外走到这里就说明编排器漏了一条出站路径，该去查 queryLoop 的挂点。
 */
function logRawImagesStrippedAtOutbound(site: string): void {
  try {
    logError('multimodal_raw_images_stripped_at_outbound', { site })
  } catch {
    /* ignore */
  }
}

/**
 * 同一策略的 SDK MessageParam 版（`{role, content}` 形状）。
 *
 * `sideQuery` 直接调 `client.beta.messages.create`，不经 queryModel 流水线 —— 它是第三条
 * 出站路径。今天它的消费方（yoloClassifier / agenticSessionSearch / findRelevantMemories）
 * 都不传图，但它同样经 wrapFetchWithLlmTunnel 出网：任何人把 tool_result 上下文塞进分类器，
 * 就会在能力 unsupported 的 ADE 上静默泄漏 raw 图，且没有任何 gate 拦得住。
 *
 * 三态语义与上面那份逐条一致（含 supported 收紧），只是消息形状不同。
 */
export function applyMultimodalImagePolicyToParams<T>(params: readonly T[]): T[] {
  if (isInParseRequest()) return params as T[]
  const baseFirst = isInBaseModelFirstRequest()
  const support = baseFirst ? auxiliaryMultimodalSupport() : effectiveMultimodalSupport()
  if (support === 'unknown') return params as T[]
  const hasTargetMedia = baseFirst ? messageParamHasNonImageMedia : messageParamHasRawImages
  const replaceTargetMedia = baseFirst ? withParamNonImageMediaReplaced : withParamImagesReplaced
  if (!params.some(hasTargetMedia)) return params as T[]

  const unsupported = support === 'unsupported'
  if (unsupported) notifyMultimodalOnce(multimodalNotConfiguredNotice())
  else if (!baseFirst && !shouldAttemptDirectBaseModel()) logRawImagesStrippedAtOutbound('tunnelFetch')
  const text = unsupported ? STRIP_PLACEHOLDER_TEXT : UNORCHESTRATED_PLACEHOLDER_TEXT
  return params.map((p) => (hasTargetMedia(p) ? replaceTargetMedia(p, text) : p))
}
