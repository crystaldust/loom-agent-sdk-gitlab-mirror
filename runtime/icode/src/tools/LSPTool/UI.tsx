export function userFacingName(): string { return "LSP" }
export function renderToolUseMessage(input: Partial<{ operation?: string }>): string | null { return input?.operation ?? null }
export function renderToolUseErrorMessage(): null { return null }
export function renderToolResultMessage(): null { return null }
