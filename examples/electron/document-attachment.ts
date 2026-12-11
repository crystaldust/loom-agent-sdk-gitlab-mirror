import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { dockerAttachmentWorkspace } from './docker-attachment'
import type { DockerExecutionTarget } from '@loom/agent-sdk'

// The standalone example cannot import Runtime internals. The boundary test
// exercises this limit against both Runtime document limits.
const MAX_DOCUMENT_SIZE_MIB = 100
function checkDocumentSize(size: number) {
  if (size > MAX_DOCUMENT_SIZE_MIB * 1024 * 1024) throw new Error(`文档超过 ${MAX_DOCUMENT_SIZE_MIB} MiB 上限`)
}

export async function selectDocument(path: string) {
  const source = await realpath(path)
  const info = await lstat(source)
  const extension = extname(path).toLowerCase()
  if ((extension !== '.pdf' && extension !== '.docx') || !info.isFile()) throw new Error('请选择 PDF 或 DOCX 文件')
  checkDocumentSize(info.size)
  return { id: randomUUID(), name: basename(path), extension, source, info }
}

export type SelectedDocument = Awaited<ReturnType<typeof selectDocument>>

export async function discardDocumentOnFailure(error: unknown, discard?: () => Promise<void>): Promise<never> {
  try { await discard?.() } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], '文档附件处理失败且未能清理副本', { cause: error })
  }
  throw error
}

function inside(subpath: string) {
  return subpath !== '..' && !subpath.startsWith('..' + sep) && !isAbsolute(subpath)
}

function mentionSafe(path: string) {
  return !/["#@\x00-\x1f]/.test(path)
}

export async function prepareDocumentReference(attachment: SelectedDocument, workspace: string, target?: DockerExecutionTarget, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const docker = target && dockerAttachmentWorkspace(target, workspace, signal)
  const file = await open(attachment.source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  const verifyFile = async () => {
    const stat = await file.stat()
    checkDocumentSize(stat.size)
    if (!stat.isFile() || stat.dev !== attachment.info.dev || stat.ino !== attachment.info.ino ||
        stat.size !== attachment.info.size || stat.mtimeMs !== attachment.info.mtimeMs) throw new Error('文件已变化，请重新选择')
  }
  let discard: (() => Promise<void>) | undefined
  try {
    await verifyFile()
    // The Runtime validates OOXML. Here only reject obvious format mismatches before copying.
    const signature = attachment.extension === '.pdf' ? Buffer.from('%PDF-') : Buffer.from([0x50, 0x4b, 0x03, 0x04])
    const header = Buffer.alloc(signature.length)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (bytesRead !== header.length || !header.equals(signature)) {
      throw new Error(attachment.extension === '.pdf' ? '文件缺少有效的 PDF 标识' : 'DOCX 文件缺少 ZIP 标识')
    }
    const name = mentionSafe(attachment.name) ? attachment.name : 'document' + attachment.extension
    const prefix = attachment.extension.slice(1) + '-attachment-'
    let runtimePath: string
    if (docker) {
      // Even a verified workspace bind can expose different bytes at the same
      // path. The selected host descriptor is the source for every Docker attachment.
      const directory = prefix + randomUUID()
      discard = await docker.copy(directory, name, file, attachment.info.size)
      runtimePath = posix.join(workspace, directory, name)
    } else {
      const hostRoot = await realpath(workspace)
      const sub = relative(hostRoot, attachment.source)
      const direct = sub.split(sep).join('/')
      if (inside(sub) && mentionSafe(direct) && extname(direct).toLowerCase() === attachment.extension) {
        runtimePath = './' + direct
      } else {
        const directory = await mkdtemp(join(hostRoot, prefix))
        discard = () => rm(directory, { recursive: true, force: true })
        const dest = await open(join(directory, name), 'wx', 0o600)
        try {
          await pipeline(file.createReadStream({ start: 0, end: attachment.info.size - 1, autoClose: false }), dest.createWriteStream(), { signal })
        } finally {
          await dest.close()
        }
        runtimePath = './' + posix.join(basename(directory), name)
      }
    }
    if (discard) await verifyFile()
    if (!mentionSafe(runtimePath)) throw new Error('工作区路径包含文档引用无法表示的字符')
    signal?.throwIfAborted()
    return { mention: `@"${runtimePath}"`, discard }
  } catch (error) {
    return await discardDocumentOnFailure(error, discard)
  } finally {
    await file.close()
  }
}
