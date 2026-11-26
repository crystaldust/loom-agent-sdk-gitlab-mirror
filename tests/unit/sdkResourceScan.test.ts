import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scanSdkResource } from '../../runtime/icode/src/cli/sdkResourceScan.js'

class WorkerFixture extends EventTarget {
  static instances: WorkerFixture[] = []
  postMessage = vi.fn()
  terminate = vi.fn()
  unref = vi.fn()

  constructor(readonly specifier: string) {
    super()
    WorkerFixture.instances.push(this)
  }
}

describe('SDK resource scan lifetime', () => {
  beforeEach(() => {
    WorkerFixture.instances = []
    vi.useFakeTimers()
    vi.stubGlobal('Worker', WorkerFixture)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    for (const worker of WorkerFixture.instances) worker.dispatchEvent(new Event('close'))
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function scan(signal: AbortSignal) {
    return scanSdkResource('domain_knowledge', { directory: '/fixture' }, { signal })
  }

  it('returns cancellation and stops waiting without waiting for the native operation', async () => {
    const abort = new AbortController()
    const pending = scan(abort.signal)
    const result = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    const worker = WorkerFixture.instances[0]!
    expect(worker.unref).toHaveBeenCalledOnce()
    abort.abort()
    await result
    expect(worker.specifier).toMatch(/\/cli\/sdkResourceWorker\.js$/)
    expect(worker.terminate).toHaveBeenCalledOnce()
    await expect(scan(new AbortController().signal)).rejects.toThrow('previous scan is still stopping')
    expect(WorkerFixture.instances).toHaveLength(1)
    worker.dispatchEvent(new Event('close'))

    const next = scan(new AbortController().signal)
    const value = { status: 'empty', directory: '/fixture', entryFiles: [], totalMarkdownFiles: 0, truncated: false }
    WorkerFixture.instances[1]!.dispatchEvent(new MessageEvent('message', { data: { ok: true, value } }))
    await expect(next).resolves.toEqual(value)
  })

  it('times out with the configured stage budget and ignores a late reply', async () => {
    const pending = scan(new AbortController().signal)
    const result = expect(pending).rejects.toThrow('Domain knowledge scan timed out after 10000ms')
    const worker = WorkerFixture.instances[0]!
    await vi.advanceTimersByTimeAsync(10_000)
    await result
    expect(worker.terminate).toHaveBeenCalledOnce()
    worker.dispatchEvent(new MessageEvent('message', { data: { ok: true, value: 'late' } }))
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})
