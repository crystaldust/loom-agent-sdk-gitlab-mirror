import { homedir } from 'os'
import { isAbsolute, join, relative, sep } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getProjectConfigDirname } from '../../utils/projectConfigDirname.js'

// In its own file to avoid circular dependencies
export const FILE_EDIT_TOOL_NAME = 'Edit'

// Permission pattern for granting session-level access to the project's .claude/ folder
export const LOOM_FOLDER_PERMISSION_PATTERN = '/.loom/**'

// Permission pattern for granting session-level access to the global ~/.loom/ folder
export const GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN = '~/.loom/**'

/** The project config folder actually used by this CLI process. */
export function getProjectConfigFolderPermissionPattern(): string {
  return getProjectConfigDirname() === '.loom'
    ? '/.loom/**'
    : LOOM_FOLDER_PERMISSION_PATTERN
}

/** Preserve home-relative rules, and use a root-relative rule for custom homes. */
export function getGlobalConfigFolderPermissionPattern(): string {
  const configHome = getClaudeConfigHomeDir()
  const userHome = homedir()
  if (configHome === join(userHome, '.loom')) {
    return GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN
  }
  if (configHome.startsWith(userHome + sep)) {
    return `~/${relative(userHome, configHome).split(sep).join('/')}/**`
  }
  if (isAbsolute(configHome)) {
    const posixPath = configHome
      .replaceAll('\\', '/')
      .replace(/^([A-Za-z]):\//, (_whole, drive: string) => `/${drive.toLowerCase()}/`)
    return `/${posixPath}/**`
  }
  return GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN
}

export const FILE_UNEXPECTEDLY_MODIFIED_ERROR =
  'File has been unexpectedly modified. Read it again before attempting to write it.'
