/** Runtime 直连和 Docker 宿主代理共用的 DeepSeek 请求策略。 */
export const DEEPSEEK_ANTHROPIC_ROOT = 'https://api.deepseek.com/anthropic'

export function isAnthropicMessagesPath(path: string): boolean {
  return path === '/v1/messages' || path === '/v1/messages?beta=true'
}

export function applyDirectProviderThinkingMode(
  baseUrl: string,
  request: { method: string; path: string; body?: unknown },
  enabled = false,
): void {
  const { method, path, body } = request
  if (
    (!enabled && baseUrl !== DEEPSEEK_ANTHROPIC_ROOT) ||
    method.toLowerCase() !== 'post' ||
    !isAnthropicMessagesPath(path) ||
    !body || typeof body !== 'object' || Array.isArray(body)
  ) return

  // 官方端点默认开启思考。开启思考的生成请求由 Runtime 选择，辅助调用仍走默认策略。
  if (enabled) {
    const { temperature: _temperature, ...generationBody } = body as Record<string, unknown>
    request.body = { ...generationBody, thinking: { type: 'enabled' } }
  } else {
    request.body = { ...body, thinking: { type: 'disabled' } }
  }
}
