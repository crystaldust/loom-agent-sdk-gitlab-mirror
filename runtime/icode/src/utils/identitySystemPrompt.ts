import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { asSystemPrompt, type SystemPrompt } from './systemPromptType.js'

export class IdentitySystemPromptFileError extends Error {
  readonly code = 'identity_prompt_error' as const

  constructor(
    readonly file: string,
    cause: unknown,
  ) {
    super(
      `identity system prompt file invalid: ${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
    this.name = 'IdentitySystemPromptFileError'
  }
}

export function readIdentitySystemPromptFile(file: string): string {
  const resolved = resolve(file)
  try {
    const value = readFileSync(resolved, 'utf8')
    if (!value.trim()) throw new Error('identity system prompt file is empty')
    return value
  } catch (error) {
    throw new IdentitySystemPromptFileError(resolved, error)
  }
}

export function appendIdentitySystemPrompt(
  parts: readonly string[],
  identitySystemPrompt?: string,
): SystemPrompt {
  if (!identitySystemPrompt) return asSystemPrompt([...parts])
  return asSystemPrompt([
    ...parts.filter(part => part !== identitySystemPrompt),
    identitySystemPrompt,
  ])
}
