import { GENERAL_PURPOSE_AGENT } from './built-in/generalPurposeAgent.js'
import { getAgentColor } from './agentColorManager.js'

export function AgentPromptDisplay(): null {
  return null
}

export function AgentResponseDisplay(): null {
  return null
}

export function renderToolResultMessage(): null {
  return null
}

export function renderToolUseMessage(
  { description }: Partial<{ description?: string }>,
): string | null {
  return description ?? null
}

export function renderToolUseTag(): null {
  return null
}

export function renderToolUseProgressMessage(): null {
  return null
}

export function renderToolUseRejectedMessage(): null {
  return null
}

export function renderToolUseErrorMessage(): null {
  return null
}

export function renderGroupedAgentToolUse(): null {
  return null
}

export function userFacingName(
  input: Partial<{ subagent_type?: string }> | undefined,
): string {
  if (input?.subagent_type && input.subagent_type !== GENERAL_PURPOSE_AGENT.agentType) {
    if (input.subagent_type === 'worker') {
      return 'Agent'
    }
    return input.subagent_type
  }
  return 'Agent'
}

export function userFacingNameBackgroundColor(
  input: Partial<{ subagent_type?: string }> | undefined,
): string | undefined {
  if (!input?.subagent_type) return undefined
  return getAgentColor(input.subagent_type)
}

export function extractLastToolInfo(): null {
  return null
}
