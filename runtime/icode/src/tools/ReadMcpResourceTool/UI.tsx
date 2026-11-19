export function renderToolUseMessage(input: Partial<{ server?: string; uri?: string }>): string | null { return input?.uri ?? input?.server ?? null }
export function userFacingName(): string { return "ReadMcpResource" }
export function renderToolResultMessage(): null { return null }
