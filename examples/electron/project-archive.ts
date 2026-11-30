import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, posix, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { fromBufferPromise } from 'yauzl'

const MAX_ENTRIES = 20_000
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024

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

  return async (name: string, directory: boolean, size: number, open?: () => Promise<Readable>) => {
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
      await pipeline(await open(), createWriteStream(destination, { flags: 'wx', mode: 0o644 }))
    }
  }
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
        directory ? undefined : () => zip.openReadStreamPromise(entry))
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
          const { name, type, size } = entry.header
          if (type === 'directory') {
            await write(name, true, size ?? 0)
            entry.resume()
          } else if (type === 'file') {
            await write(name, false, size ?? 0, async () => Readable.from(entry))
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
