import {
  getShellCapabilitySnapshot,
  type InputDefaultResolution,
} from './shellCapabilities.js'

/**
 * Resolve the default shell for input-box `!` commands.
 *
 * An explicit settings.defaultShell is preserved even when unavailable so the
 * input path can report an actionable error. Without a setting, the initialized
 * capability snapshot follows the model primary (PowerShell first on Windows,
 * Bash elsewhere). Hook defaults are a separate compatibility contract.
 */
export function resolveDefaultShell(): InputDefaultResolution {
  return getShellCapabilitySnapshot().inputDefault
}
