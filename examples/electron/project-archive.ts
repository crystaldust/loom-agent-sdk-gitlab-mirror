import { createHash, type Hash } from 'node:crypto'
import { constants, createWriteStream, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { fromBufferPromise } from 'yauzl'

const MAX_ENTRIES = 20_000
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024

function regularFileMode(mode: number) {
  return mode & 0o111 ? 0o755 : 0o644
}

export function archivePath(path: string): string {
  const clean = path.replace(/\/$/, '')
  if (clean.split('/').some(part => !part || part === '.' || part === '..' ||
    /[\\:<>"|?*\u0000-\u001f]|[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`归档路径无效：${path}`)
  }
  return clean
}

function archiveWriter(root: string) {
  const entries = new Set<string>()
  const names = new Map<string, string>()
  let expanded = 0

  return async (name: string, directory: boolean, size: number, open?: () => Promise<Readable>, mode = 0o644) => {
    const path = archivePath(name)
    const key = path.normalize('NFC').toLowerCase()
    if (entries.has(key)) throw new Error(`归档条目重复：${name}`)
    entries.add(key)
    let parent = path
    while (parent !== '.') {
      const folded = parent.normalize('NFC').toLowerCase()
      const previous = names.get(folded)
      if (previous !== undefined && previous !== parent) throw new Error(`归档路径冲突：${name}`)
      names.set(folded, parent)
      parent = posix.dirname(parent)
    }
    expanded += size
    if (entries.size > MAX_ENTRIES || expanded > MAX_EXPANDED_BYTES) throw new Error('归档解压大小或文件数量超出限制')

    const destination = resolve(root, path)
    if (directory) {
      await mkdir(destination, { recursive: true })
    } else if (open) {
      await mkdir(dirname(destination), { recursive: true })
      await pipeline(await open(), createWriteStream(destination, { flags: 'wx', mode }))
    }
  }
}

async function* readDirectoryFile(path: string, expected: Stats, digest: Hash) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino || await realpath(path) !== path) {
      throw new Error(`导入期间文件已被替换：${path}`)
    }
    let size = 0
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length
      if (size > expected.size) throw new Error(`导入期间文件大小已变化：${path}`)
      digest.update(chunk)
      yield chunk
    }
    const end = await file.stat()
    if (size !== expected.size || end.mtimeMs !== expected.mtimeMs || end.ctimeMs !== expected.ctimeMs) {
      throw new Error(`导入期间文件已变化：${path}`)
    }
  } finally {
    await file.close()
  }
}

export async function copyProjectDirectory(source: string, root: string, paths?: string[]): Promise<string> {
  const staging = relative(source, await realpath(dirname(root)))
  if (!isAbsolute(staging) && staging !== '..' && !staging.startsWith('..' + sep)) {
    throw new Error('请选择不包含 Demo 项目存储的目录')
  }

  const digest = createHash('sha256').update('qywx-directory\0')
  const write = archiveWriter(root)
  async function copyEntry(path: string) {
    const hostPath = join(source, path)
    const stat = await lstat(hostPath)
    if (stat.isDirectory()) {
      digest.update(JSON.stringify([path, 'directory']))
      await write(path, true, 0)
      await visit(path)
    } else if (stat.isFile()) {
      const mode = regularFileMode(stat.mode)
      digest.update(JSON.stringify([path, 'file', stat.size, mode]))
      await write(path, false, stat.size, async () => Readable.from(readDirectoryFile(hostPath, stat, digest)), mode)
    } else {
      throw new Error(`项目目录只支持普通文件和目录：${path}`)
    }
  }

  async function visit(folder: string) {
    const hostFolder = join(source, folder)
    if (await realpath(hostFolder) !== hostFolder) throw new Error(`导入目录包含链接：${folder}`)
    for (const name of (await readdir(hostFolder)).sort()) {
      await copyEntry(archivePath(posix.join(folder, name)))
    }
  }
  await mkdir(root)
  if (paths) {
    for (const path of [...paths].sort()) await copyEntry(archivePath(path))
  } else {
    await visit('')
  }
  return digest.digest('hex')
}

export async function unpackProjectZip(data: Buffer, root: string): Promise<void> {
  const zip = await fromBufferPromise(data, { strictFileNames: true })
  const write = archiveWriter(root)
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new Error('ZIP 条目数量超出限制')
    for await (const entry of zip.eachEntry()) {
      const directory = entry.fileName.endsWith('/')
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      if (type && type !== (directory ? 0o040000 : 0o100000)) {
        throw new Error(`ZIP 只支持普通文件和目录：${entry.fileName}`)
      }
      await write(entry.fileName, directory, entry.uncompressedSize,
        directory ? undefined : () => zip.openReadStreamPromise(entry), regularFileMode(entry.externalFileAttributes >>> 16))
    }
  } finally {
    zip.close()
  }
}

export async function unpackProjectArtifact(data: Buffer, root: string): Promise<void> {
  const tar = extract()
  const write = archiveWriter(root)
  let decompressed = 0
  const byteLimit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      decompressed += chunk.length
      if (decompressed > MAX_EXPANDED_BYTES) callback(new Error('Artifact 解压大小超出限制'))
      else callback(null, chunk)
    },
  })
  const [entries, stream] = await Promise.allSettled([
    (async () => {
      try {
        for await (const entry of tar) {
          const { name, type, size, mode } = entry.header
          if (type === 'directory') {
            await write(name, true, size ?? 0)
            entry.resume()
          } else if (type === 'file') {
            await write(name, false, size ?? 0, async () => Readable.from(entry), regularFileMode(mode ?? 0))
          } else {
            throw new Error(`Artifact 只支持普通文件和目录：${name}`)
          }
        }
      } catch (error) {
        tar.destroy(error instanceof Error ? error : new Error(String(error)))
        throw error
      }
    })(),
    pipeline(Readable.from([data]), createGunzip(), byteLimit, tar),
  ])
  if (entries.status === 'rejected') throw entries.reason
  if (stream.status === 'rejected') throw stream.reason
}
