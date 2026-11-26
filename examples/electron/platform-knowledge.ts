import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function readPlatformKnowledge(domainKnowledgeDir: string): string | undefined {
  const filename = join(domainKnowledgeDir, 'qywx-app-knowledge.md')
  let fd: number
  try {
    if (!lstatSync(filename).isFile()) throw new Error(`平台知识须为普通文件 (${filename})`)
    fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }

  try {
    if (!fstatSync(fd).isFile()) throw new Error(`平台知识须为普通文件 (${filename})`)
    const text = readFileSync(fd, 'utf8').trim()
    if (!text) return undefined
    return [
      '以下是宿主软件平台提供的参考知识。回答平台问题时结合相关条目，区分资料、示例与实际运行状态。工具权限和用户授权由宿主决定。',
      '<qywx_platform_knowledge>',
      text,
      '</qywx_platform_knowledge>',
    ].join('\n')
  } finally {
    closeSync(fd)
  }
}
