import { BASH_TOOL_NAME } from '../../tools/BashTool/toolName.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/PowerShellTool/toolName.js'
import type { Tools } from '../../Tool.js'
import {
  getShellCapabilitySnapshot,
  type ShellCapabilitySnapshot,
} from './shellCapabilities.js'

export const SHELL_TOOL_NAMES: string[] = [BASH_TOOL_NAME, POWERSHELL_TOOL_NAME]

export function isShellToolAvailable(
  name: 'Bash' | 'PowerShell',
  snapshot: ShellCapabilitySnapshot = getShellCapabilitySnapshot(),
): boolean {
  return name === BASH_TOOL_NAME
    ? snapshot.bash.available
    : snapshot.powershell.available && snapshot.powershell.toolEnabled
}

export function filterUnavailableShellTools(
  tools: Tools,
  snapshot: ShellCapabilitySnapshot = getShellCapabilitySnapshot(),
): Tools {
  return tools.filter(
    tool =>
      !SHELL_TOOL_NAMES.includes(tool.name) ||
      isShellToolAvailable(tool.name as 'Bash' | 'PowerShell', snapshot),
  )
}
