import { describe, expect, it } from 'bun:test'
import { StreamTextBoundary } from './streamTextBoundary.js'

describe('incremental fenced-code boundaries', () => {
  it.each([1, 2, 8, 256, 100000])('handles fences and trailing prose across %s-character deltas', stride => {
    const code = 'intro\n  ```ts\n' + 'x'.repeat(10000) + '\n  ```\n'
    const text = code + 'remaining prose'
    const boundary = new StreamTextBoundary()
    for (let n = Math.min(stride, text.length); ; n = Math.min(text.length, n + stride)) {
      const result = boundary.read(text.slice(0, n))
      if (n === text.length) {
        expect(result).toEqual({ insideFence: false, start: code.length })
        break
      }
    }
  })

  it('does not close on a shorter fence, a different marker or a code line with trailing characters', () => {
    const boundary = new StreamTextBoundary()
    let text = '~~~~\n```\n~~~\n~~~~not a closing fence\n'
    expect(boundary.read(text).insideFence).toBe(true)
    text += '~~~~\nprose'
    expect(boundary.read(text)).toEqual({ insideFence: false, start: text.length - 5 })
  })

  it('reconsiders a partial closing line without exposing code as prose', () => {
    const boundary = new StreamTextBoundary()
    expect(boundary.read('```\ncode\n```')).toEqual({ insideFence: false, start: 12 })
    expect(boundary.read('```\ncode\n```not closed').insideFence).toBe(true)
  })
})
