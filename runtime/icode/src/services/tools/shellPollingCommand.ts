/**
 * LOOM PATCH: polling identity recognizes only a complete, simple wait at the
 * start of a command. Quoted data and the remaining command stay byte-for-byte
 * intact; unsupported shell forms are left to the normal tool permission path.
 */
import { commandHasAnyCd } from '../../tools/BashTool/bashPermissions.js'
import { checkReadOnlyConstraints } from '../../tools/BashTool/readOnlyValidation.js'
import { BASH_TOOL_NAME } from '../../tools/BashTool/toolName.js'
import {
  isProvablySafeStatement,
  isReadOnlyCommand,
} from '../../tools/PowerShellTool/readOnlyValidation.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/PowerShellTool/toolName.js'
import { parsePowerShellCommand } from '../../utils/powershell/parser.js'

type LeadingWait = {
  kind: 'sleep' | 'start-sleep' | 'timeout'
  normalized: string
}

// Only a complete wait followed by a sequential separator (or end of input)
// qualifies. Arguments, redirections, substitutions and background/pipeline
// syntax are not inferred from a partial match. Windows cmd's `&` is supported
// for identity only; timeout /t has no read-only proof below.
function leadingWait(command: string): LeadingWait | null {
  // Multiline shell syntax needs a full parser; do not infer command boundaries
  // from it (including JavaScript `$` matching before a final line terminator).
  if (/[\r\n]/.test(command)) return null
  const sleep = /^([ \t]*)sleep[ \t]+(?:\d+(?:\.\d+)?|\.\d+)[smhd]?(?=[ \t]*(?:;|&&|$))/.exec(command)
  if (sleep) {
    return {
      kind: 'sleep',
      normalized: `${sleep[1]}sleep${command.slice(sleep[0].length)}`,
    }
  }
  const powerShell = /^([ \t]*)Start-Sleep(?:[ \t]+-(?:Seconds|Milliseconds|s|m))?[ \t]+(?:\d+(?:\.\d+)?|\.\d+)(?=[ \t]*(?:;|&&|$))/i.exec(command)
  if (powerShell) {
    return {
      kind: 'start-sleep',
      normalized: `${powerShell[1]}Start-Sleep${command.slice(powerShell[0].length)}`,
    }
  }
  const timeout = /^([ \t]*)timeout[ \t]+\/t[ \t]+\d+(?=[ \t]*(?:;|&|$))/i.exec(command)
  if (timeout) {
    return {
      kind: 'timeout',
      normalized: `${timeout[1]}timeout /t${command.slice(timeout[0].length)}`,
    }
  }
  return null
}

export function normalizeShellPollingCommand(command: string): string {
  return leadingWait(command)?.normalized ?? command
}

export function hasShellSleepWait(command: string): boolean {
  return leadingWait(command) !== null
}

/**
 * A repeated output is not proof that a command made no progress. Hard blocking
 * additionally requires the existing shell-specific validator to prove that
 * the entire command is read-only. Unknown syntax and parser failures therefore
 * remain reminder-only, without changing normal tool permissions.
 */
export async function isReadOnlyShellPollingCommand(
  toolName: string,
  command: string,
): Promise<boolean> {
  const wait = leadingWait(command)
  if (!wait || wait.kind === 'timeout') return false
  try {
    if (toolName === BASH_TOOL_NAME) {
      if (wait.kind !== 'sleep') return false
      return checkReadOnlyConstraints(
        { command },
        commandHasAnyCd(command),
      ).behavior === 'allow'
    }
    if (toolName === POWERSHELL_TOOL_NAME) {
      const parsed = await parsePowerShellCommand(command)
      // isReadOnlyCommand is normally reached after permission-layer syntax
      // checks. Keep that boundary here too rather than trusting a command list
      // extracted from control flow or a script that loads external modules.
      return parsed.valid &&
        !parsed.hasUsingStatements &&
        !parsed.hasScriptRequirements &&
        parsed.statements.every(isProvablySafeStatement) &&
        isReadOnlyCommand(command, parsed)
    }
  } catch {
    // Failure to prove read-only must never introduce a policy rejection.
    return false
  }
  return false
}
