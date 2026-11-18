/**
 * Constants related to tool result size limits
 */

/**
 * Default maximum size in characters for tool results before they get persisted
 * to disk. When exceeded, the result is saved to a file and the model receives
 * a preview with the file path instead of the full content.
 *
 * Individual tools may declare a lower maxResultSizeChars, but this constant
 * acts as a system-wide cap regardless of what tools declare.
 */
export const DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000

/**
 * Maximum size for tool results in tokens.
 * Based on analysis of tool result sizes, we set this to a reasonable upper bound
 * to prevent excessively large tool results from consuming too much context.
 *
 * This is approximately 400KB of text (assuming ~4 bytes per token).
 */
export const MAX_TOOL_RESULT_TOKENS = 100_000

/**
 * Bytes per token estimate for calculating token count from byte size.
 * This is a conservative estimate - actual token count may vary.
 */
export const BYTES_PER_TOKEN = 4

/**
 * Maximum size for tool results in bytes (derived from token limit).
 */
export const MAX_TOOL_RESULT_BYTES = MAX_TOOL_RESULT_TOKENS * BYTES_PER_TOKEN

/**
 * Default maximum aggregate size in characters for tool_result blocks within
 * a SINGLE user message (one turn's batch of parallel tool results). When a
 * message's blocks together exceed this, the largest blocks in that message
 * are persisted to disk and replaced with previews until under budget.
 * Messages are evaluated independently — a 150K result in one turn and a
 * 150K result in the next are both untouched.
 *
 * This prevents N parallel tools from each hitting the per-tool max and
 * collectively producing e.g. 10 × 40K = 400K in one turn's user message.
 *
 * Overridable at runtime via GrowthBook flag tengu_hawthorn_window — see
 * getPerMessageBudgetLimit() in toolResultStorage.ts.
 */
export const MAX_TOOL_RESULTS_PER_MESSAGE_CHARS = 200_000

/**
 * Maximum character length for tool summary strings in compact views.
 * Used by getToolUseSummary() implementations to truncate long inputs
 * for display in grouped agent rendering.
 */
export const TOOL_SUMMARY_MAX_LENGTH = 50

/**
 * 单条用户输入的绝对落盘阈值（**UTF-8 字节**）。数值对齐
 * DEFAULT_MAX_RESULT_SIZE_CHARS：tool result 5 万就落盘，user message 没有理由更宽松。
 *
 * 口径是字节不是字符：这道闸要兜的是 token 成本，而 token 随字节走。按字符判会对
 * 多字节内容放宽约 3 倍（50,000 中文字符 = 150,000 字节 ≈ 37,500 token，而 50,000
 * ASCII 字符只有 ≈12,500 token），恰好在 Loom 的核心场景上最松。ASCII 下两种口径
 * 完全等价，故触发点对英文用户没有变化。
 */
export const USER_INPUT_OFFLOAD_BYTES = DEFAULT_MAX_RESULT_SIZE_CHARS

/**
 * 单条用户输入允许吃掉的剩余上下文预算比例。超过即落盘。
 * 起始值 0.4，需在 32,768 小窗口模型上实测校准。
 */
export const USER_INPUT_OFFLOAD_BUDGET_RATIO = 0.4

/**
 * 单个非文本块（图片 / PDF 等 document）的保守 token 估值，用于超大输入判定时把它们
 * 的成本计入。
 *
 * **数值必须与 tokenEstimation.ts 的 canonical 估值一致（那里对 image 与 document
 * 都返回 2000）**，那份注释写明它是「conservative estimate to avoid underestimating」
 * 且与 microCompact 的 IMAGE_MAX_TOKEN_SIZE 对齐。此前这里写的是 1_600——比仓库既有
 * canonical 值还低，而自己的注释却声称「宁可略高也不要略低」，说反了。
 *
 * 真实成本是 (width × height) / 750，而拦截点只拿得到 base64——压缩率因图而异，从
 * base64 长度反推尺寸不可靠，故取固定保守值：判定的目的是「别把非文本块当零成本」，
 * 不是精确计费。
 */
export const NON_TEXT_BLOCK_TOKEN_ESTIMATE = 2_000
