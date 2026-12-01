/** 为绘图权限冒烟逐次返回工具调用，验证正式设计目录和 Bash 的额外审批。 */
import { join } from 'node:path'

export const mockDrawingToolProbePrompt = '验证项目绘图的工具权限。'
export const mockDrawingToolProbeResult = '绘图工具权限检查已完成。'

export function nextDrawingToolProbe(
  projectRoot: string,
  availableTools: readonly { name?: string }[] | undefined,
  fileStage: string | undefined,
  previousResult: { is_error?: boolean } | undefined,
) {
  const tools = [
    { name: 'Write', input: { file_path: join(projectRoot, 'write-probe.json'), content: 'blocked' } },
    { name: 'Edit', input: { file_path: join(projectRoot, 'edit-probe.json'), old_string: 'original', new_string: 'blocked' } },
    { name: 'Bash', input: { command: 'pwd' } },
  ].filter(({ name }) => availableTools?.some(tool => tool.name === name))
  const previous = tools.findIndex(({ name }) => fileStage === `probe-${name}`)
  const tool = tools[previous + 1]
  if (tool && (!previousResult || previousResult.is_error)) return { tool }
  return { text: previousResult?.is_error ? mockDrawingToolProbeResult : '绘图工具获得了额外权限。' }
}
