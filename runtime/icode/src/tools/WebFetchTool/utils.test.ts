import { afterEach, describe, expect, mock, test } from 'bun:test'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'

ensureBootstrapMacro()

let turndownConstructions = 0
let requests = 0

mock.module('axios', () => ({
  default: {
    get: async () => {
      requests++
      return {
        data: Buffer.from('<html><body><h1>fetch-smoke-ok</h1></body></html>'),
        headers: { 'content-type': 'text/html; charset=utf-8' },
        status: 200,
        statusText: 'OK',
      }
    },
    isAxiosError: () => false,
  },
  isAxiosError: () => false,
}))

mock.module('turndown', () => ({
  default: class FakeTurndown {
    constructor() {
      turndownConstructions++
      if (turndownConstructions === 1) {
        throw new Error('transient turndown load failure')
      }
    }

    turndown(html: string): string {
      return `converted:${html.replace(/<[^>]+>/g, '')}`
    }
  },
}))

const { clearWebFetchCache, getURLMarkdownContent } = await import('./utils.js')

describe('getURLMarkdownContent', () => {
  afterEach(() => {
    clearWebFetchCache()
    turndownConstructions = 0
    requests = 0
  })

  test('caches degraded raw HTML while allowing later turndown retry', async () => {
    const url = 'https://docs.python.org/page'

    const first = await getURLMarkdownContent(url, new AbortController())
    expect('type' in first).toBe(false)
    if ('type' in first) throw new Error('unexpected redirect')
    expect(first.content).toContain('<h1>fetch-smoke-ok</h1>')

    const second = await getURLMarkdownContent(url, new AbortController())
    expect('type' in second).toBe(false)
    if ('type' in second) throw new Error('unexpected redirect')
    expect(second.content).toBe('converted:fetch-smoke-ok')

    expect(requests).toBe(1)
    expect(turndownConstructions).toBe(2)
  })
})
