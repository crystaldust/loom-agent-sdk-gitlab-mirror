import { posix } from 'node:path'
import { once } from 'node:events'
import { close, constants, fstat, open } from 'node:fs'
import { addAbortSignal } from 'node:stream'
import { promisify } from 'node:util'
import { crc32 } from 'node:zlib'
import { SaxesParser, type SaxesTagNS } from 'saxes'
import { fromFdPromise, type Entry, type ZipFile } from 'yauzl'
import { validateDocxImage } from './docxImageIntegrity.js'
import { DOCX_MAX_FILE_SIZE } from '../constants/apiLimits.js'

const packageNs = 'http://schemas.openxmlformats.org/package/2006/'
const officeDocument = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
])
const documentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
export const maxMetadata = 1024 * 1024
export const maxDocument = 8 * 1024 * 1024
const attr = (tag: SaxesTagNS, key: string) => tag.attributes[key]?.value
// Validate the directory size, streamed size and CRC for XML and selected media alike.
async function readPart(zip: ZipFile, entry: Entry | undefined, cap: number, signal: AbortSignal,
  consume: (chunk: Buffer) => void) {
  if (!entry || entry.isEncrypted()) throw new Error('Missing or encrypted DOCX part.')
  if (entry.uncompressedSize > cap) throw new Error('DOCX part exceeds its decompression limit.')
  signal.throwIfAborted()
  const stream = addAbortSignal(signal, await zip.openReadStreamPromise(entry))
  let size = 0, checksum = 0
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > cap) throw new Error('DOCX part exceeds its decompression limit.')
      checksum = crc32(chunk, checksum)
      consume(chunk)
    }
    signal.throwIfAborted()
    if (size !== entry.uncompressedSize || checksum !== entry.crc32) throw new Error('Damaged DOCX part (size or CRC mismatch).')
  } finally {
    stream.destroy()
  }
}

export async function parsePart(zip: ZipFile, entry: Entry | undefined, cap: number, signal: AbortSignal,
  configure: (parser: SaxesParser<{ xmlns: true }>) => void) {
  const parser = new SaxesParser({ xmlns: true })
  parser.on('doctype', () => { throw new Error('DOCTYPE is unsupported in DOCX XML.') })
  configure(parser)
  let prefix: Buffer = Buffer.alloc(0)
  let decoder: TextDecoder | undefined
  await readPart(zip, entry, cap, signal, chunk => {
    if (!decoder) {
      chunk = Buffer.concat([prefix, chunk])
      if (chunk.length < 4) { prefix = chunk; return }
      const sig = chunk.readUInt16BE()
      const encoding = sig === 0xfeff || sig === 0x003c ? 'utf-16be' :
        sig === 0xfffe || sig === 0x3c00 ? 'utf-16le' : 'utf-8'
      decoder = new TextDecoder(encoding, { fatal: true })
    }
    parser.write(decoder.decode(chunk, { stream: true }))
  })
  parser.write(decoder ? decoder.decode() : new TextDecoder().decode(prefix)).close()
}

async function mainPart(zip: ZipFile, signal: AbortSignal) {
  if (zip.entryCount > 4096) throw new Error('DOCX contains too many ZIP entries.')
  const entries = new Map<string, Entry>()
  for await (const entry of zip.eachEntry()) {
    signal.throwIfAborted()
    if (entries.has(entry.fileName)) throw new Error('Duplicate DOCX part.')
    entries.set(entry.fileName, entry)
  }
  let main: string | undefined
  await parsePart(zip, entries.get('_rels/.rels'), maxMetadata, signal, parser => {
    parser.on('opentag', tag => {
      if (tag.uri !== packageNs + 'relationships' || tag.local !== 'Relationship' ||
          !officeDocument.has(attr(tag, 'Type'))) return
      const target = attr(tag, 'Target')?.replace(/^\//, '')
      if (main || !target || (attr(tag, 'TargetMode') ?? 'Internal') !== 'Internal' ||
          target.split('/').some(component => !component || component === '..' || component === '.')) {
        throw new Error('Invalid DOCX main document relationship.')
      }
      main = target
    })
  })
  const defaults = new Map<string, string>()
  const overrides = new Map<string, string>()
  await parsePart(zip, entries.get('[Content_Types].xml'), maxMetadata, signal, parser => {
    parser.on('opentag', tag => {
      if (tag.uri !== packageNs + 'content-types') return
      const type = attr(tag, 'ContentType')
      if (!type) return
      const override = attr(tag, 'PartName'), extension = attr(tag, 'Extension')
      if (tag.local === 'Override' && override) overrides.set(override, type)
      if (tag.local === 'Default' && extension) defaults.set(extension.toLowerCase(), type)
    })
  })
  const typeOf = (name: string) => overrides.get('/' + name) ?? defaults.get(posix.extname(name).slice(1).toLowerCase())
  if (!main || typeOf(main) !== documentType) throw new Error('The file does not contain a DOCX main document.')
  return { main, entries, typeOf }
}

export type Parts = Awaited<ReturnType<typeof mainPart>>
export const relNamespaces = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
])
const imageRelTypes = new Set([...relNamespaces].map(ns => ns + '/image'))
export type Media = { entry: Entry; type: string }
const maxImageBytes = 16 * 1024 * 1024

// Resolve only package-local relationships. Never open the target as a host path or URL.
export async function documentRelationships(zip: ZipFile, parts: Parts, signal: AbortSignal) {
  const targets = new Map<string, Media>()
  let styles: Entry | undefined
  const base = posix.dirname(parts.main)
  const rels = parts.entries.get(posix.join(base, '_rels', posix.basename(parts.main) + '.rels'))
  if (!rels) return { targets, styles }
  const ids = new Set<string>()
  await parsePart(zip, rels, maxMetadata, signal, parser => {
    parser.on('opentag', tag => {
      if (tag.uri !== packageNs + 'relationships' || tag.local !== 'Relationship') return
      const id = attr(tag, 'Id')
      if (!id) return
      if (ids.has(id)) throw new Error('Duplicate DOCX relationship ID.')
      ids.add(id)
      const relationshipType = attr(tag, 'Type')
      const isStyles = relationshipType && relNamespaces.has(relationshipType.slice(0, -'/styles'.length)) &&
        relationshipType.endsWith('/styles')
      if (!imageRelTypes.has(relationshipType) && !isStyles) return
      if ((attr(tag, 'TargetMode') ?? 'Internal') !== 'Internal') {
        if (isStyles) throw new Error('External DOCX styles cannot be verified. Export a copy containing only visible content.')
        return
      }
      const target = attr(tag, 'Target')
      if (!target || /[\\:#?]/.test(target) || target.startsWith('//')) {
        if (isStyles) throw new Error('Invalid DOCX styles relationship.')
        return
      }
      const name = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(base, target))
      const entry = parts.entries.get(name)
      const type = parts.typeOf(name)
      if (isStyles) {
        if (styles || name.startsWith('../') || !entry || entry.isEncrypted() ||
            type !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml') {
          throw new Error('DOCX styles cannot be verified. Export a copy containing only visible content.')
        }
        styles = entry
        return
      }
      if (!name.startsWith('../') && entry && !entry.isEncrypted() && (type === 'image/png' || type === 'image/jpeg')) {
        targets.set(id, { entry, type })
      }
    })
  })
  return { targets, styles }
}

export async function imageBytes(zip: ZipFile, media: Media, signal: AbortSignal) {
  const chunks: Buffer[] = []
  await readPart(zip, media.entry, maxImageBytes, signal, chunk => chunks.push(chunk))
  const bytes = Buffer.concat(chunks)
  validateDocxImage(bytes, media.type)
  return bytes
}

export async function withDocx<T>(path: string, signal: AbortSignal, read: (zip: ZipFile, parts: Parts) => Promise<T>) {
  signal.throwIfAborted()
  const fd = await promisify(open)(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0))
  let zip: ZipFile | undefined
  try {
    const stat = await promisify(fstat)(fd)
    if (!stat.isFile() || stat.size > DOCX_MAX_FILE_SIZE) throw new Error('DOCX must be a regular file of at most 100 MiB.')
    zip = await fromFdPromise(fd, { autoClose: false, strictFileNames: true })
    const part = await mainPart(zip, signal)
    return await read(zip, part)
  } finally {
    if (zip) {
      const closed = once(zip, 'close')
      zip.close()
      await closed
    } else await promisify(close)(fd)
  }
}
