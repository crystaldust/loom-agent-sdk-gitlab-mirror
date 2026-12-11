import type { FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { inflateRaw } from 'node:zlib'
import type { z } from 'zod'
import type { AttachmentDescriptorSchema } from './attachmentProtocol.js'

type MediaType = z.infer<typeof AttachmentDescriptorSchema>['mediaType']
const MiB = 1024 * 1024
const inflate = promisify(inflateRaw)

export async function readAt(file: FileHandle, position: number, size: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(size)
  let total = 0
  while (total < size) {
    const { bytesRead } = await file.read(bytes, total, size - total, position + total)
    if (bytesRead === 0) throw new Error('Unexpected end of attachment')
    total += bytesRead
  }
  return bytes
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const wordMainContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'

interface ZipPart {
  offset: number
  method: number
  compressedSize: number
  size: number
}

async function readContentTypesPart(file: FileHandle, part: ZipPart, directoryOffset: number): Promise<string> {
  if (part.offset + 30 > directoryOffset || part.size > MiB || part.compressedSize > MiB) {
    throw new Error('DOCX content types exceed the metadata budget')
  }
  const local = await readAt(file, part.offset, 30)
  const start = part.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
  if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) & 1 ||
      local.readUInt16LE(8) !== part.method || start + part.compressedSize > directoryOffset) {
    throw new Error('Invalid DOCX content types entry')
  }
  const compressed = await readAt(file, start, part.compressedSize)
  const data = part.method === 0 ? compressed : await inflate(compressed, { maxOutputLength: MiB })
  if (data.length !== part.size) throw new Error('Invalid DOCX content types size')
  const sig = data.length >= 2 ? data.readUInt16BE(0) : 0
  const encoding = sig === 0xfeff || sig === 0x003c ? 'utf-16be' :
    sig === 0xfffe || sig === 0x3c00 ? 'utf-16le' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(data)
}

// Inspect only ZIP directory metadata and the bounded content-types part. The
// Runtime owns full OOXML parsing and validates relationships before reading.
async function isDocx(file: FileHandle, size: number, signal?: AbortSignal): Promise<boolean> {
  const footerSize = Math.min(size, 22 + 0xffff)
  const footer = await readAt(file, size - footerSize, footerSize)
  let end = footer.length - 22
  for (; end >= 0; end--) {
    if (footer.readUInt32LE(end) === 0x06054b50 && end + 22 + footer.readUInt16LE(end + 20) === footer.length) break
  }
  if (end < 0 || footer.readUInt32LE(end + 4) !== 0) return false
  const count = footer.readUInt16LE(end + 10)
  const directorySize = footer.readUInt32LE(end + 12)
  const directoryOffset = footer.readUInt32LE(end + 16)
  const directoryEnd = directoryOffset + directorySize
  if (count === 0 || count > 4096 || count !== footer.readUInt16LE(end + 8) ||
      directoryEnd > size - footerSize + end || directorySize > 4 * MiB) return false
  const entries = await readAt(file, directoryOffset, directorySize)
  let offset = 0
  let contentTypes: ZipPart | undefined
  let hasRootRelationships = false
  for (let index = 0; index < count; index++) {
    signal?.throwIfAborted()
    if (offset + 46 > entries.length || entries.readUInt32LE(offset) !== 0x02014b50) return false
    const length = entries.readUInt16LE(offset + 28)
    const next = offset + 46 + length + entries.readUInt16LE(offset + 30) + entries.readUInt16LE(offset + 32)
    if (next > entries.length) return false
    const name = entries.toString('utf8', offset + 46, offset + 46 + length)
    if (name === '_rels/.rels') hasRootRelationships = true
    if (name === '[Content_Types].xml') {
      const method = entries.readUInt16LE(offset + 10)
      if (contentTypes || entries.readUInt16LE(offset + 8) & 1 || (method !== 0 && method !== 8)) return false
      contentTypes = {
        offset: entries.readUInt32LE(offset + 42), method,
        compressedSize: entries.readUInt32LE(offset + 20), size: entries.readUInt32LE(offset + 24),
      }
    }
    offset = next
  }
  if (offset !== entries.length || !hasRootRelationships || !contentTypes) return false
  const xml = (await readContentTypesPart(file, contentTypes, directoryOffset)).replace(/<!--[\s\S]*?-->/g, '')
  return Array.from(xml.matchAll(/\bContentType\s*=\s*(['"])([^'"]+)\1/g)).some(match => match[2] === wordMainContentType)
}

export async function identifyAttachment(file: FileHandle, size: number, signal?: AbortSignal): Promise<MediaType | undefined> {
  const head = await readAt(file, 0, Math.min(size, 16))
  if (head.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf'
  if (size >= 22 && head.readUInt32LE(0) === 0x04034b50 && await isDocx(file, size, signal)) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (head.subarray(0, 8).equals(png)) return 'image/png'
  if (head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(head.toString('ascii', 0, 6))) return 'image/gif'
  if (head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
}
