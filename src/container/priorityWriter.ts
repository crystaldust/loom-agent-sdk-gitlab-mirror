import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { MAX_BRIDGE_FRAME_BYTES } from '../protocol/bridgeV1.js'

export class PriorityNdjsonWriter {
  private readonly highQueue: string[] = []
  private readonly lowQueue: string[] = []
  private flushing = false
  private closed = false

  constructor(
    private readonly stream: Writable,
    private readonly onError?: (err: Error) => void,
  ) {
    this.stream.on('error', (err) => {
      this.closed = true
      this.highQueue.length = 0
      this.lowQueue.length = 0
      this.onError?.(err)
    })
  }

  writeControl(frame: unknown): void {
    this.enqueue(frame, 'high')
  }

  writeBulk(frame: unknown): void {
    this.enqueue(frame, 'low')
  }

  close(): void {
    this.closed = true
    this.highQueue.length = 0
    this.lowQueue.length = 0
  }

  private enqueue(frame: unknown, priority: 'high' | 'low'): void {
    if (this.closed || this.stream.destroyed || !this.stream.writable) return
    const serialized = `${JSON.stringify(frame)}\n`
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BRIDGE_FRAME_BYTES) {
      this.onError?.(new Error(`Outbound bridge frame exceeds maximum size (${MAX_BRIDGE_FRAME_BYTES} bytes)`))
      return
    }
    if (priority === 'high') {
      this.highQueue.push(serialized)
    } else {
      this.lowQueue.push(serialized)
    }
    if (!this.flushing) {
      this.flush()
    }
  }

  private flush(): void {
    if (this.closed || this.flushing) return
    this.flushing = true

    const pump = () => {
      if (this.closed || this.stream.destroyed || !this.stream.writable) {
        this.flushing = false
        return
      }
      while (this.highQueue.length > 0 || this.lowQueue.length > 0) {
        // Control-plane frames always preempt bulk LLM stream chunks.
        const nextLine = this.highQueue.length > 0 ? this.highQueue.shift()! : this.lowQueue.shift()!
        const canContinue = this.stream.write(nextLine, 'utf8')
        if (!canContinue) {
          this.stream.once('drain', pump)
          return
        }
      }
      this.flushing = false
    }

    pump()
  }
}

export function attachBoundedNdjsonReader(options: {
  stream: Readable
  maxFrameBytes?: number
  onLine: (line: string) => void
  onEnd?: () => void
  onError: (err: Error) => void
}): void {
  const maxBytes = options.maxFrameBytes ?? MAX_BRIDGE_FRAME_BYTES
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  let overflowed = false

  const drainLines = () => {
    let nlIdx = buffer.indexOf('\n')
    while (nlIdx !== -1) {
      let line = buffer.slice(0, nlIdx)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      buffer = buffer.slice(nlIdx + 1)
      if (Buffer.byteLength(line, 'utf8') > maxBytes) {
        overflowed = true
        buffer = ''
        options.onError(new Error(`Inbound NDJSON frame exceeded maximum allowed size (${maxBytes} bytes)`))
        return
      }
      if (line.trim().length > 0) {
        options.onLine(line)
      }
      nlIdx = buffer.indexOf('\n')
    }
    if (Buffer.byteLength(buffer, 'utf8') > maxBytes) {
      overflowed = true
      buffer = ''
      options.onError(new Error(`Inbound unterminated NDJSON line exceeded maximum allowed size (${maxBytes} bytes)`))
    }
  }

  options.stream.on('data', (chunk: Buffer | string) => {
    if (overflowed) return
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    drainLines()
  })

  options.stream.on('end', () => {
    if (!overflowed) {
      buffer += decoder.end()
      drainLines()
      buffer = ''
    }
    options.onEnd?.()
  })

  options.stream.on('error', (err) => {
    if (overflowed) return
    options.onError(err)
  })
}
