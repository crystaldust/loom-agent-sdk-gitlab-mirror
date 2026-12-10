import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { getDocument, type PDFPageProxy } from 'unpdf/pdfjs'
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

function checkBudget(length: number, maxBytes: number) {
  if (length > maxBytes) throw new Error('PDF text exceeds the Read budget. Request a smaller page range.')
}

async function readPageText(page: PDFPageProxy, maxBytes: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const stream: ReadableStream<Awaited<ReturnType<PDFPageProxy['getTextContent']>>> = page.streamTextContent()
  const reader = stream.getReader()
  let cancelled = false
  const cancel = (reason: unknown) => {
    if (cancelled) return
    cancelled = true
    // A finished PDF.js worker may never acknowledge cancellation of buffered chunks.
    // Send an Error as required by PDF.js and let task.destroy() finish cleanup.
    void reader.cancel(reason instanceof Error ? reason : new Error('PDF text read cancelled')).catch(() => {})
  }
  const onAbort = () => cancel(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const lines: string[] = []
    let length = 0
    let separator = ''
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      for (const item of value.items) {
        if (!('str' in item)) continue
        length += Buffer.byteLength(item.str) + separator.length
        checkBudget(length, maxBytes)
        lines.push(separator, item.str)
        separator = item.hasEOL ? '\n' : ' '
      }
    }
    return lines.join('').trim()
  } catch (error) {
    cancel(error)
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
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

  signal.throwIfAborted()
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
      const heading = `[Page ${n}/${doc.numPages}]\n`
      length += Buffer.byteLength(heading) + (output.length ? 2 : 0)
      checkBudget(length, maxBytes)
      const page = await doc.getPage(n)
      try {
        const text = await readPageText(page, maxBytes - length, signal)
        const body = text || 'No extractable text. Read this page with pages and pdf_mode: "image" for visual inspection.'
        length += Buffer.byteLength(body)
        checkBudget(length, maxBytes)
        output.push(heading + body)
      } finally {
        page.cleanup()
      }
    }
    return output.join('\n\n')
  } finally {
    await task.destroy()
  }
}
