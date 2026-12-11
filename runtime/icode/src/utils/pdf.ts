import { constants } from 'node:fs'
import { mkdtemp, open, readdir, readFile, rm, stat } from 'fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'path'
import { execa } from 'execa'
import {
  IMAGE_MAX_HEIGHT,
  IMAGE_MAX_WIDTH,
  PDF_MAX_EXTRACT_SIZE,
  PDF_MAX_PAGES_PER_READ,
  PDF_TARGET_RAW_SIZE,
} from '../constants/apiLimits.js'
import { errorMessage } from './errors.js'
import { formatFileSize } from './format.js'
import { getFsImplementation } from './fsOperations.js'
import { detectImageFormatFromBuffer, maybeResizeAndDownsampleImageBuffer } from './imageResizer.js'
import { stripDaemonIdentity } from './subprocessEnv.js'

async function runPoppler(program: 'pdfinfo' | 'pdftoppm', args: string[], timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const result = await execa(program, args, {
    cancelSignal: signal,
    // The reader handles SIGTERM so the render directory is removed before it exits.
    cleanup: false,
    timeout,
    reject: false,
    extendEnv: false,
    env: stripDaemonIdentity({ ...process.env }),
    maxBuffer: 1024 * 1024,
  })
  signal?.throwIfAborted()
  return { code: result.exitCode ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

export type PDFError = {
  reason:
    | 'empty'
    | 'too_large'
    | 'password_protected'
    | 'corrupted'
    | 'unknown'
    | 'unavailable'
  message: string
}

export type PDFResult<T> =
  | { success: true; data: T }
  | { success: false; error: PDFError }

/**
 * Read a PDF file and return it as base64-encoded data.
 * @param filePath Path to the PDF file
 * @returns Result containing PDF data or a structured error
 */
export async function readPDF(filePath: string, signal?: AbortSignal, maxBytes = PDF_TARGET_RAW_SIZE): Promise<
  PDFResult<{
    type: 'pdf'
    file: {
      filePath: string
      base64: string
      originalSize: number
    }
  }>
> {
  try {
    signal?.throwIfAborted()
    const file = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    let fileBuffer: Buffer
    try {
      const stats = await file.stat()
      const originalSize = stats.size
      if (!stats.isFile()) throw new Error('PDF must be a regular file.')
      if (originalSize === 0) {
        return {
          success: false,
          error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
        }
      }
      // Leave room for base64 expansion and the rest of the model request.
      if (originalSize > maxBytes) {
        return {
          success: false,
          error: {
            reason: 'too_large',
            message: `PDF file exceeds maximum allowed size of ${formatFileSize(maxBytes)}.`,
          },
        }
      }
      fileBuffer = Buffer.alloc(originalSize)
      let offset = 0
      while (offset < originalSize) {
        signal?.throwIfAborted()
        const { bytesRead } = await file.read(fileBuffer, offset, Math.min(256 * 1024, originalSize - offset), offset)
        if (!bytesRead) throw new Error('PDF changed while being read.')
        offset += bytesRead
      }
    } finally {
      await file.close()
    }
    signal?.throwIfAborted()

    // Validate PDF magic bytes — reject files that aren't actually PDFs
    // (e.g., HTML files renamed to .pdf) before they enter conversation context.
    // Once an invalid PDF document block is in the message history, every subsequent
    // API call fails with 400 "The PDF specified was not valid" and the session
    // becomes unrecoverable without /clear.
    const header = fileBuffer.subarray(0, 5).toString('ascii')
    if (!header.startsWith('%PDF-')) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: `File is not a valid PDF (missing %PDF- header): ${filePath}`,
        },
      }
    }

    const base64 = fileBuffer.toString('base64')

    // Note: We cannot check page count here without parsing the PDF
    // The API will enforce the 100-page limit and return an error if exceeded

    return {
      success: true,
      data: {
        type: 'pdf',
        file: {
          filePath,
          base64,
          originalSize: fileBuffer.byteLength,
        },
      },
    }
  } catch (e: unknown) {
    signal?.throwIfAborted()
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  }
}

/**
 * Get the number of pages in a PDF file using `pdfinfo` (from poppler-utils).
 * Returns `null` if pdfinfo is not available or if the page count cannot be determined.
 */
export async function getPDFPageCount(
  filePath: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const { code, stdout } = await runPoppler('pdfinfo', [filePath], 10_000, signal)
  if (code !== 0) {
    return null
  }
  const match = /^Pages:\s+(\d+)/m.exec(stdout)
  if (!match) {
    return null
  }
  const count = parseInt(match[1]!, 10)
  return isNaN(count) ? null : count
}

export type PDFExtractPagesResult = {
  type: 'parts'
  file: {
    filePath: string
    originalSize: number
    count: number
    outputDir: string
  }
}

let pdftoppmAvailable: boolean | undefined

/**
 * Reset the pdftoppm availability cache. Used by tests only.
 */
export function resetPdftoppmCache(): void {
  pdftoppmAvailable = undefined
}

/**
 * Check whether the `pdftoppm` binary (from poppler-utils) is available.
 * The result is cached for the lifetime of the process.
 */
export async function isPdftoppmAvailable(signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted()
  if (pdftoppmAvailable !== undefined) return pdftoppmAvailable
  const { code, stderr } = await runPoppler('pdftoppm', ['-v'], 5_000, signal)
  // pdftoppm prints version info to stderr and exits 0 (or sometimes 99 on older versions)
  pdftoppmAvailable = code === 0 || stderr.length > 0
  return pdftoppmAvailable
}

/**
 * Extract PDF pages as JPEG images using pdftoppm.
 * Produces page-01.jpg, page-02.jpg, etc. in an output directory.
 * This enables reading large PDFs and works with all API providers.
 *
 * @param filePath Path to the PDF file
 * @param options Optional page range (1-indexed, inclusive)
 */
async function extractPDFPages(
  filePath: string,
  range: { firstPage: number; lastPage: number },
  signal: AbortSignal,
): Promise<PDFResult<PDFExtractPagesResult>> {
  let outputDir: string | undefined
  let renderReady = false
  try {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(range.firstPage) || !Number.isSafeInteger(range.lastPage) ||
        range.firstPage < 1 || range.lastPage < range.firstPage || range.lastPage - range.firstPage >= PDF_MAX_PAGES_PER_READ) {
      throw new Error('Invalid PDF image page range.')
    }
    const fs = getFsImplementation()
    const stats = await fs.stat(filePath)
    const originalSize = stats.size
    if (!stats.isFile()) throw new Error('PDF must be a regular file.')

    if (originalSize === 0) {
      return {
        success: false,
        error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
      }
    }

    if (originalSize > PDF_MAX_EXTRACT_SIZE) {
      return {
        success: false,
        error: {
          reason: 'too_large',
          message: `PDF file exceeds maximum allowed size for text extraction (${formatFileSize(PDF_MAX_EXTRACT_SIZE)}).`,
        },
      }
    }

    const available = await isPdftoppmAvailable(signal)
    if (!available) {
      return {
        success: false,
        error: {
          reason: 'unavailable',
          message:
            'pdftoppm is not installed. Install poppler-utils (e.g. `brew install poppler` or `apt-get install poppler-utils`) to enable PDF page rendering.',
        },
      }
    }

    outputDir = await mkdtemp(join(tmpdir(), 'loom-pdf-'))

    // pdftoppm produces files like <prefix>-01.jpg, <prefix>-02.jpg, etc.
    const prefix = join(outputDir, 'page')
    const maxDimension = Math.min(IMAGE_MAX_WIDTH, IMAGE_MAX_HEIGHT)
    const args = ['-jpeg', '-r', '100', '-scale-to', String(maxDimension), '-f', String(range.firstPage),
      '-l', String(range.lastPage), filePath, prefix]
    const { code, stderr } = await runPoppler('pdftoppm', args, 120_000, signal)

    if (code !== 0) {
      if (/password/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'password_protected',
            message:
              'PDF is password-protected. Please provide an unprotected version.',
          },
        }
      }
      if (/damaged|corrupt|invalid/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'corrupted',
            message: 'PDF file is corrupted or invalid.',
          },
        }
      }
      return {
        success: false,
        error: { reason: 'unknown', message: `pdftoppm failed: ${stderr}` },
      }
    }

    // Read generated image files and sort naturally
    const entries = await readdir(outputDir)
    const imageFiles = entries.filter(f => f.endsWith('.jpg')).sort()
    const pageCount = imageFiles.length

    if (pageCount === 0) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: 'pdftoppm produced no output pages. The PDF may be invalid.',
        },
      }
    }
    if (pageCount !== range.lastPage - range.firstPage + 1) {
      return {
        success: false,
        error: { reason: 'unknown', message: 'Requested page range exceeds the PDF page count.' },
      }
    }

    renderReady = true
    return {
      success: true,
      data: {
        type: 'parts',
        file: {
          filePath,
          originalSize,
          outputDir,
          count: pageCount,
        },
      },
    }
  } catch (e: unknown) {
    signal.throwIfAborted()
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  } finally {
    if (outputDir && !renderReady) await rm(outputDir, { recursive: true, force: true })
  }
}

export async function readPdfImages(filePath: string, range: { firstPage: number; lastPage: number }, maxEncodedBytes: number,
  runSignal: AbortSignal) {
  const signal = AbortSignal.any([runSignal, AbortSignal.timeout(120_000)])
  const prepared = await extractPDFPages(filePath, range, signal)
  if (!prepared.success) throw new Error(prepared.error.message)
  const { outputDir, originalSize } = prepared.data.file
  try {
    const files = (await readdir(outputDir)).filter(name => /^page-\d+\.jpg$/.test(name))
    files.sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)))
    let total = 0
    const images: { mediaType: ReturnType<typeof detectImageFormatFromBuffer>; data: string }[] = []
    for (const file of files) {
      signal.throwIfAborted()
      const page = join(outputDir, file)
      const info = await stat(page)
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Rendered PDF page exceeds the image size limit.')
      const bytes = await readFile(page, { signal })
      const resized = await maybeResizeAndDownsampleImageBuffer(bytes, bytes.length, 'jpeg')
      signal.throwIfAborted()
      total += Math.ceil(resized.buffer.length / 3) * 4
      if (total > maxEncodedBytes) throw new Error('PDF pages exceed the Read image budget. Request fewer pages.')
      images.push({ mediaType: detectImageFormatFromBuffer(resized.buffer), data: resized.buffer.toString('base64') })
    }
    return { images, originalSize }
  } finally {
    await rm(outputDir, { recursive: true, force: true })
  }
}
