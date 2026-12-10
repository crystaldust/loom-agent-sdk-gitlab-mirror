import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { dockerPdfWorkspace } from './docker-pdf'
import type { DockerExecutionTarget } from '@loom/agent-sdk'

// The standalone example cannot import Runtime internals. The boundary test
// exercises this limit against the Runtime's PDF_MAX_EXTRACT_SIZE.
const MAX_PDF_SIZE_MIB = 100
function checkPdfSize(size: number) {
  if (size > MAX_PDF_SIZE_MIB * 1024 * 1024) throw new Error(`PDF 文件超过 ${MAX_PDF_SIZE_MIB} MiB 上限`)
}

export async function selectPdf(path: string) {
  const source = await realpath(path)
  const info = await lstat(source)
  if (extname(path).toLowerCase() !== '.pdf' || !info.isFile()) throw new Error('请选择 PDF 文件')
  checkPdfSize(info.size)
  return { id: randomUUID(), name: basename(path), source, info }
}

export type SelectedPdf = Awaited<ReturnType<typeof selectPdf>>

export async function discardPdfOnFailure(error: unknown, discard?: () => Promise<void>): Promise<never> {
  try { await discard?.() } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], 'PDF 附件处理失败且未能清理副本', { cause: error })
  }
  throw error
}

function inside(subpath: string) {
  return subpath !== '..' && !subpath.startsWith('..' + sep) && !isAbsolute(subpath)
}

function mentionSafe(path: string) {
  return !/["#@\x00-\x1f]/.test(path)
}

export async function preparePdfReference(pdf: SelectedPdf, workspace: string, target?: DockerExecutionTarget, signal?: AbortSignal) {
  const mounts = target?.mounts
  const docker = target && dockerPdfWorkspace(target, workspace, signal)
  let hostRoot: string
  if (mounts) {
    const mount = mounts.filter(item => {
      const sub = posix.relative(item.containerPath, workspace)
      return sub !== '..' && !sub.startsWith('../')
    }).sort((a, b) => b.containerPath.length - a.containerPath.length)[0]
    if (!mount || mount.readOnly) throw new Error('PDF 附件需要可写的工作区挂载')
    const mountRoot = await realpath(mount.hostPath)
    hostRoot = await realpath(join(mountRoot, posix.relative(mount.containerPath, workspace)))
    if (!inside(relative(mountRoot, hostRoot))) throw new Error('工作区目录已移出 Docker 挂载')
  } else {
    hostRoot = await realpath(workspace)
  }
  const file = await open(pdf.source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  const verifyFile = async () => {
    const stat = await file.stat()
    checkPdfSize(stat.size)
    if (!stat.isFile() || stat.dev !== pdf.info.dev || stat.ino !== pdf.info.ino ||
        stat.size !== pdf.info.size || stat.mtimeMs !== pdf.info.mtimeMs) throw new Error('PDF 文件已变化，请重新选择')
  }
  let discard: (() => Promise<void>) | undefined
  try {
    await verifyFile()
    const header = Buffer.alloc(5)
    await file.read(header, 0, 5, 0)
    if (!header.equals(Buffer.from('%PDF-'))) throw new Error('文件缺少有效的 PDF 标识')
    const sub = relative(hostRoot, pdf.source)
    // A nested container mount can hide a host workspace file of the same name.
    const nestedMount = (subpath: string) => mounts?.some(m => {
      const nested = posix.relative(workspace, m.containerPath)
      return nested && !nested.startsWith('../') && nested !== '..' &&
        (subpath === nested || subpath.startsWith(nested + '/'))
    })
    const direct = sub.split(sep).join('/')
    let localPath = direct
    if (!inside(sub) || !mentionSafe(direct) || nestedMount(direct) || extname(direct).toLowerCase() !== '.pdf' ||
        (docker && !await docker.readable(posix.join(workspace, direct)))) {
      const name = mentionSafe(pdf.name) ? pdf.name : 'document.pdf'
      if (docker) {
        const directory = 'pdf-attachment-' + randomUUID()
        discard = await docker.copy(directory, name, file, pdf.info.size)
        localPath = posix.join(directory, name)
      } else {
        const directory = await mkdtemp(join(hostRoot, 'pdf-attachment-'))
        discard = () => rm(directory, { recursive: true, force: true })
        const dest = await open(join(directory, name), 'wx', 0o600)
        try {
          await pipeline(file.createReadStream({ start: 0, end: pdf.info.size - 1, autoClose: false }), dest.createWriteStream())
        } finally {
          await dest.close()
        }
        localPath = posix.join(basename(directory), name)
      }
      await verifyFile()
    }
    const runtimePath = mounts ? posix.join(workspace, localPath) : './' + localPath
    if (!mentionSafe(runtimePath)) throw new Error('工作区路径包含 PDF 引用无法表示的字符')
    return { mention: `@"${runtimePath}"`, discard }
  } catch (error) {
    return await discardPdfOnFailure(error, discard)
  } finally {
    await file.close()
  }
}
