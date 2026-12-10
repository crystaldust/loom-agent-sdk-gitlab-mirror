import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { currentThreadId } from '../bootstrap/threadContext.js'
import { getDirectProviderThreadState, isDirectProviderMode } from '../cli/directProviderState.js'
import { fileDocumentUsageFingerprint, prepareFileDocumentReferences } from '../services/api/fileDocumentReferences.js'
import { roughTokenCountEstimationForMessages } from '../services/tokenEstimation.js'
import type { AssistantMessage, Message } from '../types/message.js'
import { SYNTHETIC_MESSAGES, SYNTHETIC_MODEL } from './messages.js'
import { jsonStringify } from './slowOperations.js'

export function getTokenUsage(message: Message): Usage | undefined {
  if (
    message?.type === 'assistant' &&
    'usage' in message.message &&
    !(
      message.message.content[0]?.type === 'text' &&
      SYNTHETIC_MESSAGES.has(message.message.content[0].text)
    ) &&
    message.message.model !== SYNTHETIC_MODEL
  ) {
    return message.message.usage
  }
  return undefined
}

/**
 * Get the API response id for an assistant message with real (non-synthetic) usage.
 * Used to identify split assistant records that came from the same API response —
 * when parallel tool calls are streamed, each content block becomes a separate
 * AssistantMessage record, but they all share the same message.id.
 */
function getAssistantMessageId(message: Message): string | undefined {
  if (
    message?.type === 'assistant' &&
    'id' in message.message &&
    message.message.model !== SYNTHETIC_MODEL
  ) {
    return message.message.id
  }
  return undefined
}

/**
 * Calculate total context window tokens from an API response's usage data.
 * Includes input_tokens + cache tokens + output_tokens.
 *
 * This represents the full context size at the time of that API call.
 * Use tokenCountWithEstimation() when you need context size from messages.
 */
export function getTokenCountFromUsage(usage: Usage): number {
  return (
    (usage.input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.output_tokens ?? 0)
  )
}

/**
 * Input-side token count from an API response's usage: input_tokens + cache
 * tokens, EXCLUDING output_tokens.
 *
 * Used to detect the openai-compatible-proxy signature where the proxy fails to
 * translate prompt_tokens back into usage.input_tokens: the stamped usage looks
 * like {input:0, cache:0, output:>0}. getTokenCountFromUsage would report the
 * non-zero output and mask the empty input side; this function looks only at the
 * input side so a "context size unavailable" fallback can trigger.
 *
 * A real Anthropic response always has a non-zero input side — even a full
 * prompt-cache hit reports cache_read_input_tokens — so an all-zero input side
 * uniquely identifies the broken-proxy case (no false positives on cache hits).
 */
export function getInputTokenCountFromUsage(usage: Usage): number {
  // input_tokens 也 ?? 0：坏代理可能整个省略该字段（undefined 而非 0），不兜则算出
  // NaN → `NaN === 0` 为 false → 估算兜底反而不触发、current 变 NaN。省略=输入侧不可用，
  // 归 0 正好触发兜底（与本函数的用途一致）。
  return (
    (usage.input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  )
}

export function tokenCountFromLastAPIResponse(
  messages: readonly Message[],
): number {
  let i = messages.length - 1
  while (i >= 0) {
    const message = messages[i]
    const usage = message ? getTokenUsage(message) : undefined
    if (usage) {
      return getTokenCountFromUsage(usage)
    }
    i--
  }
  return 0
}

/**
 * Input-side token count (input + cache, EXCLUDING output) from the last API
 * response's usage. Mirrors {@link tokenCountFromLastAPIResponse} but drops
 * output_tokens so the openai-compatible-proxy signature {input:0, cache:0,
 * output:>0} is still detected as "input side unavailable" (returns 0) rather
 * than being masked by the non-zero output. Returns 0 when no usage-bearing
 * message exists, same as tokenCountFromLastAPIResponse.
 *
 * Use this (not tokenCountFromLastAPIResponse) whenever the result feeds an
 * "is context size unavailable → estimate" decision; keep the total-token
 * version for measurement/logging call sites.
 */
export function inputTokenCountFromLastAPIResponse(
  messages: readonly Message[],
): number {
  let i = messages.length - 1
  while (i >= 0) {
    const message = messages[i]
    if (message?.type === 'system' && message.subtype === 'compact_boundary') {
      break
    }
    const usage = message ? getTokenUsage(message) : undefined
    if (usage) {
      return getInputTokenCountFromUsage(usage)
    }
    i--
  }
  return 0
}

/**
 * Final context window size from the last API response's usage.iterations[-1].
 * Used for task_budget.remaining computation across compaction boundaries —
 * the server's budget countdown is context-based, so remaining decrements by
 * the pre-compact final window, not billing spend. See monorepo
 * api/api/sampling/prompt/renderer.py:292 for the server-side computation.
 *
 * Falls back to top-level input_tokens + output_tokens when iterations is
 * absent (no server-side tool loops, so top-level usage IS the final window).
 * Both paths exclude cache tokens to match #304930's formula.
 */
export function finalContextTokensFromLastResponse(
  messages: Message[],
): number {
  let i = messages.length - 1
  while (i >= 0) {
    const message = messages[i]
    const usage = message ? getTokenUsage(message) : undefined
    if (usage) {
      // Stainless types don't include iterations yet — cast like advisor.ts:43
      const iterations = (
        usage as {
          iterations?: Array<{
            input_tokens: number
            output_tokens: number
          }> | null
        }
      ).iterations
      if (iterations && iterations.length > 0) {
        const last = iterations.at(-1)!
        return last.input_tokens + last.output_tokens
      }
      // No iterations → no server tool loop → top-level usage IS the final
      // window. Match the iterations path's formula (input + output, no cache)
      // rather than getTokenCountFromUsage — #304930 defines final window as
      // non-cache input + output. Whether the server's budget countdown
      // (renderer.py:292 calculate_context_tokens) counts cache the same way
      // is an open question; aligning with the iterations path keeps the two
      // branches consistent until that's resolved.
      return usage.input_tokens + usage.output_tokens
    }
    i--
  }
  return 0
}

/**
 * Get only the output_tokens from the last API response.
 * This excludes input context (system prompt, tools, prior messages).
 *
 * WARNING: Do NOT use this for threshold comparisons (autocompact, session memory).
 * Use tokenCountWithEstimation() instead, which measures full context size.
 * This function is only useful for measuring how many tokens Claude generated
 * in a single response, not how full the context window is.
 */
export function messageTokenCountFromLastAPIResponse(
  messages: Message[],
): number {
  let i = messages.length - 1
  while (i >= 0) {
    const message = messages[i]
    const usage = message ? getTokenUsage(message) : undefined
    if (usage) {
      return usage.output_tokens
    }
    i--
  }
  return 0
}

export function getCurrentUsage(messages: Message[]): {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
} | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    const usage = message ? getTokenUsage(message) : undefined
    if (usage) {
      return {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      }
    }
  }
  return null
}

export function doesMostRecentAssistantMessageExceed200k(
  messages: Message[],
): boolean {
  const THRESHOLD = 200_000

  const lastAsst = messages.findLast(m => m.type === 'assistant')
  if (!lastAsst) return false
  const usage = getTokenUsage(lastAsst)
  return usage ? getTokenCountFromUsage(usage) > THRESHOLD : false
}

/**
 * Calculate the character content length of an assistant message.
 * Used for spinner token estimation (characters / 4 ≈ tokens).
 * This is used when subagent streaming events are filtered out and we
 * need to count content from completed messages instead.
 *
 * Counts the same content that handleMessageFromStream would count via deltas:
 * - text (text_delta)
 * - thinking (thinking_delta)
 * - redacted_thinking data
 * - tool_use input (input_json_delta)
 * Note: signature_delta is excluded from streaming counts (not model output).
 */
export function getAssistantMessageContentLength(
  message: AssistantMessage,
): number {
  let contentLength = 0
  for (const block of message.message.content) {
    if (block.type === 'text') {
      contentLength += block.text.length
    } else if (block.type === 'thinking') {
      contentLength += block.thinking.length
    } else if (block.type === 'redacted_thinking') {
      contentLength += block.data.length
    } else if (block.type === 'tool_use') {
      contentLength += jsonStringify(block.input).length
    }
  }
  return contentLength
}

/**
 * Get the current context window size in tokens.
 *
 * This is the CANONICAL function for measuring context size when checking
 * thresholds (autocompact, session memory init, etc.). Uses the last API
 * response's token count (input + output + cache) plus estimates for any
 * messages added since.
 *
 * Always use this instead of:
 * - Cumulative token counting (which double-counts as context grows)
 * - messageTokenCountFromLastAPIResponse (which only counts output_tokens)
 * - tokenCountFromLastAPIResponse (which doesn't estimate new messages)
 *
 * Implementation note on parallel tool calls: when the model makes multiple
 * tool calls in one response, the streaming code emits a SEPARATE assistant
 * record per content block (all sharing the same message.id and usage), and
 * the query loop interleaves each tool_result immediately after its tool_use.
 * So the messages array looks like:
 *   [..., assistant(id=A), user(result), assistant(id=A), user(result), ...]
 * If we stop at the LAST assistant record, we only estimate the one tool_result
 * after it and miss all the earlier interleaved tool_results — which will ALL
 * be in the next API request. To avoid undercounting, after finding a usage-
 * bearing record we walk back to the FIRST sibling with the same message.id
 * so every interleaved tool_result is included in the rough estimate.
 */
export function tokenCountWithEstimation(
  messages: readonly Message[],
  { forBlockingLimit = false }: { forBlockingLimit?: boolean } = {},
): number {
  const lastBoundaryIdx = messages.findLastIndex(
    m => m?.type === 'system' && m.subtype === 'compact_boundary',
  )
  const history =
    lastBoundaryIdx >= 0 ? messages.slice(lastBoundaryIdx + 1) : messages
  // Estimate the same file references and placeholders that will be sent to the
  // provider, leaving the working history available for persistence and resume.
  const directProvider = isDirectProviderMode()
  const activeMessages = directProvider
    ? prepareFileDocumentReferences(history, getDirectProviderThreadState(currentThreadId())?.documentProviderScope)
    : history
  let i = activeMessages.length - 1
  while (i >= 0) {
    const message = activeMessages[i]
    const usage = message ? getTokenUsage(message) : undefined
    if (message && usage) {
      // OpenAI-compatible 代理可能不把 prompt_tokens 翻译回 input_tokens，
      // 输入侧（input + cache）全 0 时直接对完整 activeMessages 估算，避免 ContextMeter /
      // autocompact 阈值判断卡死在 0。判据只看输入侧：GLM 类代理会给
      // {input:0, cache:0, output:>0}，若用「总 token（含 output）」判据，非 0 的
      // output 会掩盖空输入侧、绕过兜底。返回值仍用总 token（含 output，assistant
      // 输出也进下轮上下文）。
      const totalFromUsage = getTokenCountFromUsage(usage)
      // Unstamped assistant records (e.g. mid-turn interrupted tool_use persisted before
      // message_delta, normalized on resume with EMPTY_USAGE {0,0,0,0}) carry no API usage;
      // keep walking back to the last real API response and include them in the tail estimate.
      if (totalFromUsage === 0) {
        i--
        continue
      }
      if (getInputTokenCountFromUsage(usage) === 0) {
        return roughTokenCountEstimationForMessages(activeMessages)
      }
      // Walk back past any earlier sibling records split from the same API
      // response (same message.id) so interleaved tool_results between them
      // are included in the estimation slice.
      const responseId = getAssistantMessageId(message)
      if (responseId) {
        let j = i - 1
        while (j >= 0) {
          const prior = activeMessages[j]
          const priorId = prior ? getAssistantMessageId(prior) : undefined
          if (priorId === responseId) {
            // Earlier split of the same API response — anchor here instead.
            i = j
          } else if (priorId !== undefined) {
            // Hit a different API response — stop walking.
            break
          }
          // priorId === undefined: a user/tool_result/attachment message,
          // possibly interleaved between splits — keep walking.
          j--
        }
      }
      const estimatedFromUsage = totalFromUsage + roughTokenCountEstimationForMessages(activeMessages.slice(i + 1))
      if (directProvider && message.type === 'assistant') {
        const previousFiles = message.loomFileDocumentUsageFingerprint ?? fileDocumentUsageFingerprint(history, i)
        const currentFiles = fileDocumentUsageFingerprint(activeMessages, i)
        if (message.loomFileDocumentUsageFingerprint === null || previousFiles !== currentFiles) {
          const roughEstimate = roughTokenCountEstimationForMessages(activeMessages)
          // Provider usage includes parsed file contents. While the prefix still
          // has documents, their remaining cost cannot be inferred from file IDs.
          // Stale usage is a conservative estimate, but cannot by itself reject a request.
          return currentFiles && !forBlockingLimit ? Math.max(estimatedFromUsage, roughEstimate) : roughEstimate
        }
      }
      return estimatedFromUsage
    }
    i--
  }
  return roughTokenCountEstimationForMessages(activeMessages)
}
