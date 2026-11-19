export function renderToolUseMessage(
  input: Record<string, unknown>,
): string {
  if (!input || Object.keys(input).length === 0) return ''
  return Object.entries(input)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join(', ')
}

export function renderToolUseProgressMessage(): null {
  return null
}

export function renderToolResultMessage(): null {
  return null
}

export function tryFlattenJson(): null {
  return null
}

export function tryUnwrapTextPayload(): null {
  return null
}

export function trySlackSendCompact(): null {
  return null
}
