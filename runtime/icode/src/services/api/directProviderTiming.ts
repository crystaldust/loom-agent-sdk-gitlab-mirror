import { APIConnectionTimeoutError } from '@anthropic-ai/sdk/error'
import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'

type TimeoutStage = 'response headers' | 'first content' | 'stream idle'

export class DirectProviderTimeoutError extends APIConnectionTimeoutError {
  constructor(stage: TimeoutStage, timeoutMs: number) {
    super({ message: `Model ${stage} timeout after ${timeoutMs}ms` })
  }
}

export class DirectProviderRequestTiming {
  readonly #controller = new AbortController()
  readonly signal: AbortSignal
  #started = false
  #retryDeadline?: number
  #firstContentTimer?: ReturnType<typeof setTimeout>
  #retryTimer?: ReturnType<typeof setTimeout>

  constructor(
    signal: AbortSignal,
    private readonly firstContentMs?: number,
    private readonly retryBudgetMs?: number,
  ) {
    this.signal = AbortSignal.any([signal, this.#controller.signal])
  }

  begin(): void {
    if (this.#started) return
    this.#started = true
    if (this.retryBudgetMs !== undefined) {
      this.#retryDeadline = performance.now() + this.retryBudgetMs
    }
    const firstContentMs = this.firstContentMs
    if (firstContentMs !== undefined) {
      this.#firstContentTimer = setTimeout(() => {
        this.#controller.abort(new DirectProviderTimeoutError('first content', firstContentMs))
      }, firstContentMs)
    }
  }

  get waitingForFirstContent(): boolean {
    return this.#firstContentTimer !== undefined
  }

  get hasRetryBudget(): boolean {
    return this.retryBudgetMs !== undefined
  }

  canRetry(delayMs = 0): boolean {
    return this.#retryDeadline === undefined || performance.now() + delayMs < this.#retryDeadline
  }

  watchRetry(cause: unknown): void {
    if (this.#retryDeadline === undefined) return
    clearTimeout(this.#retryTimer)
    const remaining = Math.ceil(this.#retryDeadline - performance.now())
    if (remaining <= 0) {
      this.#controller.abort(cause)
      return
    }
    this.#retryTimer = setTimeout(() => this.#controller.abort(cause), remaining)
  }

  stopWatching(): void {
    clearTimeout(this.#firstContentTimer)
    clearTimeout(this.#retryTimer)
    this.#firstContentTimer = undefined
    this.#retryTimer = undefined
  }
}

export function isDirectProviderContentEvent(event: BetaRawMessageStreamEvent, thinkingEnabled = false): boolean {
  if (event.type === 'content_block_start') {
    const block = event.content_block
    if (block.type === 'text') return typeof block.text === 'string' && block.text.length > 0
    if (block.type === 'thinking') return thinkingEnabled && typeof block.thinking === 'string' && block.thinking.length > 0
    // The provider has begun generating a tool invocation, even if its input is empty.
    return block.type === 'tool_use' || block.type === 'server_tool_use'
  }
  if (event.type !== 'content_block_delta') return false
  const delta = event.delta
  if (delta.type === 'text_delta') return typeof delta.text === 'string' && delta.text.length > 0
  if (delta.type === 'thinking_delta') {
    return thinkingEnabled && typeof delta.thinking === 'string' && delta.thinking.length > 0
  }
  return delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json.length > 0
}
