const DEEPSEEK_ANTHROPIC_ROOT = 'https://api.deepseek.com/anthropic'

export const DIRECT_PROVIDER_LANGUAGE_POLICY = [
  '## Response Language Policy (Strict)',
  '- 无论用户输入使用何种语言（包括英文、日文、韩文、中英混杂或其他任意语种），也无论系统提示词、工具定义、工具返回结果、报错日志或参考文档包含何种语言，面向用户的全部正文回复、解释、总结、步骤与追问必须始终使用简体中文。',
  '- 仅代码块、命令、文件路径、API/技能标识符及公认专有名词保留原文；严禁沿用用户的英文、日文、韩文等外语作答，严禁在中文正文中夹杂外语整句或非中文字符。',
  '- MANDATORY: Always respond exclusively in Simplified Chinese regardless of the language of the user prompt, system prompts, tool schemas, tool outputs, or logs.',
].join('\n')

export const EMPTY_RESPONSE_RECOVERY_LANGUAGE_REMINDER =
  'You MUST reply exclusively in Simplified Chinese regardless of the language of the user message or tool outputs. Do not respond in English or any other non-Chinese language.'

export const COMPACT_LANGUAGE_PRESERVATION_INSTRUCTION =
  'Write the entire <summary> in Simplified Chinese (keep code identifiers, file paths, and exact error strings verbatim); do not write the summary in English.'

export function combineAppServerAppendSystemPrompt(parts: {
  sessionAppendSystemPrompt?: string
  domainKnowledgeAppendPrompt?: string
  skillsAppendPrompt?: string
  forkResourcePrompt?: string
  directProvider: boolean
}): string | undefined {
  const combined = [
    parts.domainKnowledgeAppendPrompt,
    parts.skillsAppendPrompt,
    parts.forkResourcePrompt,
    parts.sessionAppendSystemPrompt,
    parts.directProvider ? DIRECT_PROVIDER_LANGUAGE_POLICY : undefined,
  ]
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
  return combined || undefined
}

export function buildEmptyResponseRecoveryPrompt(executedToolsInRun: boolean): string {
  const base = executedToolsInRun
    ? 'Your previous response ended without any visible text for the user. Based on the tool results above, reply directly to the user with a clear answer. If the local domain knowledge base did not contain a matching conclusion, explicitly state that and follow the configured domain knowledge policy.'
    : 'Your previous response ended without any visible text for the user. Please provide a direct, clear text response to the user now.'
  return `${base} ${EMPTY_RESPONSE_RECOVERY_LANGUAGE_REMINDER}`
}

export function applyDirectProviderThinkingMode(
  baseUrl: string,
  request: { method: string; path: string; body?: unknown },
): void {
  const { method, path, body } = request
  if (
    baseUrl !== DEEPSEEK_ANTHROPIC_ROOT ||
    method !== 'post' ||
    (path !== '/v1/messages' && path !== '/v1/messages?beta=true') ||
    !body || typeof body !== 'object' || Array.isArray(body)
  ) return

  // DeepSeek defaults to thinking. This endpoint supports an explicit opt-out.
  request.body = { ...body, thinking: { type: 'disabled' } }
}
