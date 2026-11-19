export function renderCreateToolUseMessage(input: Partial<{ cron?: string }>): string | null { return input?.cron ?? null }
export function renderCreateResultMessage(): null { return null }
export function renderDeleteToolUseMessage(input: Partial<{ id?: string }>): string | null { return input?.id ?? null }
export function renderDeleteResultMessage(): null { return null }
export function renderListToolUseMessage(): null { return null }
export function renderListResultMessage(): null { return null }
