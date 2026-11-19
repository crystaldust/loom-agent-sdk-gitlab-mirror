export function renderToolUseMessage(input: Partial<{ setting?: string }>): string | null { return input?.setting ?? null }
export function renderToolResultMessage(): null { return null }
export function renderToolUseRejectedMessage(): null { return null }
