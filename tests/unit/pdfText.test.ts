import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { readPdfText } from '../../runtime/icode/src/utils/pdfText'

const { getDocument, pdfjsModule } = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module')
  const runtime = createRequire(new URL('../../runtime/icode/package.json', import.meta.url))
  return { getDocument: vi.fn(), pdfjsModule: runtime.resolve('unpdf/pdfjs') }
})
vi.mock(pdfjsModule, () => ({ getDocument }))
vi.mock('../../runtime/icode/src/utils/model/model', () => ({ getMainLoopModel: () => 'test-model' }))

const path = fileURLToPath(new URL('../../examples/electron/tests/fixtures/文字 样本.pdf', import.meta.url))
type Chunk = { items: Array<{ str: string; hasEOL?: boolean; width?: number; height?: number; transform?: number[] } | { type: string }> }

function mockPage(pull: (controller: ReadableStreamDefaultController<Chunk>) => void | Promise<void>) {
  const cancel = vi.fn<(reason: unknown) => void | Promise<void>>()
  const stream = new ReadableStream<Chunk>({ pull, cancel }, { highWaterMark: 0 })
  return {
    stream, cancel, cleanup: vi.fn(),
    streamTextContent: () => stream,
    async getTextContent() {
      const reader = stream.getReader()
      const items: Chunk['items'] = []
      try {
        for (;;) {
          const next = await reader.read()
          if (next.done) return { items }
          items.push(...next.value.items)
        }
      } finally {
        reader.releaseLock()
      }
    },
  }
}

function mockDocument(...pages: ReturnType<typeof mockPage>[]) {
  const destroy = vi.fn()
  const getPage = vi.fn(async (n: number) => pages[n - 1])
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: pages.length, getPage }), destroy })
  return { destroy, getPage }
}

function chunkPage(...chunks: Chunk['items'][]) {
  const pull = vi.fn((controller: ReadableStreamDefaultController<Chunk>) => {
    const items = chunks.shift()
    if (items) controller.enqueue({ items })
    else controller.close()
  })
  return { page: mockPage(pull), pull }
}

describe('local PDF text extraction', () => {
  it('stops pulling on the first over-budget chunk and cleans up the page', async () => {
    const { page, pull } = chunkPage([{ str: '汉'.repeat(80) }], [{ str: 'unneeded tail' }])
    const { destroy } = mockDocument(page)
    await expect(readPdfText(path, undefined, 200, new AbortController().signal)).rejects.toThrow('Read budget')
    expect(pull).toHaveBeenCalledTimes(1)
    expect(page.cancel).toHaveBeenCalledWith(expect.any(Error))
    expect(page.cleanup).toHaveBeenCalledTimes(1)
    expect(page.stream.locked).toBe(false)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('can destroy the document when the PDF.js worker never acknowledges cancellation', async () => {
    const { page } = chunkPage([{ str: 'x'.repeat(128) }])
    page.cancel.mockImplementation(() => new Promise<void>(() => {}))
    const { destroy } = mockDocument(page)
    await expect(readPdfText(path, undefined, 100, new AbortController().signal)).rejects.toThrow('Read budget')
    expect(page.cancel).toHaveBeenCalledTimes(1)
    expect(page.stream.locked).toBe(false)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('aborts a pending read on the final page and preserves the abort reason', async () => {
    let pending!: () => void
    const started = new Promise<void>(resolve => { pending = resolve })
    let controller!: ReadableStreamDefaultController<Chunk>
    const page = mockPage(c => { controller = c; pending() })
    const { destroy } = mockDocument(page)
    const abort = new AbortController()
    const result = readPdfText(path, undefined, 1024, abort.signal)
    await started
    const reason = new Error('stopped by host')
    abort.abort(reason)
    // Let a reader that ignores abort finish, so the regression fails without a timeout.
    if (!page.cancel.mock.calls.length) controller.close()
    await expect(result).rejects.toBe(reason)
    expect(page.cancel).toHaveBeenCalledWith(reason)
    expect(page.stream.locked).toBe(false)
    expect(page.cleanup).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('retains item order, line breaks and page boundaries across chunks', async () => {
    const a = chunkPage([{ str: '汉' }, { type: 'beginMarkedContent' }], [{ str: '字', hasEOL: true }, { str: 'end' }])
    const b = chunkPage([{ str: 'next' }])
    mockDocument(a.page, b.page)
    await expect(readPdfText(path, undefined, 100, new AbortController().signal)).resolves.toBe('[Page 1/2]\n汉字\nend\n\n[Page 2/2]\nnext')
    for (const { page } of [a, b]) {
      expect(page.cleanup).toHaveBeenCalledTimes(1)
      expect(page.stream.locked).toBe(false)
      expect(page.cancel).not.toHaveBeenCalled()
    }
  })

  it('preserves decimal and CJK joins while retaining gaps from PDF coordinates', async () => {
    const at = (str: string, x: number, width: number) => ({
      str, width, height: 10, transform: [10, 0, 0, 10, x, 0],
    })
    mockDocument(chunkPage([
      at('总额', 0, 20), at('1,234', 24, 20), at('.56', 44, 10), at('元', 54, 10),
    ]).page)
    await expect(readPdfText(path, undefined, 100, new AbortController().signal)).resolves.toBe('[Page 1/1]\n总额 1,234.56元')
  })

  it('pages within a single PDF page without reading its entire tail', async () => {
    const { page, pull } = chunkPage(
      [{ str: 'first', hasEOL: true }],
      [{ str: 'second', hasEOL: true }],
      [{ str: 'third', hasEOL: true }],
      [{ str: 'tail' }],
    )
    mockDocument(page)
    await expect(readPdfText(path, '1', 256, new AbortController().signal, { offset: 2, limit: 1 })).resolves
      .toBe('[Page 1/1]\nsecond\nMore lines on page 1. Continue with pages: "1", pdf_mode: "text", and offset: 3.')
    expect(pull).toHaveBeenCalledTimes(3)
  })

  it.each(['1foo', '1-2foo', '1e4', '0', '2-1', '1-', '1-21'])('rejects invalid or unbounded pages %s', async pages => {
    await expect(readPdfText(path, pages, 100, new AbortController().signal)).rejects.toThrow('Invalid PDF page range')
  })

  it.each(['open document', 'prepare page'])('can abort while waiting to %s', async stage => {
    const signal = new AbortController()
    let waiting!: () => void
    const started = new Promise<void>(resolve => { waiting = resolve })
    const destroy = vi.fn()
    if (stage === 'open document') {
      getDocument.mockImplementationOnce(() => {
        waiting()
        return { promise: new Promise(() => {}), destroy }
      })
    } else {
      getDocument.mockReturnValueOnce({ destroy, promise: Promise.resolve({
        numPages: 1, getPage: () => { waiting(); return new Promise(() => {}) },
      }) })
    }
    const reading = readPdfText(path, undefined, 100, signal.signal)
    await started
    const reason = new Error('interrupted')
    signal.abort(reason)
    await expect(reading).rejects.toBe(reason)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('fits an exact UTF-8 output budget and includes the empty-page hint', async () => {
    const result = '[Page 1/1]\n字'
    mockDocument(chunkPage([{ str: '字' }]).page)
    await expect(readPdfText(path, undefined, Buffer.byteLength(result), new AbortController().signal)).resolves.toBe(result)
    mockDocument(chunkPage([]).page)
    await expect(readPdfText(path, undefined, 40, new AbortController().signal)).rejects.toThrow('Read budget')
  })

  it('shares the UTF-8 byte budget across pages', async () => {
    const a = chunkPage([{ str: '字'.repeat(25) }])
    const b = chunkPage([{ str: '字'.repeat(25) }], [{ str: 'unneeded' }])
    const c = chunkPage([{ str: 'unvisited' }])
    const { getPage } = mockDocument(a.page, b.page, c.page)
    await expect(readPdfText(path, undefined, 125, new AbortController().signal)).rejects.toThrow('Read budget')
    expect(b.pull).toHaveBeenCalledTimes(1)
    expect(getPage).toHaveBeenCalledTimes(2)
  })
})
