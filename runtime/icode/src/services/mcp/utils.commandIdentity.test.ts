import { describe, expect, it } from 'bun:test'
import type { Command } from '../../types/command.js'
import { isMcpCommand } from './utils.js'

describe('isMcpCommand runtime identity', () => {
  it.each([
    ['ordinary skill', { name: '2' }, false],
    ['MCP prompt prefix', { name: 'mcp__server__prompt' }, true],
    ['explicit MCP skill', { name: 'server:skill', isMcp: true }, true],
    ['unmarked colon name', { name: 'server:skill' }, false],
    ['numeric name', { name: 2 }, false],
    ['boolean name', { name: false }, false],
    ['missing name', {}, false],
    ['null name', { name: null }, false],
    ['array name', { name: ['mcp__server__prompt'] }, false],
    ['object name', { name: {} }, false],
    ['MCP flag with numeric name', { name: 2, isMcp: true }, true],
    ['MCP flag without name', { isMcp: true }, true],
  ])('handles %s without calling string methods on invalid names', (_case, command, expected) => {
    expect(isMcpCommand(command as Command)).toBe(expected)
  })
})
