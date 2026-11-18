/**
 * LOOM PATCH: Shell 轮询空转护栏（bugs#1777）。
 *
 * 模型等待后台任务 / 外部设备时，会反复执行「sleep N; cat 某输出文件」这类检查命令；
 * 输出始终不变（例如串口无回传、输出文件一直为空）时，模型可能只调大 sleep 时长继续轮询，
 * 直到用户手动停止或整轮超时。
 *
 * 本模块读取会话历史和本批次已完成的工具记录，无模块级状态：
 * - 连续多次「同一 Shell 工具 + 归一化后相同的命令 + 完全相同的输出」触发检查提醒；
 * - 达到 REMINDER_THRESHOLD 次时，在本次结果后追加 system-reminder，要求模型改变排查方式；
 * - 仅确认的「首部简单等待 + 只读检查」在 BLOCK_THRESHOLD 次相同结果后拒绝再次执行。
 *   写操作、解析不确定或其他重复命令仅提醒；次数阈值不是等待时长保证。
 *
 * 归一化只抹掉 sleep 时长，因为空转轮询的典型特征就是只改等待时间。任何其他工具调用、
 * 不同命令或不同输出都会打断连续计数，避免误伤「修改代码后重跑同一测试」这类正常重复。
 */
import type { Message } from '../../types/message.js'
import { BASH_TOOL_NAME } from '../../tools/BashTool/toolName.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/PowerShellTool/toolName.js'
import { TOOL_RESULT_CLEARED_MESSAGE } from '../../utils/toolResultStorage.js'
import {
  hasShellSleepWait,
  isReadOnlyShellPollingCommand,
  normalizeShellPollingCommand,
} from './shellPollingCommand.js'

export { hasShellSleepWait, normalizeShellPollingCommand } from './shellPollingCommand.js'

/** 连续第几次相同输出时追加提醒（含本次） */
export const SHELL_POLLING_REMINDER_THRESHOLD = 3
/** 之前已连续多少次相同输出时拒绝再次执行 */
export const SHELL_POLLING_BLOCK_THRESHOLD = 8
/** 回溯的有效调用数上限；策略拒绝不占用该窗口，避免挤掉拦截依据。 */
const LOOKBACK_TOOL_CALLS = 20

/** 被护栏拒绝的结果以此开头；回溯时这类结果既不计数也不打断连续计数 */
export const SHELL_POLLING_BLOCK_MARKER =
  'Blocked: repeated polling with no new output.'

const SHELL_TOOL_NAMES = new Set([BASH_TOOL_NAME, POWERSHELL_TOOL_NAME])

export function isShellPollingGuardedTool(toolName: string): boolean {
  return SHELL_TOOL_NAMES.has(toolName)
}

type RecentToolCall = {
  name: string
  command: string | undefined
  resultText: string | undefined
}

export function toolResultBlockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block =>
      block && typeof block === 'object' && 'text' in block
        ? String((block as { text: unknown }).text ?? '')
        : '',
    )
    .join('\n')
}

/** 不含 tool_result、且有非 system-reminder 文本的 user 消息视为用户真实输入 */
function isHumanInput(content: unknown): boolean {
  if (typeof content === 'string') {
    return !content.startsWith('<system-reminder>')
  }
  if (!Array.isArray(content)) return false
  if (content.some(block => block?.type === 'tool_result')) return false
  return content.some(
    block =>
      block?.type === 'text' &&
      typeof block.text === 'string' &&
      !block.text.startsWith('<system-reminder>'),
  )
}

/** 从新到旧收集最近的工具调用及其结果文本（尚无结果的调用 resultText 为 undefined） */
function* collectRecentToolCalls(messages: readonly Message[]): Generator<RecentToolCall> {
  const results = new Map<string, string>()
  let effectiveCalls = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as {
      type?: string
      isMeta?: boolean
      message?: { content?: unknown }
    }
    const content = msg?.message?.content
    // 用户新发的真实输入（如「再检查一次」）代表新意图：作为边界打断连续计数
    if (msg?.type === 'user' && !msg.isMeta && isHumanInput(content)) {
      yield { name: '', command: undefined, resultText: '' }
      return
    }
    if (!Array.isArray(content)) continue
    if (msg.type === 'user') {
      for (const block of content) {
        if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          results.set(block.tool_use_id, toolResultBlockText(block.content))
        }
      }
    } else if (msg.type === 'assistant') {
      for (let j = content.length - 1; j >= 0; j--) {
        const block = content[j]
        if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue
        const input = block.input as { command?: unknown } | undefined
        const call = {
          name: String(block.name ?? ''),
          command: typeof input?.command === 'string' ? input.command : undefined,
          resultText: results.get(block.id),
        }
        results.delete(block.id)
        yield call
        if (!isPollingRejection(call)) effectiveCalls++
        if (effectiveCalls >= LOOKBACK_TOOL_CALLS) return
      }
    }
  }
}

function isPollingRejection(call: RecentToolCall): boolean {
  return (
    isShellPollingGuardedTool(call.name) &&
    call.resultText?.startsWith(`<tool_use_error>${SHELL_POLLING_BLOCK_MARKER}`) === true
  )
}

/**
 * 历史中紧邻的「同工具 + 同归一化命令 + 同输出」连续次数（不含本次调用）。
 * expectedOutput 给定时只统计与之相同的输出；未给定时以最近一次输出为基准。
 */
function countPriorIdenticalPolls(
  messages: readonly Message[],
  toolName: string,
  command: string,
  expectedOutput?: string,
): number {
  const normalized = normalizeShellPollingCommand(command)
  let output = expectedOutput
  let count = 0
  for (const call of collectRecentToolCalls(messages)) {
    // 尚无结果：本次调用自身或同批并行调用，不参与判断
    if (call.resultText === undefined) continue
    // 历史结果已被压缩清除：无法确认输出是否相同，按「有变化」处理，宁可不拦
    if (call.resultText === TOOL_RESULT_CLEARED_MESSAGE) break
    if (
      call.name !== toolName ||
      call.command === undefined ||
      normalizeShellPollingCommand(call.command) !== normalized
    ) {
      break
    }
    if (isPollingRejection(call)) continue
    if (output === undefined) output = call.resultText
    if (call.resultText !== output) break
    count++
  }
  return count
}

/** 执行前检查：已连续空转达到阈值时返回拒绝原因，否则返回 null */
export async function getShellPollingBlockMessage(
  messages: readonly Message[],
  toolName: string,
  command: string,
): Promise<string | null> {
  if (!isShellPollingGuardedTool(toolName)) return null
  if (!hasShellSleepWait(command)) return null
  if (countPriorIdenticalPolls(messages, toolName, command) < SHELL_POLLING_BLOCK_THRESHOLD) return null
  if (!(await isReadOnlyShellPollingCommand(toolName, command))) return null
  // 原生解析可能 await；期间其他工具完成后，以最新批次历史重新核对连续性。
  const prior = countPriorIdenticalPolls(messages, toolName, command)
  if (prior < SHELL_POLLING_BLOCK_THRESHOLD) return null
  return `${SHELL_POLLING_BLOCK_MARKER} This read-only check (ignoring its leading sleep duration) already ran ${prior} times in a row and returned identical output every time. Change approach: verify that the producing process, background task, or device is still alive and emitting output; try a different diagnostic; if you need to wait, use run_in_background with a bounded loop that exits on change or at an explicit deadline; or report the situation to the user.`
}

/** 执行后检查：本次结果与之前连续相同达到阈值时返回提醒正文，否则返回 null */
export function getShellPollingReminder(
  messages: readonly Message[],
  toolName: string,
  command: string,
  resultText: string,
): string | null {
  if (!isShellPollingGuardedTool(toolName)) return null
  const total =
    countPriorIdenticalPolls(messages, toolName, command, resultText) + 1
  if (total < SHELL_POLLING_REMINDER_THRESHOLD) return null
  return `${toolName} has now run essentially the same command (ignoring sleep durations) ${total} times in a row with identical output. Identical output alone does not establish whether a write made progress. For status polling, do not keep repeating the check or just lengthen the sleep: verify whether the producing process, background task, or device is still alive, try a different diagnostic, or report the situation to the user.${
    hasShellSleepWait(command)
      ? ` After ${SHELL_POLLING_BLOCK_THRESHOLD} identical results in a row, confirmed read-only sleep-and-check repeats may be blocked; successful writes and uncertain command forms are not blocked by this guard.`
      : ''
  }`
}
