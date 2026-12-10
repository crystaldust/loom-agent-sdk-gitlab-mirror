import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { getDocument } from 'unpdf/pdfjs'
import { PDF_AT_MENTION_INLINE_THRESHOLD, PDF_MAX_EXTRACT_SIZE } from '../constants/apiLimits.js'
import packedCMaps from '../../vendor/pdfjs-cmaps/cmaps.json'
import { parsePDFPageRange } from './pdfUtils.js'

// PDF.js requests both the font encoding and the corresponding CID-to-Unicode map.
class LocalPdfDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind !== 'cMapUrl' || !Object.hasOwn(packedCMaps, filename)) {
      throw new Error('PDF resource is not bundled')
    }
    return Buffer.from(packedCMaps[filename as keyof typeof packedCMaps], 'base64')
  }
}

export async function readPdfText(path: string, pages: string | undefined, maxBytes: number, signal: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0))
  let bytes: Uint8Array
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > PDF_MAX_EXTRACT_SIZE) throw new Error('PDF must be a regular file of at most 100 MiB.')
    bytes = new Uint8Array(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) throw new Error('PDF file changed while being read.')
      offset += bytesRead
    }
    if (Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-') {
      throw new Error('Invalid or incomplete PDF file.')
    }
  } finally {
    await file.close()
  }

  const task = getDocument({
    data: bytes, verbosity: 0, useSystemFonts: false, useWorkerFetch: false,
    cMapPacked: true, BinaryDataFactory: LocalPdfDataFactory,
  })
  try {
    const doc = await task.promise
    const range = pages ? parsePDFPageRange(pages) : null
    if (!range && doc.numPages > PDF_AT_MENTION_INLINE_THRESHOLD) {
      throw new Error(`PDF has ${doc.numPages} pages. Use pdf_mode: "text" and pages, e.g. "1-5".`)
    }
    const first = range?.firstPage ?? 1
    const last = Math.min(range?.lastPage ?? doc.numPages, doc.numPages)
    if (first > last) throw new Error(`Page ${first} exceeds the PDF's ${doc.numPages} pages.`)
    const output: string[] = []
    let length = 0
    for (let n = first; n <= last; n++) {
      signal.throwIfAborted()
      const page = await doc.getPage(n)
      const text = await page.getTextContent()
      const lines: string[] = []
      for (const item of text.items) {
        if (!('str' in item)) continue
        length += Buffer.byteLength(item.str) + 1
        if (length > maxBytes) throw new Error('PDF text exceeds the Read budget. Request a smaller page range.')
        lines.push(item.str, item.hasEOL ? '\n' : ' ')
      }
      const body = lines.join('').trim()
      output.push(`[Page ${n}/${doc.numPages}]\n${body || 'No extractable text. Read this page with pages and pdf_mode: "image" for visual inspection.'}`)
      page.cleanup()
    }
    return output.join('\n\n')
  } finally {
    await task.destroy()
  }
}
