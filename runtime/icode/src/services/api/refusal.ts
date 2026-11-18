import type { BetaStopReason } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { emitUserNotice } from '../../utils/userNotice.js'
import { contentFilterNotice } from './errorNotice.js'
import { getErrorMessageIfRefusal } from './errors.js'
import type { NonNullableUsage } from './logging.js'

/** 同一拒绝出口供流式与非流式使用；后台查询不向主会话发终态通知。 */
export function* yieldRefusalResponse(
  stopReason: BetaStopReason | null,
  options: { querySource: string; agentId?: string },
  rejectedUsage?: { usage: NonNullableUsage; model: string },
) {
  const message = getErrorMessageIfRefusal(stopReason)
  if (!message) return
  if (rejectedUsage) {
    message.message.usage = rejectedUsage.usage
    message.message.model = rejectedUsage.model
  }
  if (!options.agentId && (options.querySource === 'sdk' || options.querySource.startsWith('repl_main_thread'))) {
    // QueryEngine 不透传任意 system 帧；统一通知出口负责 daemon 队列与 TUI 分派。
    emitUserNotice(contentFilterNotice())
  }
  yield message
}
