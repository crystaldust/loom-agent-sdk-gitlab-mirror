export function BackgroundHint(): null {
  return null
}

export function renderToolUseMessage(input: Partial<{ command?: string; description?: string }>): string | null {
  return input.description || input.command || null
}

export function renderToolUseProgressMessage(): null {
  return null
}

export function renderToolUseQueuedMessage(): null {
  return null
}

export function renderToolResultMessage(): null {
  return null
}

export function renderToolUseErrorMessage(): null {
  return null
}
