import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  batchParseKey,
  imageRef,
  PARSE_INSTRUCTION_VERSION,
  readParseCache,
  refOfBlock,
  writeParseCache,
} from '../parseCache.js'

let home: string
let prevEnv: string | undefined

beforeEach(() => {
  prevEnv = process.env.LOOM_CONFIG_DIR
  home = mkdtempSync(join(tmpdir(), 'loom-parsecache-'))
  process.env.LOOM_CONFIG_DIR = home
})

afterEach(() => {
  if (prevEnv === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = prevEnv
  rmSync(home, { recursive: true, force: true })
})

const imgBlock = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })

describe('parseCache（spec 2026-08-05 §5）', () => {
  // 跨语言 parity 向量：内核算出的 ref 必须与三宿主图片仓一致，否则宿主存的图与内核写的解析
  // 缓存对不上（缓存永远不命中）。同一条钉在 test/history/imageBlobStore.test.ts /
  // LoomImageBlobStoreTest.kt / LoomImageBlobStoreTests.cs。
  test('imageRef 跨语言一致（parity 向量）', () => {
    expect(imageRef('aGVsbG8tbG9vbQ==')).toBe(
      'd26a0b2f01e3cfcec0265fdffa954a43ac3ca1a7ea689c5a5a0a0569b384a5c0',
    )
  })

  test('imageRef 是内容寻址：同内容同 ref，异内容异 ref', () => {
    expect(imageRef('AAAA')).toBe(imageRef('AAAA'))
    expect(imageRef('AAAA')).not.toBe(imageRef('AAAB'))
    expect(imageRef('AAAA')).toMatch(/^[0-9a-f]{64}$/)
  })

  test('refOfBlock：base64 source 取到 ref；非 base64 / 空 data 返回 null（放弃缓存）', () => {
    expect(refOfBlock(imgBlock('AAAA'))).toBe(imageRef('AAAA'))
    expect(refOfBlock({ type: 'image', source: { type: 'url', url: 'https://x/y.png' } })).toBeNull()
    expect(refOfBlock({ type: 'image', source: { type: 'base64', data: '' } })).toBeNull()
    expect(refOfBlock({ type: 'text', text: 'hi' })).toBeNull()
  })

  test('批键对顺序敏感（重新分批后不该错命中别批的描述）', () => {
    const [a, b] = [imageRef('A'), imageRef('B')]
    expect(batchParseKey([a, b])).not.toBe(batchParseKey([b, a]))
  })

  test('批键含 focus：换关注点是另一条缓存', () => {
    const a = [imageRef('A')]
    expect(batchParseKey(a)).not.toBe(batchParseKey(a, '右上角那个数字'))
  })

  test('写入后读回一致', () => {
    const refs = [imageRef('A'), imageRef('B')]
    writeParseCache(refs, '两张图的描述')
    expect(readParseCache(refs)).toBe('两张图的描述')
  })

  test('未写入 → null；空 refs → null；空文本不写入', () => {
    expect(readParseCache([imageRef('nope')])).toBeNull()
    expect(readParseCache([])).toBeNull()
    writeParseCache([imageRef('A')], '')
    expect(readParseCache([imageRef('A')])).toBeNull()
  })

  test('focus 独立成条，互不覆盖', () => {
    const refs = [imageRef('A')]
    writeParseCache(refs, '通用描述')
    writeParseCache(refs, '右上角是 42', '右上角那个数字')
    expect(readParseCache(refs)).toBe('通用描述')
    expect(readParseCache(refs, '右上角那个数字')).toBe('右上角是 42')
  })

  test('version 不匹配当未命中（盘上文件可能来自别的分支或被手改）', () => {
    const refs = [imageRef('A')]
    const key = batchParseKey(refs)
    const dir = join(home, 'image-store', 'parse', key.slice(0, 2))
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({ version: PARSE_INSTRUCTION_VERSION + 1, refs, text: '旧版本描述', createdAt: 0 }),
    )
    expect(readParseCache(refs)).toBeNull()
  })

  test('损坏的 JSON 当未命中，不抛（缓存层故障不能影响会话）', () => {
    const refs = [imageRef('A')]
    const key = batchParseKey(refs)
    const dir = join(home, 'image-store', 'parse', key.slice(0, 2))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${key}.json`), '{ not json')
    expect(() => readParseCache(refs)).not.toThrow()
    expect(readParseCache(refs)).toBeNull()
  })

  test('sidecar 里记着 refs（宿主 sweep 靠它判断还有没有人引用）', async () => {
    const refs = [imageRef('A'), imageRef('B')]
    writeParseCache(refs, 'x')
    const key = batchParseKey(refs)
    const raw = await Bun.file(join(home, 'image-store', 'parse', key.slice(0, 2), `${key}.json`)).json()
    expect(raw.refs).toEqual(refs)
  })
})
