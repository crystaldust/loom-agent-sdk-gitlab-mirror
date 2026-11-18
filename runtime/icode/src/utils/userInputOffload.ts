/**
 * 超大用户输入的阈值判定与正文改写。
 *
 * 设计文档：docs/specs/2026-08-07-oversized-user-input-offload-design.md
 * （本文件与 threshold 测试里提到的「spec 错误路径表」「spec 里那条限定」都指它）
 *
 * 判定用双阈值取更严者：
 *  - 绝对阈值兜底。相对阈值依赖「已用 token」，而 LBS / openai-compatible 代理
 *    常常不返回 usage.input_tokens，此时 tokenCountWithEstimation 走完整 messages
 *    估算、偏差更大，绝对阈值是那种通道下唯一可靠的闸。
 *  - 相对阈值是本方案相对客户端方案的核心价值：客户端拿不到窗口余量，只能盲拍。
 */

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { randomUUID } from 'crypto'
import {
  BYTES_PER_TOKEN,
  NON_TEXT_BLOCK_TOKEN_ESTIMATE,
  USER_INPUT_OFFLOAD_BUDGET_RATIO,
  USER_INPUT_OFFLOAD_BYTES,
} from '../constants/toolLimits.js'
import { getEffectiveContextWindowSize } from '../services/compact/autoCompact.js'
import { roughTokenCountEstimationForFileType } from '../services/tokenEstimation.js'
import { getDefaultFileReadingLimits } from '../tools/FileReadTool/limits.js'
import type { Message } from '../types/message.js'
import type { PastedContent } from '../types/textInputTypes.js'
import { isValidImagePaste } from '../types/textInputTypes.js'
import { currentThreadId } from '../bootstrap/threadContext.js'
import { logError } from './log.js'
import { windowsPathToPosixPath } from './windowsPaths.js'
import { tokenCountWithEstimation } from './tokens.js'
import {
  generatePreview,
  PERSISTED_OUTPUT_CLOSING_TAG,
  PERSISTED_OUTPUT_TAG,
  PREVIEW_SIZE_BYTES,
} from './toolResultStorage.js'
import {
  getUserInputPath,
  persistUserInput,
  userInputContentKey,
} from './userInputStorage.js'

export interface OffloadDecision {
  offload: boolean
  reason: 'absolute' | 'relative' | null
}

interface OffloadScopeState {
  activeTasks: Set<Promise<void>>
  deferredFailures: Error[]
  generation: number
}

const offloadScopes = new Map<string, OffloadScopeState>()

function resolveOffloadScopeKey(threadId?: string): string {
  return threadId ?? currentThreadId() ?? '__global__'
}

function getOffloadScope(scopeKey: string): OffloadScopeState {
  let scope = offloadScopes.get(scopeKey)
  if (!scope) {
    scope = { activeTasks: new Set(), deferredFailures: [], generation: 0 }
    offloadScopes.set(scopeKey, scope)
  }
  return scope
}

export function resetPendingUserInputOffloads(threadId?: string): void {
  const scopeKey = resolveOffloadScopeKey(threadId)
  const scope = offloadScopes.get(scopeKey)
  if (!scope) return
  scope.generation += 1
  scope.deferredFailures.length = 0
}

export async function flushPendingUserInputOffloads(
  threadId?: string,
  options?: { ignoreErrors?: boolean; deleteScope?: boolean },
): Promise<void> {
  const scopeKey = resolveOffloadScopeKey(threadId)
  const scope = offloadScopes.get(scopeKey)
  if (!scope) return
  while (scope.activeTasks.size > 0) {
    await Promise.all([...scope.activeTasks])
  }
  const first = scope.deferredFailures[0]
  scope.deferredFailures.length = 0
  if (options?.deleteScope && scope.activeTasks.size === 0) {
    offloadScopes.delete(scopeKey)
  }
  if (!options?.ignoreErrors && first) {
    throw first
  }
}

/**
 * 估算一段文本的 token 数。
 *
 * **必须按 UTF-8 字节数算，不能按 content.length。** BYTES_PER_TOKEN(=4) 是字节
 * 口径（常量名即是），而 String.length 是 UTF-16 code unit 数：ASCII 下两者相等，
 * 中文下字符数只有字节数的 1/3，直接除会低估 3-4 倍。Loom 是中文产品，粘中文
 * 文档/配置是核心场景——用字符数会让相对阈值在那个场景下大范围失效（120k 窗口、
 * 已用 90k 时，一条 40,000 中文字符的消息实际约 40k token，按字符估只有 10k，
 * 判定放行后直接超限）。
 */
function estimateTokens(content: string): number {
  return Buffer.byteLength(content, 'utf8') / BYTES_PER_TOKEN
}

export function shouldOffloadUserInput(
  content: string,
  model: string,
  messages: readonly Message[],
  /**
   * 本轮同一条消息里非文本块（图片等）的估算 token。它们同样吃输入预算，
   * 判定必须计入，否则「带 6 张图 + 3 万字符」这类消息会被判成只有 3 万字符的成本。
   */
  additionalTokens = 0,
  /**
   * 只用绝对阈值判，跳过相对阈值。
   *
   * 相对阈值问的是「**这一条**会不会吃掉剩余窗口的 40%」，隐含前提是「有一个正在进行
   * 的 turn，剩余窗口是给它的」。历史重放（seedInitialMessages）不满足这个前提：那一批
   * 消息是一次性灌进来的，`remaining` 随着灌入逐条缩小，于是灌到后面每条几 KB 的普通
   * 历史都会被判成「超预算」——replacement 只省几十字节，却给一条**早已答完的历史消息**
   * 挂上「你只看到开头，必须先 Read 再回答」这种祈使句；resume 一个长会话时模型会一次
   * 收到几十条。绝对阈值不依赖那个前提，而事故形态（单条 20 万字符）本来就由它兜。
   */
  absoluteThresholdOnly = false,
): OffloadDecision {
  // 绝对阈值按 **UTF-8 字节** 判，不按字符数。
  //
  // 它的职责（见文件头）是「估算失灵时唯一可靠的那道闸」，而它要兜的成本是 token，
  // token 成本随字节走不随字符走：50,000 ASCII 字符 = 50,000 字节 ≈ 12,500 token，
  // 而 50,000 中文字符 = 150,000 字节 ≈ 37,500 token——按字符判等于对中文放宽 3 倍，
  // 恰好在 Loom 的核心场景（粘中文文档/配置）上最松。改按字节后 ASCII 的触发点分毫
  // 不变（长度即字节数），中文在约 16,667 字符处触发，两者 token 成本一致。
  //
  if (Buffer.byteLength(content, 'utf8') >= USER_INPUT_OFFLOAD_BYTES) {
    return { offload: true, reason: 'absolute' }
  }

  if (absoluteThresholdOnly) return { offload: false, reason: null }

  const window = getEffectiveContextWindowSize(model)
  if (window <= 0) {
    // 窗口配置不自洽，只保留绝对阈值判定
    return { offload: false, reason: null }
  }

  // 不等式两边现在同一口径（都按 UTF-8 字节）。
  //
  // 曾经不是：左边 estimateTokens 按字节，右边的 used 走 tokenCountWithEstimation，
  // 在代理不返回 usage.input_tokens 时（LBS / openai-compatible，正是本功能要救的那
  // 条通道）回落 roughTokenCountEstimationForMessages → roughTokenCountEstimation，
  // 而后者当时是 `content.length / bytesPerToken`——拿字符数除以一个名为
  // BYTES_PER_TOKEN 的常量。中文历史下 used 低估约 3 倍、remaining 虚高，相对阈值
  // 偏松。根因已在 tokenEstimation.ts 治掉（改成字节口径；ASCII 结果不变，故
  // autocompact / ContextMeter 等消费方对英文内容零行为变化）。
  const used = tokenCountWithEstimation(messages as Message[])
  const remaining = Math.max(0, window - used)
  const estimatedTokens = estimateTokens(content) + additionalTokens
  if (estimatedTokens > remaining * USER_INPUT_OFFLOAD_BUDGET_RATIO) {
    return { offload: true, reason: 'relative' }
  }

  return { offload: false, reason: null }
}

/**
 * 这段内容里最长的那一行，Read 是否根本取不回来。
 *
 * `readFileInRange` 的最小切片单位是**行**——超长单行要么整条返回要么抛错，没有
 * 字符级截断（`truncateOnByteLimit` 未传，且上游 #21841 试过截断后 revert 了，见
 * limits.ts 头注释）。于是只要某一行过不了 token 闸，无论 offset / limit 怎么组合
 * 都取不回来：offset 指到它必抛 MaxFileReadTokenExceededError。（越过它去读后面的行
 * 本身是可以的——长行夹在中间时 offset 指向它之后仍能正常返回——但那样恰恰读不到
 * 这条最长行的内容，全文仍然拿不全。）
 *
 * **复刻 FileReadTool 的同一个谓词，不派生阈值常量。** 前一版算的是
 * `DEFAULT_MAX_OUTPUT_TOKENS × bytesPerTokenForFileType('txt')` = 100,000，注释还
 * 声称「maxTokens 可被 env 与 growthbook 调高」——那是假的：`DEFAULT_MAX_OUTPUT_TOKENS`
 * 恰恰是 `getDefaultFileReadingLimits()` 三档优先级（env > GrowthBook > DEFAULT）里
 * **最低**那一档的兜底值。把 maxTokens 调**低**（env 只校验 > 0，GrowthBook 更是远程
 * 改配置即可）时，Read 实际会拒的行仍被判成「读得回来」，于是照发「用 offset/limit
 * 分页」——正好是这个分支要消灭的重试循环，只是换了个阈值。派生常量还顺带引入了
 * Math.round 的差一（真实边界是 100,002 而非 100,001）。改成在调用点算同一个表达式，
 * 两类偏差一次消掉。
 *
 * 落盘恒写 `.txt`（userInputStorage.getUserInputPath），故 ext 固定传 'txt'。
 * countTokensWithAPI 在 Loom 被 LOOM PATCH 恒返回 null（tokenEstimation.ts），所以
 * FileReadTool 那侧实际生效的就是 roughTokenCountEstimationForFileType。
 */
function readCannotReturnLongestLine(content: string): boolean {
  const longest = longestLine(content)
  return (
    roughTokenCountEstimationForFileType(longest, 'txt') >
    getDefaultFileReadingLimits().maxTokens
  )
}

/**
 * 最长的那一行本身（不含行尾）。
 *
 * 两处必须与 `readFileInRangeFast` 对齐，否则判据比真实边界差一格：
 *  - 剥掉 CRLF 的 `\r`（`readFileInRange.ts` 的 fast path 读出来的行不含它）
 *  - 剥掉文件开头的 BOM（同上，`raw.charCodeAt(0) === 0xfeff` 时 slice 掉）。
 *    实测 `'﻿' + 'a'.repeat(100_001)`：不剥 BOM 时判据说「Read 取不回来」，
 *    而真实 Read 成功返回 100,001 字符——误报，把模型推到没必要的 Bash 路径。
 */
function longestLine(content: string): string {
  // 与 readFileInRangeFast 同款：只看第 0 个 code unit
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1)
  let longest = ''
  let lineStart = 0
  for (let i = 0; i <= content.length; i++) {
    if (i === content.length || content[i] === '\n') {
      let end = i
      if (end > lineStart && content[end - 1] === '\r') end--
      if (end - lineStart > longest.length) longest = content.slice(lineStart, end)
      lineStart = i + 1
    }
  }
  return longest
}

/**
 * 构造替换后的正文：头部预览 + 引用块。
 *
 * 指令比 tool result 版本更强硬，因为这里改写的是「用户说的话」——模型很容易把
 * 预览当成完整提问直接回答，而不去读文件（典型失败：用户粘 20 万字符配置问
 * 「有什么问题」，模型只看了开头的 nodes 就答，没看到 edges）。
 */
export function buildOffloadedUserInputContent(
  content: string,
  filepath: string,
): string {
  const { preview, hasMore } = generatePreview(content, PREVIEW_SIZE_BYTES)
  const header =
    `${preview}\n\n` +
    `${PERSISTED_OUTPUT_TAG}\n` +
    `The user's message was too large to include inline (${content.length.toLocaleString()} characters). `

  // hasMore === false 意味着 preview 已经是全文。此时不能再声称「这只是开头，必须
  // 去读文件」——那是在对模型撒谎，且会和「没读全必须声明」的要求自相矛盾。
  //
  // ⚠️ 这条分支的产物**现在到不了模型**：hasMore === false ⟺ 全文不超过
  // PREVIEW_SIZE_BYTES 字节（generatePreview 的判据），而那种内容必被
  // offloadOversizedUserInput 的净收益守卫原样放行（replacement = 全文 + 引用块 >
  // 原文）。实测 8 种字符集 × 长度 0-1200 扫描，命中 !hasMore 的 6,017 条输入里
  // 守卫放行数为 0。保留它是因为本函数是导出的、被直接测试，且守卫内部要靠它算
  // 体积；别据此以为运行时有一条「短内容也 offload」的活路径。
  if (!hasMore) {
    return (
      header +
      `The complete content is shown in full above and has also been saved to ${filepath} for reference.\n` +
      `${PERSISTED_OUTPUT_CLOSING_TAG}`
    )
  }

  // 超长单行的内容（压缩 JSON、base64、单行 CSV、从 PDF 整段复制的文本）Read 取不
  // 回来——见 readCannotReturnLongestLine。此时不能照发「用 offset/limit 分页」那句：
  // 模型会反复重试直到 maxTurns，而每次失败的报错文案恰恰又建议它 offset/limit。
  // Bash 里用的路径必须单独构造，不能直接插原生 filepath：
  //  - 路径含空格（macOS 的 ~/Library/Application Support、Windows 的 Program Files）
  //    不加引号会被 shell 拆成两个参数，命令直接失败
  //  - Windows 的 `C:\Users\...` 在 Git Bash（内核 spawn shell 的实际形态）里不可用，
  //    要转成 `/c/Users/...`
  // 这条是超长单行内容**唯一**的恢复路径，坏了就等于没有兜底。
  const shellPath = `'${windowsPathToPosixPath(filepath).replace(/'/g, `'\\''`)}'`
  const readInstruction =
    readCannotReturnLongestLine(content)
      ? `The complete content has been saved to ${filepath}.\n` +
        `What you see above is only the beginning of it — NOT the full message.\n` +
        `WARNING: this content has a single line of ${longestLine(content).length.toLocaleString()} characters. ` +
        `The Read tool cannot return it — it slices by line, so no offset/limit combination can ` +
        `give you that line: any range covering it exceeds the output token limit, and any range ` +
        `that skips it misses the content. Do not retry Read with different offsets.\n` +
        `Read it with Bash byte ranges instead, e.g. \`head -c 40000 ${shellPath}\` then ` +
        `\`tail -c +40001 ${shellPath} | head -c 40000\`, repeating until you reach the end. ` +
        `These cut on byte boundaries, so a multi-byte character may be split at each chunk ` +
        `edge and show up as a replacement character — ignore those, and do not treat them as ` +
        `content. If you need the text byte-exact, overlap the ranges by a few bytes.\n`
      : `The complete content has been saved to ${filepath}.\n` +
        `What you see above is only the beginning of it — NOT the full message.\n` +
        `You MUST read ${filepath} with the Read tool (use offset and limit to page through it) ` +
        `before answering.\n`

  return (
    header +
    readInstruction +
    `Do not answer based on the preview alone. ` +
    `Before producing any summary, analysis, or answer, explicitly state what portion of the file you have read. ` +
    `If you did not read all of it, you MUST say so.\n` +
    `${PERSISTED_OUTPUT_CLOSING_TAG}`
  )
}

/**
 * 落盘失败时的降级正文：截断 + 明确告知内容已丢失且无法找回。
 *
 * 这里不能 fail-open 原样放行（等于重演事故），也不能中断会话。截断是 spec 里
 * 「落盘成功才是零丢失」那条限定的兑现处。
 */
function buildTruncatedFallbackContent(content: string): string {
  const { preview } = generatePreview(content, PREVIEW_SIZE_BYTES)
  return (
    `${preview}\n\n` +
    `${PERSISTED_OUTPUT_TAG}\n` +
    `The user's message was ${content.length.toLocaleString()} characters and could not be saved to disk, ` +
    `so it has been truncated to the preview above. The rest is unrecoverable.\n` +
    `Tell the user their message was too large to process in full and ask them to send the ` +
    `relevant part, or save it to a file and reference it by path.\n` +
    `${PERSISTED_OUTPUT_CLOSING_TAG}`
  )
}

/**
 * 落盘写入的上限耗时。超时按落盘失败处理（降级为截断）。
 *
 * 这个 await 排在拦截点的任何 yield 之前：磁盘满、NFS 挂载卡死、杀毒软件扫描大
 * 文件时 writeFile 会挂住，整个 turn 在第一个事件都还没发出的状态下无响应。正常
 * 写 200KB 是毫秒级，5s 足够宽松。
 *
 * 等待期间用户按 Stop 立即让出：signal 一并进 Promise.race，不再把 5s 干等完。
 * 在途 writeFile 不取消——内容哈希命名，它写完就是下一次的幂等命中，取消反而会留下
 * 残缺文件（那正是 writeFileExclusive 要修的形态）。
 */
export const PERSIST_TIMEOUT_MS = 5_000

/**
 * race 的「不再等了」出口，与「落盘确实失败」区分开。
 * 超时和用户 Stop 的共同点是**结果未知**（在途 writeFile 没被取消），而落盘失败是
 * 已知的失败——两者产物不同，见下面的分支注释。
 */
type GaveUpWaiting = { gaveUp: 'timeout' | 'aborted' }

/**
 * 判定 → 落盘 → 返回应写入 message 的正文。不需要落盘时原样返回，调用方无需分支。
 * 入口是 {@link offloadOversizedPrompt}，别直接从拦截点调这一层（会漏掉非文本块计价
 * 与「按原位置写回文本块」）。
 */
export async function offloadOversizedUserInput(
  content: string,
  messageUuid: string,
  model: string,
  messages: readonly Message[],
  /** 本轮非文本块（图片等）的估算 token，透传给判定，见 shouldOffloadUserInput */
  additionalTokens = 0,
  /** 本轮的 abort signal；用户按 Stop 时不再干等落盘，见 PERSIST_TIMEOUT_MS 注释 */
  signal?: AbortSignal,
  /**
   * 本次落盘的等待上限，默认 PERSIST_TIMEOUT_MS。
   *
   * 供批量场景（seed 一次灌 K 条历史）把「总共等多久」压到一次的量级：给每条传
   * 「总预算减去已经等掉的」，预算耗尽时传 0，那一条立刻走**超时降级**。
   * ⚠️ 别改用 abort signal 去做这件事——abort 出口返回的是「全文已保存在 <path>」，
   * 而落盘根本没成功；超时出口才是诚实的那条（截断 + 明说内容拿不到 + 记日志）。
   */
  persistTimeoutMs = PERSIST_TIMEOUT_MS,
  /** 只用绝对阈值判，见 shouldOffloadUserInput 的同名参数 */
  absoluteThresholdOnly = false,
): Promise<string> {
  if (
    !shouldOffloadUserInput(
      content,
      model,
      messages,
      additionalTokens,
      absoluteThresholdOnly,
    ).offload
  ) {
    return content
  }

  // 净收益守卫：落盘不是无条件划算的。相对阈值路径在剩余窗口很小时会对几百字符的
  // 输入也判 offload，而替换后的正文 = 预览 + 引用块，对短内容比原文还长，且引用块
  // 会对模型谎称「你看到的只是开头，必须去读文件」——为一条几乎已被完整预览的消息
  // 强行多一次工具往返。
  //
  // **直接比真实替换正文与原文的字节数，不用常量估引用块开销。** 前一版用一个
  // OFFLOAD_REFERENCE_OVERHEAD_CHARS = 1200 的常量，两个缺陷：
  //  1) 单位错配——那 1200 是 ASCII 字符数，却加在与 content.length 的比较里；
  //     中文下 1200 字符约 900 token 而非 300，正好重新引入了同一个 commit 里刚
  //     修掉的字节/字符混用（实测中文最坏漏掉 691 token，比修之前的 208 还差）
  //  2) 那个常量在生产路径下根本不是上限——长单行分支把 filepath 插值 3 次，
  //     真实路径（160-220 字符）下引用块已达 1,286-1,477；而钉它的用例用了一条
  //     122 字符的短路径，永远绿，是假护栏
  // 现在两边都是真实字符串的 UTF-8 字节数，没有单位可错配，也没有常量会漂移——
  // 改文案自动被算进来。
  //
  // filepath 在落盘前就能算出来（内容哈希是纯函数），所以这份 replacement 与最终
  // 正文等长。但**最终正文仍用 persistUserInput 返回的 filepath 去建**，不复用这一
  // 份——两者当前恒等（userInputStorage.test.ts 钉住了这条），复用等于把「守卫的
  // 估算路径」和「告诉模型去读的路径」焊死成同一个来源，落盘那侧改路径推导时会
  // 静默给出过期路径。多建一次字符串换掉这个耦合，方向也是 fail-safe：真分叉时
  // 错的只是守卫的体积估算，模型拿到的路径仍然对。
  //
  // 代价是同一段内容 sha256 算两遍（这里 + persist），200KB 量级是亚毫秒。
  //
  // 判据只要求「别比原文还长」，**刻意不抬到「至少省一半」那类比例闸**。评审提过：
  // replacement 的体积近似常数（ASCII 下约 2.75KB），于是 2.8KB–5.5KB 这一段落盘只净省
  // 几百字节，却硬换模型一次 Read 往返，看起来不划算。但那笔账漏了一项——被换掉的是
  // **user message（永久留在 history，compact 之前谁也回收不了）**，换来的 Read 结果是
  // **tool result（microCompact / persistToolResult 会把它折成引用）**。相对阈值路径只在
  // 剩余窗口已经很紧时才对这么小的内容触发，那正是「把永久占用换成可回收占用」最值钱
  // 的时候。抬闸没有实测支撑，纯属换一个更大的 magic number，故不动。
  const replacement = buildOffloadedUserInputContent(
    content,
    getUserInputPath(userInputContentKey(content)),
  )
  if (
    Buffer.byteLength(replacement, 'utf8') >= Buffer.byteLength(content, 'utf8')
  ) {
    return content
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const scope = getOffloadScope(resolveOffloadScopeKey())
  const capturedGeneration = scope.generation
  const persistPromise = persistUserInput(content, messageUuid)
  let timedOutOrAborted = false
  const trackedTask = persistPromise
    .then(r => {
      if (timedOutOrAborted && 'error' in r && scope.generation === capturedGeneration) {
        scope.deferredFailures.push(
          new Error(`Offloaded user input persist failed: ${r.error}`),
        )
      }
    })
    .catch((err) => {
      if (timedOutOrAborted && scope.generation === capturedGeneration) {
        scope.deferredFailures.push(
          err instanceof Error ? err : new Error(String(err)),
        )
      }
    })
    .finally(() => {
      scope.activeTasks.delete(trackedTask)
    })
  scope.activeTasks.add(trackedTask)

  const result = await Promise.race([
    persistPromise,
    new Promise<GaveUpWaiting>(resolve => {
      timer = setTimeout(() => resolve({ gaveUp: 'timeout' }), persistTimeoutMs)
      // 用户按 Stop 时立刻让出，不再把这 5s 干等完。在途 writeFile 仍会自己跑完
      // （内容哈希命名，写完就是下一次的幂等命中），这里只是不阻塞 turn 收尾。
      if (signal) {
        if (signal.aborted) resolve({ gaveUp: 'aborted' })
        else {
          onAbort = () => resolve({ gaveUp: 'aborted' })
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  })
  // 「不再等了」（超时 / 用户 Stop）与「落盘确实失败」是**两回事**，产物必须分开。
  //
  // 不再等 → 返回与落盘成功同一份 replacement：
  //  - **不能返回原文**：调用方拿到返回值后会无条件继续 processUserInput、把它 push 进
  //    mutableMessages 并写 transcript，daemon 下一轮复用同一个 session.mutableMessages
  //    —— Stop 只取消了本次请求，那条 20 万字符原文却留在了历史里，正是本功能要消灭的
  //    形态（review 判为 P1）。
  //  - **也不能走截断降级**：那条正文写死「内容已丢失且不可找回，请用户重发」，而此刻
  //    根本没有事实支撑——在途 writeFile 不被取消、会自己写完（内容哈希命名，取消反而
  //    留残缺文件），慢盘（NFS / ADE 远端挂载 / 杀软扫大文件，正是超时为之而设的场景）
  //    上它通常紧接着就成功了。拿一句「不可找回」把一条**还能恢复**的路径主动丢掉，
  //    比说「已保存」更糟：后者最坏是模型 Read 到 ENOENT（可见、可报告），前者是把内容
  //    连同恢复方式一起从历史里抹掉。曾经这一支走截断，review 实测「persist 120ms 后
  //    成功」时正文仍是「unrecoverable」，是这条判断的直接反证。
  //
  // 残留风险（spec 未闭环 L）：返回值断言「全文已保存在 <path>」，而在途 writeFile 的
  // 结果此刻还不知道；盘彻底挂死时那句断言就是假的。故这里必须留下记录，而且**不能只挂
  // 在 persistPromise 上**——盘挂死时它永远不 settle，回调一次都不跑，最需要记录的那种
  // 情形反而最安静。
  //
  // 只在**真的等过**（persistTimeoutMs > 0）时当场记：健康盘上走不到这里（每条落盘毫秒
  // 级），所以它出现即意味着盘确实慢，不会变成噪声。
  //
  // 预算被摊成 0 的那些（批量场景把总预算等光之后的第 2..K 条）由**编排方**汇总记一条，
  // 不在这里逐条记 —— 逐条记过一版，一次 thread/start 灌 30 条历史就刷 30 行同一句话，
  // 把 MAX_IN_MEMORY_ERRORS 那个环形缓冲挤爆、其它诊断被顶掉。编排方知道「一共几条、
  // 预算什么时候耗尽的」，那才是有用的那份信息。见 appServerTurnRunner.seedInitialMessages。
  if ('gaveUp' in result) {
    timedOutOrAborted = true
    if (result.gaveUp === 'timeout' && persistTimeoutMs > 0) {
      logError(
        new Error(
          `oversized user input offload stopped waiting for persist after ` +
            `${persistTimeoutMs}ms (${content.length} chars); the reference block ` +
            `already in history claims the file exists — the write is still in flight`,
        ),
      )
    }
    void persistPromise
      .then(r => {
        if ('error' in r) {
          logError(
            new Error(
              `oversized user input offload: stopped waiting (${result.gaveUp}) and the ` +
                `in-flight persist then failed (${r.error}); the reference block in ` +
                `history points at a file that does not exist (${content.length} chars)`,
            ),
          )
        }
      })
      .catch(() => {})
    return replacement
  }
  if ('error' in result) {
    // 落盘**确实**失败（磁盘满 / 权限 / 只读挂载）：这时「内容已丢失且不可找回」是真话。
    // 整条降级路径原本零日志零埋点，线上发生了多少次无从观测。
    logError(
      new Error(
        `oversized user input offload degraded to truncation: ${result.error} ` +
          `(${content.length} chars)`,
      ),
    )
    return buildTruncatedFallbackContent(content)
  }
  return buildOffloadedUserInputContent(content, result.filepath)
}

/**
 * 估算一整个 prompt（文本 + 非文本块）的 token 成本。
 * 供批量场景把「已经判过的那几条」累加进后续判定，见 offloadOversizedPrompt 的
 * extraTokens。
 */
export function estimatePromptTokens(
  prompt: string | ContentBlockParam[],
): number {
  return (
    estimateTokens(extractPromptText(prompt)) + estimateNonTextBlockTokens(prompt)
  )
}

/**
 * 估算 prompt 里非文本块（图片 / PDF 等 document）的 token 成本。
 *
 * 这些块不进 extractPromptText 的长度统计（它只取文本），但它们**照样吃输入
 * 预算**——一条「6 张截图 + 3 万字符」的消息，只按 3 万字符判定会严重低估实际
 * 成本，让「单条输入不得打满上限」这个承诺在带图场景下不成立。落盘救不了图片，
 * 但判定必须知道它们的存在，否则该落盘的文本也被判成不用落。
 *
 * **`document` 必须与 `image` 一起收**：PDF 走 document block（source.data 是
 * base64），tokenEstimation.ts 的 canonical 估值也是把两者同等对待的。此前只 filter
 * 了 'image'，于是「长文本 + PDF」整条绕过非文本块计价——正是「按碰到过哪个枚举而
 * 不是按语义收」这一类判据缺陷。
 */
export function estimateNonTextBlockTokens(
  prompt: string | ContentBlockParam[],
): number {
  if (typeof prompt === 'string') return 0
  return (
    prompt.filter(b => b.type === 'image' || b.type === 'document').length *
    NON_TEXT_BLOCK_TOKEN_ESTIMATE
  )
}

/**
 * TUI 的粘贴附件（`cmd.pastedContents`）里图片的估算成本。
 *
 * 与 {@link estimateNonTextBlockTokens} 同源，放在一起是为了让「什么算非文本块」只有
 * 一份定义：那边读的是已经转好的 content block，这边读的是还没转块的粘贴记录，两边必须
 * 数出同一个数。
 *
 * **必须按 `isValidImagePaste` 过滤，不能数条目数。** `PastedContent.type` 有 'text' 与
 * 'image' 两种，而粘贴文本早在 `expandPastedTextRefs` 里就被内联进命令正文了——按条目数
 * 算等于把它计两次（一次真实字节 + 一次 2000 token 的图片估值）；另外 `pastedContents`
 * 只要有一张有效图片就整份带上，含 0 字节的空图，而空图在下游一个 block 都不产生。
 * 两个偏差都是高估，会让后续命令被误判成要落盘、凭空多一次 Read 往返。
 */
export function estimatePastedImageTokens(
  pastedContents?: Record<number, PastedContent>,
): number {
  if (!pastedContents) return 0
  return (
    Object.values(pastedContents).filter(isValidImagePaste).length *
    NON_TEXT_BLOCK_TOKEN_ESTIMATE
  )
}

/**
 * 从 prompt 里取出纯文本部分，用于超大输入判定。
 * 非文本块的成本由 estimateNonTextBlockTokens 单独计入，不在这里累加长度。
 */
export function extractPromptText(prompt: string | ContentBlockParam[]): string {
  if (typeof prompt === 'string') return prompt
  return prompt
    .filter(
      (b): b is ContentBlockParam & { type: 'text'; text: string } =>
        b.type === 'text',
    )
    .map(b => b.text)
    .join('\n')
}

/**
 * 把替换后的正文写回 prompt，保留非文本块与全部块的相对顺序。
 * 多个 text block 会被折叠成一个——落盘后的引用块是单一叙述，拆成多块没有意义——
 * 折叠位置是第一个 text block 原来所在的位置，不强行把 text 提到数组最前面。
 *
 * 顺序敏感：daemon 路径 appServerTurnRunner.buildPrompt 产出 [image..., text]
 * （图片在前是 GUI 多模态约定，宿主侧 `@` 文件引用解析依赖文本块在末尾），原地替换
 * 才能保住这个顺序；重建数组把 text 提到最前会在带图 + 超长文本时破坏它。
 */
export function applyOffloadedText(
  prompt: string | ContentBlockParam[],
  text: string,
): string | ContentBlockParam[] {
  if (typeof prompt === 'string') return text
  let replaced = false
  const result: ContentBlockParam[] = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      result.push(block)
      continue
    }
    if (replaced) continue // 第二个及以后的 text block：折叠掉，不再追加
    result.push({ type: 'text', text } as ContentBlockParam)
    replaced = true
  }
  if (!replaced) {
    // 理论上不会发生：offload 判定基于 extractPromptText 提取出的文本超阈值，
    // 意味着 prompt 里必然有 text block。防御性兜底，追加到末尾。
    result.push({ type: 'text', text } as ContentBlockParam)
  }
  return result
}

/**
 * 拦截点的**唯一编排入口**：提取文本 → 判定 → 落盘 → 写回 prompt。
 *
 * 收在这里而不是各拦截点各拼一遍，是因为拦截点有两个：
 *  - `applyOversizedUserInputOffload`（下游单点，挂在 `processUserInput` 里
 *    `processUserInputBase` + hook 之后）—— 全部交互输入路径：daemon（loomx / VSCode
 *    插件 / IntelliJ / VS，也是事故路径）与 `--print` / SDK 经 `QueryEngine` 走这条，
 *    交互式 TUI 经 `handlePromptSubmit` 走同一条
 *  - `appServerTurnRunner.seedInitialMessages` —— 宿主 resume / daemon 重启时把权威
 *    历史灌回 `mutableMessages`，那条路径不经 `processUserInput`
 *
 * 两处各写一遍「extractPromptText → offload → applyOffloadedText」必然漂移
 * （典型：一边计入了图片 token 另一边没计），故编排只此一份。
 */
export async function offloadOversizedPrompt(
  prompt: string | ContentBlockParam[],
  messageUuid: string | undefined,
  model: string,
  messages: readonly Message[],
  opts: {
    /**
     * 本轮 prompt 之外、但会与它一同发出的额外 token 成本。
     *
     * 目前只有一个来源：同一批次里排在前面、已经判过的命令（TUI 的队列会把同 mode 的
     * 多条命令一次 dequeue、逐条判定却**单次** onQuery 发出；不累积的话 N 条各自过闸
     * 可以合计超窗）。
     *
     * 「prompt 里看不见的附件」不需要走这里：拦截点收敛到 processUserInputBase 之后，
     * 图片 / 粘贴内容此时已经是消息里的真实 content block，由 estimateNonTextBlockTokens
     * 直接读，不用调用方预先折算。
     */
    extraTokens?: number
    /**
     * 本轮 abort signal，透传给落盘等待。
     *
     * 这里**没有** slash 相关开关：两个调用方都不需要它。下游拦截点
     * （applyOversizedUserInputOffload）只改写生产者指认的那条消息，slash / bash 的
     * 产出压根不设那个字段；seed 路径的历史直接进 mutableMessages，根本不经派发。
     * 曾经有过一个 `treatSlashAsCommand`，那是拦截点还在分类之前时用来复刻派发条件
     * 的，随拦截点收敛一并删除——别再加回来。
     */
    signal?: AbortSignal
    /** 本次落盘的等待上限，见 offloadOversizedUserInput 的同名参数 */
    persistTimeoutMs?: number
    /** 只用绝对阈值判，见 shouldOffloadUserInput 的同名参数（历史重放用） */
    absoluteThresholdOnly?: boolean
  } = {},
): Promise<string | ContentBlockParam[]> {
  const {
    extraTokens = 0,
    signal,
    persistTimeoutMs,
    absoluteThresholdOnly,
  } = opts
  const promptText = extractPromptText(prompt)
  const offloadedText = await offloadOversizedUserInput(
    promptText,
    messageUuid ?? randomUUID(),
    model,
    messages,
    estimateNonTextBlockTokens(prompt) + extraTokens,
    signal,
    persistTimeoutMs,
    absoluteThresholdOnly,
  )
  if (offloadedText === promptText) return prompt
  return applyOffloadedText(prompt, offloadedText)
}

/**
 * 拦截点（下游单点）：把一轮 processUserInput 产出的**用户正文消息**里的超大内容换成
 * 预览 + 引用块。
 *
 * **为什么挂在这里，而不是各输入入口。** 之前在 `QueryEngine.submitMessage` /
 * `handlePromptSubmit` / seed 三处各拦一次，每处都排在分类之前，于是每处都得自己
 * 重新推导「下游会把这条输入当成什么」——slash 会不会被派发、图片什么时候变成
 * content block、同批次的多条命令怎么合并、UserPromptSubmit hook 该看哪一份。
 * 那些推导逐个复刻、逐个漂移，连续四轮 review 各抓出 1-2 条同族缺陷。
 *
 * 挂在 `processUserInputBase` 与 UserPromptSubmit hook **之后**，那些推导全部消失：
 *  - hook 已经跑过、且它读的是 `processUserInput` 的入参 `input`（不是 result 里的
 *    消息）→ 检查面不被削
 *  - 图片已经是消息里的 content block → 非文本块计价读真实块，不用猜
 *  - 附件已并入 → 判定看到的就是本轮真正要发的那一坨
 *
 * **改写目标由生产者指认（`result.offloadTarget`），不从消息属性去猜。** 这一处判据
 * 被证伪过两次，两次都是拿与「是不是用户输入」正交的属性反推它：
 *
 *  1. 「`type === 'user'` 的恰好 1 条」——`addImageMetadataMessage` 在常规 prompt 出口
 *     上追加一条 isMeta 的 user 消息，于是**带图时整条跳过落盘**（回到事故形态）；
 *     prompt 型 slash 恒 2 条，每次调用还打一条不存在的 logError。
 *  2. 「唯一一条非 `isMeta` 的 user 消息」+「`result.command` 存在就跳过」——`command`
 *     **根本不存在**（`processSlashCommand` 只在内部解构成 `returnedCommand` 发
 *     telemetry，返回对象不带它），守卫是死代码，于是 slash 的 `<command-args>`
 *     metadata 反而被改写、闭合标签被切掉；而 `isMeta` 也不等于「不是用户输入」——
 *     `processTextPrompt` 会把它盖在**唯一那条正文消息**上（MCP channel 通知、定时
 *     任务 prompt 走的就是这条），那些该落盘的反而被静默跳过。
 *
 * 第三版换的是机制不是判据：`processUserInputBase` 的常规 prompt 出口把
 * `processTextPrompt` 建的那条消息**直接交出来**。slash / bash / 早退分支不设这个字段，
 * 于是天然不被碰——不需要在这里知道「什么是 slash」。
 *
 * seed 路径（`appServerTurnRunner.seedInitialMessages`）不经这里，仍直接调
 * `offloadOversizedPrompt`——那是历史重放，本来就没有分类可尊重，不算重复实现。
 *
 * 失败方向：没有 `offloadTarget` 时**原样返回不改写**（保守）。
 */
/**
 * 没有 `offloadTarget` 却确实带着一大坨内容时记一条日志。
 *
 * 「没指认目标」有两种：本轮压根没多大（绝大多数，正常），和**分类产物里确实有超阈值
 * 内容但这里不该改写它**（slash / skill 的 `<command-args>`、local-jsx 命令 `onDone`
 * 出来的 `shouldQuery: true` 消息、bridge 客户端以 `/` 开头的输入 —— 全集见 spec 未闭环
 * K）。后者是功能承诺没兑现的形态，必须留下记录：同一个文件里「降级为截断」那条路径
 * 专门补过日志，理由是「线上发生了多少次无从观测」，而这条的后果更重（原文原样进上下文
 * = 事故形态本体），不能反而是静默的。
 *
 * 只按**绝对阈值**判要不要记：相对阈值依赖窗口余量，用它会让日志随会话进度忽有忽无，
 * 而这条日志要回答的是「有没有一大坨从这里漏过去」，绝对字节数才是那个信号。
 *
 * ⚠️ **不过滤 `isMeta`。** 试过一版过滤掉它，结果对这条日志自己写明的头号目标形状完全
 * 失明：prompt 型 slash 产的两条 user 消息里，非 meta 那条只是 `<command-args>` metadata，
 * 而真正喂给模型的一大坨（展开后的 skill 正文，上游注释举的例子就是「110KB 的
 * SKILL.md」）在 **isMeta 那条**里。isMeta 的语义是「对用户隐藏」，不是「不发给模型」
 * ——这已经是同一个误解第三次出现（前两次是拿它选改写目标）。
 *
 * 纯日志副作用，整段 try/catch fail-safe：内容形状超出预期时 extractPromptText 会抛，
 * 而它挂在拦截点的控制流上，抛出去会打断整个 turn。
 */
function reportSkippedOversizedContent(
  messages?: Array<{
    type: string
    message?: { content?: unknown }
  }>,
): void {
  if (!messages) return
  try {
    for (const m of messages) {
      if (m.type !== 'user') continue
      const content = m.message?.content
      if (content === undefined || content === null) continue
      const bytes = Buffer.byteLength(
        extractPromptText(content as string | ContentBlockParam[]),
        'utf8',
      )
      if (bytes >= USER_INPUT_OFFLOAD_BYTES) {
        logError(
          new Error(
            `oversized user input (${bytes} bytes) reached the model without being ` +
              `offloaded: this turn's messages carry no offloadTarget (slash / skill / ` +
              `bash classification). See spec "仍未闭环 K".`,
          ),
        )
        return
      }
    }
  } catch {
    // 观测失败不许影响这一轮
  }
}

export async function applyOversizedUserInputOffload(
  result: {
    /** 生产者指认的「用户这一轮真正打进来的内容」那条消息，见头注释 */
    offloadTarget?: { message?: { content?: unknown } }
    /**
     * **只用于观测，不参与目标选取。** 见 reportSkippedOversizedContent —— 从消息属性
     * 反推目标是被证伪过两次的那条路，这个字段不能重新打开它。
     */
    messages?: Array<{ type: string; message?: { content?: unknown } }>
  },
  opts: {
    model: string
    /** 本轮之前的历史，用于相对阈值的「已用」 */
    messages: readonly Message[]
    /** 同批次里排在前面、已判定过的命令的成本（TUI 队列一次 dequeue 多条、单次发出） */
    extraTokens?: number
    signal?: AbortSignal
  },
): Promise<void> {
  const target = result.offloadTarget
  if (!target) {
    reportSkippedOversizedContent(result.messages)
    return
  }
  const content = target.message?.content
  if (content === undefined) return

  const replaced = await offloadOversizedPrompt(
    content as string | ContentBlockParam[],
    undefined,
    opts.model,
    opts.messages,
    { extraTokens: opts.extraTokens, signal: opts.signal },
  )
  if (replaced !== content && target.message) {
    target.message.content = replaced
  }
}
