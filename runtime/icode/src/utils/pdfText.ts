import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { getDocument, type PDFPageProxy } from 'unpdf/pdfjs'
import { PDF_AT_MENTION_INLINE_THRESHOLD, PDF_MAX_EXTRACT_SIZE, PDF_MAX_PAGES_PER_READ } from '../constants/apiLimits.js'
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

class PdfReadBudgetError extends Error {}

function checkBudget(length: number, maxBytes: number) {
  if (length > maxBytes) throw new PdfReadBudgetError('PDF text exceeds the Read budget. Request a smaller page range.')
}

type Lines = { offset: number; limit: number }
type TextGeometry = { str: string; width?: number; height?: number; transform?: number[] }

function separatesItems(previous: TextGeometry | undefined, current: TextGeometry): boolean {
  if (!previous?.transform || !current.transform || !previous.width ||
      /\s$/u.test(previous.str) || /^\s/u.test(current.str)) return false
  const [a, b, , , x, y] = previous.transform
  const [, , , , nextX, nextY] = current.transform
  const scale = Math.hypot(a!, b!)
  if (!scale) return false
  const dx = nextX! - x!, dy = nextY! - y!
  const height = Math.max(previous.height ?? 0, current.height ?? 0, scale)
  const lineOffset = Math.abs((dy * a! - dx * b!) / scale)
  const gap = (dx * a! + dy * b!) / scale - previous.width
  return lineOffset <= height * 0.2 && gap > height * 0.15
}

async function readPageText(page: PDFPageProxy, maxBytes: number, signal: AbortSignal, range?: Lines) {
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
    const chunks: string[] = []
    const first = range?.offset ?? 1
    const last = range ? first + range.limit - 1 : Infinity
    let line = 1
    let more = false
    let length = 0
    let previous: TextGeometry | undefined
    let separator = ''
    items: for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      for (const item of value.items) {
        if (!('str' in item)) continue
        if (line > last) {
          more = true
          cancel(new Error('PDF line range complete'))
          break items
        }
        if (line >= first) {
          const prefix = separator || (separatesItems(previous, item) ? ' ' : '')
          length += Buffer.byteLength(item.str) + prefix.length
          checkBudget(length, maxBytes)
          chunks.push(prefix, item.str)
          separator = item.hasEOL ? '\n' : ''
        }
        previous = item.hasEOL ? undefined : item.str ? item : previous
        if (item.hasEOL) line++
      }
    }
    return { text: chunks.join('').trim(), nextLine: more ? line : undefined }
  } catch (error) {
    cancel(error)
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

function waitForPdf<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    void pending.then(value => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    }, error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
  })
}

export async function readPdfText(path: string, pages: string | undefined, maxBytes: number, runSignal: AbortSignal, lines?: Lines) {
  const signal = AbortSignal.any([runSignal, AbortSignal.timeout(120_000)])
  const range = pages === undefined ? null : parsePDFPageRange(pages)
  if (pages !== undefined && (!range || range.lastPage - range.firstPage + 1 > PDF_MAX_PAGES_PER_READ)) {
    throw new Error('Invalid PDF page range. Choose at most 20 specific pages, e.g. "1-5".')
  }
  if (lines && (!range || range.firstPage !== range.lastPage ||
      !Number.isSafeInteger(lines.offset) || lines.offset < 1 || !Number.isSafeInteger(lines.limit) || lines.limit < 1)) {
    throw new Error('PDF line ranges require one explicit page and positive integer offset and limit.')
  }
  signal.throwIfAborted()
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0))
  let bytes: Uint8Array
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > PDF_MAX_EXTRACT_SIZE) throw new Error('PDF must be a regular file of at most 100 MiB.')
    bytes = new Uint8Array(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, offset, Math.min(256 * 1024, bytes.length - offset), offset)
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
    const doc = await waitForPdf(task.promise, signal)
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
      const page = await waitForPdf(doc.getPage(n), signal)
      try {
        const { text, nextLine } = await readPageText(page, maxBytes - length, signal, lines)
        const body = (text || (lines ? 'No text in the requested line range.' :
          'No extractable text. Read this page with pages and pdf_mode: "image" for visual inspection.')) +
          (nextLine === undefined ? '' : `\nMore lines on page ${n}. Continue with pages: "${n}", pdf_mode: "text", and offset: ${nextLine}.`)
        length += Buffer.byteLength(body)
        checkBudget(length, maxBytes)
        output.push(heading + body)
      } catch (error) {
        if (error instanceof PdfReadBudgetError && range && range.firstPage === range.lastPage) {
          throw new PdfReadBudgetError('PDF text exceeds the Read budget. Use offset and limit with this page and pdf_mode: "text" to read fewer lines.')
        }
        throw error
      } finally {
        page.cleanup()
      }
    }
    return output.join('\n\n')
  } finally {
    await task.destroy()
  }
}
