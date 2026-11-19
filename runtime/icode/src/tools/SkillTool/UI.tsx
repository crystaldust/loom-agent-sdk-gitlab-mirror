export function renderToolResultMessage(): null {
  return null
}

export function renderToolUseMessage(
  { skill }: Partial<{ skill?: string }>,
): string | null {
  return skill ?? null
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
