import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  IdentitySystemPromptFileError,
  appendIdentitySystemPrompt,
  readIdentitySystemPromptFile,
} from './identitySystemPrompt.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('identity system prompt', () => {
  it('reads a non-empty identity prompt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-identity-'))
    dirs.push(dir)
    const file = join(dir, 'identity.md')
    writeFileSync(file, 'LOOM_ID', 'utf8')

    expect(readIdentitySystemPromptFile(file)).toBe('LOOM_ID')
  })

  it('rejects missing identity files with a stable error code', () => {
    expect(() => readIdentitySystemPromptFile('/missing/loom-identity.md')).toThrow(
      IdentitySystemPromptFileError,
    )
    try {
      readIdentitySystemPromptFile('/missing/loom-identity.md')
    } catch (error) {
      expect((error as IdentitySystemPromptFileError).code).toBe('identity_prompt_error')
    }
  })

  it('rejects blank identity files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-identity-'))
    dirs.push(dir)
    const file = join(dir, 'identity.md')
    writeFileSync(file, '  \n', 'utf8')

    expect(() => readIdentitySystemPromptFile(file)).toThrow('identity system prompt file is empty')
  })

  it.each([
    ['default', ['DEFAULT', 'USER_APPEND']],
    ['custom', ['CUSTOM', 'USER_APPEND']],
    ['agent', ['AGENT', 'USER_APPEND']],
    ['proactive', ['DEFAULT', 'AGENT', 'USER_APPEND']],
    ['coordinator', ['USER_APPEND']],
    ['override', ['OVERRIDE']],
  ] as const)('appends identity once at the end for %s prompt parts', (_branch, parts) => {
    const prompt = appendIdentitySystemPrompt(parts, 'LOOM_ID')

    expect(prompt.at(-1)).toBe('LOOM_ID')
    expect(prompt.filter(part => part === 'LOOM_ID')).toHaveLength(1)
  })
})
