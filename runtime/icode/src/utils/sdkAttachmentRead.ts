import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { MAX_NATIVE_PDF_ATTACHMENT_BYTES, type AttachmentContent, type AttachmentSelection } from '../../../../src/attachmentProtocol.js'
import { PDF_MAX_PAGES_PER_READ } from '../constants/apiLimits.js'
import { parseImageHeaderMetadata } from '../tools/FileReadTool/imageProcessor.js'
import { getDefaultFileReadingLimits } from '../tools/FileReadTool/limits.js'
import { MAX_LINES_TO_READ } from '../tools/FileReadTool/prompt.js'
import { readDocxImage, readDocxText } from './docxText.js'
import { detectImageFormatFromBuffer, maybeResizeAndDownsampleImageBuffer } from './imageResizer.js'
import { readPDF, readPdfImages } from './pdf.js'
import { readPdfText } from './pdfText.js'
import { parsePDFPageRange } from './pdfUtils.js'

const imageTypes = new Map([
  ['.jpeg', 'image/jpeg'], ['.jpg', 'image/jpeg'], ['.png', 'image/png'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'],
])

async function imageContent(bytes: Buffer, maxTokens: number, signal: AbortSignal): Promise<AttachmentContent> {
  const { width, height } = parseImageHeaderMetadata(bytes)
  if (!width || !height || width * height > 32_000_000) throw new Error('Invalid attachment image dimensions or exceeds 32 megapixels.')
  const detected = detectImageFormatFromBuffer(bytes)
  const image = await maybeResizeAndDownsampleImageBuffer(bytes, bytes.length, detected.slice('image/'.length))
  signal.throwIfAborted()
  const data = image.buffer.toString('base64')
  const mediaType = detectImageFormatFromBuffer(image.buffer)
  if (data.length > maxTokens * 8) throw new Error('Attachment image exceeds the Read image budget.')
  return { type: 'image', mediaType, data }
}

async function readImageBytes(filePath: string, signal: AbortSignal): Promise<Buffer> {
  const file = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || !info.size || info.size > 20 * 1024 * 1024) {
      throw new Error('Attachment image must be a regular file of at most 20 MiB.')
    }
    const bytes = Buffer.alloc(info.size)
    let cursor = 0
    while (cursor < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, cursor, Math.min(256 * 1024, bytes.length - cursor), cursor)
      if (!bytesRead) throw new Error('Attachment image changed while being read.')
      cursor += bytesRead
    }
    return bytes
  } finally {
    await file.close()
  }
}

export async function readSdkAttachment(filePath: string, selection: AttachmentSelection, signal: AbortSignal): Promise<AttachmentContent[]> {
  signal.throwIfAborted()
  const ext = extname(filePath).toLowerCase()
  const { maxSizeBytes, maxTokens } = getDefaultFileReadingLimits()
  const { offset, limit, pages, pdf_mode: pdfMode, docx_image: docxImage } = selection
  const lineRange = offset !== undefined || limit !== undefined
  if (ext === '.pdf') {
    if (docxImage !== undefined) throw new Error('docx_image requires a DOCX attachment.')
    if (pdfMode === 'native') {
      if (pages !== undefined || lineRange) throw new Error('Native PDF reads do not accept a page or line range.')
      const result = await readPDF(filePath, signal, MAX_NATIVE_PDF_ATTACHMENT_BYTES)
      signal.throwIfAborted()
      if (!result.success) throw new Error(result.error.message)
      return [{ type: 'document', data: result.data.file.base64 }]
    }
    if (pdfMode === 'image') {
      if (lineRange) throw new Error('PDF page images do not accept a line range.')
      const range = pages ? parsePDFPageRange(pages) : null
      if (!range || range.lastPage - range.firstPage + 1 > PDF_MAX_PAGES_PER_READ) throw new Error('Invalid PDF image page range.')
      const { images } = await readPdfImages(filePath, range, maxTokens * 8, signal)
      return images.map(image => ({
        type: 'image',
        data: image.data,
        mediaType: image.mediaType,
      }))
    }
    const lines = lineRange ? { offset: Math.max(1, offset ?? 1), limit: limit ?? MAX_LINES_TO_READ } : undefined
    return [{ type: 'text', text: await readPdfText(filePath, pages, maxSizeBytes, signal, lines) }]
  }
  if (ext === '.docx') {
    if (pages !== undefined || pdfMode !== undefined || (docxImage !== undefined && lineRange)) {
      throw new Error('DOCX attachment reads accept a line range or one image number.')
    }
    if (docxImage !== undefined) return [await imageContent(await readDocxImage(filePath, docxImage, signal), maxTokens, signal)]
    const result = await readDocxText(filePath, offset ?? 1, limit ?? MAX_LINES_TO_READ, maxSizeBytes, signal)
    const next = result.startLine + result.numLines
    const content = result.numLines === 0 ? 'No content in the selected DOCX line range.' :
      result.content.split('\n').map((line, i) => `${result.startLine + i}\t${line}`).join('\n')
    return [{ type: 'text', text: content + (next <= result.totalLines ? `\nContinue reading the DOCX at offset ${next}.` : '') }]
  }

  const expectedMedia = imageTypes.get(ext)
  if (!expectedMedia || Object.keys(selection).length) throw new Error('Unsupported attachment reading options.')
  const image = await readImageBytes(filePath, signal)
  if (detectImageFormatFromBuffer(image) !== expectedMedia) throw new Error('Attachment image format has changed.')
  return [await imageContent(image, maxTokens, signal)]
}
