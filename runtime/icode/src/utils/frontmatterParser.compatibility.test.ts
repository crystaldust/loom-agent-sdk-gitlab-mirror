import { describe, expect, it } from 'bun:test'
import { parseFrontmatter } from './frontmatterParser.js'

function parseHeader(header: string): Record<string, unknown> {
  return parseFrontmatter(`---\n${header}\n---\nSkill body.`).frontmatter
}

describe('legacy frontmatter recovery', () => {
  it('preserves a false invocation flag and comments while recovering a colon description', () => {
    expect(parseHeader([
      'name: actual-command # command name',
      'description: example: read and summarize',
      'user-invocable: false # model only',
    ].join('\n'))).toEqual({
      name: 'actual-command',
      description: 'example: read and summarize',
      'user-invocable': false,
    })
  })

  it('preserves valid arrays and objects rather than turning invalid names into strings', () => {
    expect(parseHeader([
      'name: [invalid-name]',
      'description: example: read and summarize',
      'hooks: { nested: true }',
      'allowed-tools: [Read, Grep]',
    ].join('\n'))).toEqual({
      name: ['invalid-name'],
      description: 'example: read and summarize',
      hooks: { nested: true },
      'allowed-tools': ['Read', 'Grep'],
    })
  })

  it('retains anchors, aliases, merge keys and multiline values in their original context', () => {
    expect(parseHeader([
      'defaults: &defaults',
      '  user-invocable: false',
      'command: &command actual-command',
      'name: *command',
      '<<: *defaults',
      'description: example: read and summarize',
      'allowed-tools: [',
      '  Read,',
      '  Grep',
      ']',
      'when_to_use: |',
      '  Read the repository.',
      '  Keep the result concise.',
    ].join('\n'))).toEqual({
      defaults: { 'user-invocable': false },
      command: 'actual-command',
      name: 'actual-command',
      'user-invocable': false,
      description: 'example: read and summarize',
      'allowed-tools': ['Read', 'Grep'],
      when_to_use: 'Read the repository.\nKeep the result concise.\n',
    })
  })

  it.each(['**/*.{ts,tsx}', '[unclosed', '@reserved', 'example: read'])(
    'still restores the legacy unquoted value %s',
    value => {
      expect(parseHeader(`name: actual-command\ndescription: ${value}`)).toEqual({
        name: 'actual-command',
        description: value,
      })
    },
  )

  it('recovers multiple independent legacy values without changing valid scalar types', () => {
    expect(parseHeader([
      'name: 2',
      'description: example: read',
      'paths: **/*.ts',
      'user-invocable: false # model only',
      'when_to_use: example: inspect',
    ].join('\n'))).toEqual({
      name: 2,
      description: 'example: read',
      paths: '**/*.ts',
      'user-invocable': false,
      when_to_use: 'example: inspect',
    })
  })

  it('keeps the existing failure policy when a multiline value cannot be recovered safely', () => {
    expect(parseHeader([
      'name: actual-command',
      'description: example: read',
      'broken: [',
      '  still unclosed',
      'user-invocable: false # model only',
    ].join('\n'))).toEqual({})
  })
})
