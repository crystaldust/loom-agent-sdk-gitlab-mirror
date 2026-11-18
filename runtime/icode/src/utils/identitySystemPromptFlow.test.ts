import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const srcRoot = resolve(import.meta.dir, '..')

function source(path: string): string {
  return readFileSync(resolve(srcRoot, path), 'utf8')
}

describe('identity system prompt execution topology', () => {
  it.each([
    'QueryEngine.ts',
    'Tool.ts',
    'cli/print.ts',
    'screens/REPL.tsx',
    'screens/ResumeConversation.tsx',
    'utils/queryContext.ts',
    'utils/analyzeContext.ts',
    'commands/context/context-noninteractive.ts',
    'commands/compact/compact.ts',
    'tools/AgentTool/AgentTool.tsx',
    'tools/AgentTool/runAgent.ts',
    'tools/AgentTool/resumeAgent.ts',
  ])('%s carries identitySystemPrompt explicitly', path => {
    expect(source(path).includes('identitySystemPrompt')).toBe(true)
  })
})
