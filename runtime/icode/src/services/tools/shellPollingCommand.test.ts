import { describe, expect, spyOn, test } from 'bun:test'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as powerShellParser from '../../utils/powershell/parser.js'
import type { ParsedPowerShellCommand } from '../../utils/powershell/parser.js'
import {
  hasShellSleepWait,
  isReadOnlyShellPollingCommand,
  normalizeShellPollingCommand,
} from './shellPollingCommand.js'

describe('shell polling command identity', () => {
  test('normalizes only the complete leading wait and preserves the rest verbatim', () => {
    expect(normalizeShellPollingCommand('sleep 2s && tail -n 5 log')).toBe(
      'sleep && tail -n 5 log',
    )
    expect(normalizeShellPollingCommand('sleep 15; cat a.txt')).toBe(
      normalizeShellPollingCommand('sleep 30; cat a.txt'),
    )
    expect(normalizeShellPollingCommand('  sleep 0.01;\tcat "a  b"')).toBe(
      '  sleep;\tcat "a  b"',
    )
    expect(normalizeShellPollingCommand('sleep 1; echo "a  b"')).not.toBe(
      normalizeShellPollingCommand('sleep 1; echo "a b"'),
    )
    expect(normalizeShellPollingCommand('sleep 1; echo "sleep 2"')).not.toBe(
      normalizeShellPollingCommand('sleep 1; echo "sleep 3"'),
    )
  })

  test.each([
    "printf '%s\\n' 'sleep 1 seconds' >> plans.txt",
    'echo "Start-Sleep 1"',
    'echo "timeout /t 1"',
    'cat sleep.txt',
    '"sleep" 1; cat output',
    'env sleep 1; cat output',
    'if true; then sleep 1; fi',
    '$(sleep 1); cat output',
    'sleep "$SECONDS"; cat output',
    'sleep 1$(echo 2); cat output',
    'sleep 1 > marker; cat output',
    'sleep 1 --help; cat output',
    'sleep 1 2; cat output',
    'sleep 1 | cat output',
    'sleep 1 & cat output',
    'sleep 1\ncat output',
    'sleep 1\n',
    'sleep 1\r',
  ])('keeps unconfirmed forms unchanged: %s', command => {
    expect(hasShellSleepWait(command)).toBe(false)
    expect(normalizeShellPollingCommand(command)).toBe(command)
  })

  test('quoted duration data no longer collapses into one polling command', () => {
    expect(
      normalizeShellPollingCommand("printf '%s\\n' 'sleep 1 seconds' >> plans.txt"),
    ).not.toBe(
      normalizeShellPollingCommand("printf '%s\\n' 'sleep 2 seconds' >> plans.txt"),
    )
  })

  test('recognizes the bounded PowerShell and Windows wait syntax', () => {
    expect(normalizeShellPollingCommand('Start-Sleep -Seconds 10; Get-Content x')).toBe(
      normalizeShellPollingCommand('Start-Sleep 30; Get-Content x'),
    )
    expect(normalizeShellPollingCommand('Start-Sleep -Milliseconds 500; gc x')).toBe(
      'Start-Sleep; gc x',
    )
    expect(hasShellSleepWait('Start-Sleep -s 10; Get-Content x')).toBe(true)
    expect(hasShellSleepWait('Start-Sleep -m 10; Get-Content x')).toBe(true)
    expect(normalizeShellPollingCommand('timeout /t 10 & type x')).toBe(
      'timeout /t & type x',
    )
    expect(hasShellSleepWait('timeout 10 cat x')).toBe(false)
    expect(hasShellSleepWait('Start-Sleep -Seconds $wait; Get-Content x')).toBe(false)
  })
})

describe('read-only polling gate', () => {
  test('accepts the original sleep, wc, cat, echo check including Windows path data', async () => {
    const file = 'C:\\Users\\u\\AppData\\Local\\Temp\\loom\\task.output'
    expect(await isReadOnlyShellPollingCommand(
      'Bash',
      `sleep 30; wc -c "${file}"; cat "${file}"; echo ---end---`,
    )).toBe(true)
  })

  test('identical stdout from a progressing write cannot authorize blocking', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-polling-command-'))
    const command = "sleep 0.01; printf '%s\\n' job >> processed.txt"
    try {
      const first = spawnSync('bash', ['-c', command], { cwd: directory, encoding: 'utf8' })
      const second = spawnSync('bash', ['-c', command], { cwd: directory, encoding: 'utf8' })
      expect(first.status).toBe(0)
      expect(second.status).toBe(0)
      expect(first.stdout).toBe(second.stdout)
      expect(readFileSync(join(directory, 'processed.txt'), 'utf8')).toBe('job\njob\n')
      expect(await isReadOnlyShellPollingCommand('Bash', command)).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test.each([
    'sleep 1; echo job >> processed.txt',
    'sleep 1; touch output',
    'sleep 1; curl -X POST https://example.invalid/jobs',
    'sleep 1; unknown-queue-consumer',
    'sleep 1; cat "$(touch output)"',
    'sleep 1; while true; do cat output; done',
    'sleep 1; cat output\nrm output',
    'Start-Sleep 1; Get-Content output',
  ])('does not prove a Bash command read-only: %s', async command => {
    expect(await isReadOnlyShellPollingCommand('Bash', command)).toBe(false)
  })

  test('Windows timeout remains reminder-only without a matching read-only validator', async () => {
    expect(await isReadOnlyShellPollingCommand('Bash', 'timeout /t 10 & type x')).toBe(false)
    expect(await isReadOnlyShellPollingCommand('PowerShell', 'timeout /t 10; Get-Content x')).toBe(false)
    expect(await isReadOnlyShellPollingCommand('Read', 'sleep 1; cat x')).toBe(false)
    expect(await isReadOnlyShellPollingCommand('Bash', 'cat x')).toBe(false)
  })
})

// These fixtures match the native parser's returned AST shape; they do not
// claim that PowerShell is installed or that a real PowerShell process ran.
function powerShellFixture(command: string, followingName = 'Get-Content'): ParsedPowerShellCommand {
  return {
    valid: true,
    errors: [],
    originalCommand: command,
    variables: [],
    hasStopParsing: false,
    statements: [
      {
        statementType: 'PipelineAst',
        text: 'Start-Sleep -Seconds 10',
        redirections: [],
        commands: [{
          name: 'Start-Sleep',
          nameType: 'cmdlet',
          elementType: 'CommandAst',
          args: ['-Seconds', '10'],
          elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
          text: 'Start-Sleep -Seconds 10',
        }],
      },
      {
        statementType: 'PipelineAst',
        text: `${followingName} x`,
        redirections: [],
        commands: [{
          name: followingName,
          nameType: 'cmdlet',
          elementType: 'CommandAst',
          args: ['x'],
          elementTypes: ['StringConstant', 'StringConstant'],
          text: `${followingName} x`,
        }],
      },
    ],
  }
}

describe('PowerShell read-only polling with native-parser result fixtures', () => {
  test('validates the complete AST through the existing read-only rules', async () => {
    const command = 'Start-Sleep -Seconds 10; Get-Content x'
    const parse = spyOn(powerShellParser, 'parsePowerShellCommand').mockResolvedValue(
      powerShellFixture(command),
    )
    try {
      expect(await isReadOnlyShellPollingCommand('PowerShell', command)).toBe(true)
      expect(parse).toHaveBeenCalledWith(command)
    } finally {
      parse.mockRestore()
    }
  })

  test.each(['Add-Content', 'Set-Content', 'Remove-Item'])(
    'does not block a wait followed by %s',
    async followingName => {
      const command = `Start-Sleep -Seconds 10; ${followingName} x`
      const parse = spyOn(powerShellParser, 'parsePowerShellCommand').mockResolvedValue(
        powerShellFixture(command, followingName),
      )
      try {
        expect(await isReadOnlyShellPollingCommand('PowerShell', command)).toBe(false)
      } finally {
        parse.mockRestore()
      }
    },
  )

  test.each(['redirection', 'complex', 'using', 'requires', 'invalid'] as const)(
    'uncertain or writing AST stays reminder-only: %s',
    async kind => {
      const command = 'Start-Sleep -Seconds 10; Get-Content x'
      const parsed = powerShellFixture(command)
      if (kind === 'redirection') parsed.statements[1]!.redirections.push({
        operator: '>', target: 'out.txt', isMerging: false,
      })
      if (kind === 'complex') parsed.statements[1]!.statementType = 'FunctionDefinitionAst'
      if (kind === 'using') parsed.hasUsingStatements = true
      if (kind === 'requires') parsed.hasScriptRequirements = true
      if (kind === 'invalid') parsed.valid = false
      const parse = spyOn(powerShellParser, 'parsePowerShellCommand').mockResolvedValue(parsed)
      try {
        expect(await isReadOnlyShellPollingCommand('PowerShell', command)).toBe(false)
      } finally {
        parse.mockRestore()
      }
    },
  )

  test('unavailable parser cannot turn a reminder into a block', async () => {
    const parse = spyOn(powerShellParser, 'parsePowerShellCommand').mockRejectedValue(
      new Error('PowerShell is not available'),
    )
    try {
      expect(await isReadOnlyShellPollingCommand(
        'PowerShell', 'Start-Sleep -Seconds 10; Get-Content x',
      )).toBe(false)
    } finally {
      parse.mockRestore()
    }
  })
})
