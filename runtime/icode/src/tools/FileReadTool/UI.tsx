import { getDisplayPath } from '../../utils/file.js'
import { getPlansDirectory } from '../../utils/plans.js'
import { getTaskOutputDir } from '../../utils/task/diskOutput.js'
import type { Input, Output } from './FileReadTool.js'

function getAgentOutputTaskId(filePath: string): string | null {
  const prefix = `${getTaskOutputDir()}/`
  const suffix = '.output'
  if (filePath.startsWith(prefix) && filePath.endsWith(suffix)) {
    const taskId = filePath.slice(prefix.length, -suffix.length)
    if (taskId.length > 0 && taskId.length <= 20 && /^[a-zA-Z0-9_-]+$/.test(taskId)) {
      return taskId
    }
  }
  return null
}

export function renderToolUseMessage(
  { file_path }: Partial<Input>,
  { verbose }: { verbose: boolean },
): string | null {
  if (!file_path) return null
  if (getAgentOutputTaskId(file_path)) return ''
  return verbose ? file_path : getDisplayPath(file_path)
}

export function renderToolUseTag(): null {
  return null
}

export function renderToolResultMessage(_output: Output): null {
  return null
}

export function renderToolUseErrorMessage(): null {
  return null
}

export function userFacingName(input: Partial<Input> | undefined): string {
  if (input?.file_path?.startsWith(getPlansDirectory())) {
    return 'Reading Plan'
  }
  if (input?.file_path && getAgentOutputTaskId(input.file_path)) {
    return 'Read agent output'
  }
  return 'Read'
}

export function getToolUseSummary(input: Partial<Input> | undefined): string | null {
  if (!input?.file_path) return null
  const agentTaskId = getAgentOutputTaskId(input.file_path)
  if (agentTaskId) return agentTaskId
  return getDisplayPath(input.file_path)
}
