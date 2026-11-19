export interface IntegrationToolInput {
  task: string
  context?: Record<string, unknown>
  target?: Record<string, unknown>
}

export interface MethodCall {
  method: string
  params?: unknown
}

export type IntegrationPromptPayload = {
  prompt: string
  delegatedPrompt: string
  promptMeta: Record<string, unknown>
}

function hasEntries(value: Record<string, unknown> | undefined): value is Record<string, unknown> {
  return value !== undefined && Object.keys(value).length > 0
}

/**
 * 远端集成能力调用固定复用 session/prompt；工具输入仅进入首个 text block，_meta 只做确定性路由。
 */
export function buildIntegrationPrompt(
  sessionId: string,
  capabilityName: string,
  requestId: string,
  input: IntegrationToolInput,
): MethodCall {
  const payload = buildIntegrationPromptPayload(capabilityName, requestId, input)
  return {
    method: "session/prompt",
    params: {
      sessionId,
      prompt: [{ type: "text", text: payload.prompt }],
      _meta: payload.promptMeta,
    },
  }
}

/** 两种正文共用任务块；调用方在 initialize 核验之后选择，降级时保留原文案。 */
export function buildIntegrationPromptPayload(
  capabilityName: string,
  requestId: string,
  input: IntegrationToolInput,
): IntegrationPromptPayload {
  const blocks = [`任务：${input.task}`]
  if (hasEntries(input.context)) blocks.push(`上下文：${JSON.stringify(input.context)}`)
  if (hasEntries(input.target)) blocks.push(`目标：${JSON.stringify(input.target)}`)
  const withInstruction = (instruction: string) => [instruction, ...blocks].join("\n\n")
  return {
    prompt: withInstruction(`请使用已注册的 ${capabilityName} 子智能体处理以下任务；不要改用其他集成能力。`),
    delegatedPrompt: withInstruction(`请直接使用当前可用的 ${capabilityName} 集成工具处理以下任务；不要再寻找或委派给同名子智能体，也不要改用其他集成能力。`),
    promptMeta: {
      "aicoda.tech": {
        integrationCapability: { name: capabilityName, requestId },
      },
    },
  }
}
