import { describe, expect, test } from 'bun:test'
import { bytesEqual, computeLineStats, decodeText, diffFile } from './computeDiff.js'

describe('bytesEqual', () => {
  test('字节级相等判定', () => {
    expect(bytesEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true)
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false)
    expect(bytesEqual(new Uint8Array([1, 2, 4]), new Uint8Array([1, 2, 3]))).toBe(false)
    expect(bytesEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true)
  })
})

describe('decodeText', () => {
  test('UTF-8 文本正常解码', () => {
    const r = decodeText(new TextEncoder().encode('hello\n中文\n'))
    expect(r.ok).toBe(true)
  })
  test('二进制（含非法 UTF-8 序列）判为不可统计', () => {
    const r = decodeText(new Uint8Array([0x00, 0xff, 0xfe, 0x81]))
    expect(r.ok).toBe(false)
  })
})

describe('computeLineStats', () => {
  test('基线 → 当前：新增块累加 additions，删除块累加 deletions', async () => {
    const stats = await computeLineStats('a\nb\nc\n', 'a\nx\nc\n')
    expect(stats).toEqual({ additions: 1, deletions: 1 })
  })

  test('新建文本全量新增；删除文本全量删除', async () => {
    expect(await computeLineStats('', 'a\nb\n')).toEqual({ additions: 2, deletions: 0 })
    expect(await computeLineStats('a\nb\n', '')).toEqual({ additions: 0, deletions: 2 })
  })

  test('CRLF 与 LF 视为同一逻辑行', async () => {
    const stats = await computeLineStats('a\r\nb\r\n', 'a\nb\n')
    expect(stats).toEqual({ additions: 0, deletions: 0 })
  })

  test('末尾无换行 → 有换行：token 层差异按改一行计（+1 -1，仍算文件变更）', async () => {
    const stats = await computeLineStats('a\nb', 'a\nb\n')
    expect(stats).toEqual({ additions: 1, deletions: 1 })
  })

  test('超编辑距离输入返回 null（不可统计），不返回假零值', async () => {
    const big1 = Array.from({ length: 5000 }, (_, i) => `line-${i}`).join('\n')
    const big2 = Array.from({ length: 5000 }, (_, i) => `other-${i}`).join('\n')
    const stats = await computeLineStats(big1, big2)
    expect(stats).toBeNull()
  })
})

describe('diffFile', () => {
  const enc = (s: string) => new TextEncoder().encode(s)

  test('两侧都不存在 → identical', async () => {
    expect(await diffFile({ exists: false }, { exists: false })).toEqual({ kind: 'identical' })
  })

  test('不存在 → 存在（空文件）→ added，与「存在但空内容」严格区分', async () => {
    const added = await diffFile({ exists: false }, { exists: true, bytes: new Uint8Array(0) })
    expect(added.kind).toBe('changed')
    if (added.kind === 'changed') {
      expect(added.changeKind).toBe('added')
      expect(added.textStats).toEqual({ additions: 0, deletions: 0 })
    }
  })

  test('存在 → 不存在 → deleted 全量删除', async () => {
    const deleted = await diffFile(
      { exists: true, bytes: enc('a\nb\n') },
      { exists: false },
    )
    expect(deleted.kind).toBe('changed')
    if (deleted.kind === 'changed') {
      expect(deleted.changeKind).toBe('deleted')
      expect(deleted.textStats).toEqual({ additions: 0, deletions: 2 })
    }
  })

  test('字节相同 → identical（含空内容）', async () => {
    expect(
      await diffFile(
        { exists: true, bytes: new Uint8Array(0) },
        { exists: true, bytes: new Uint8Array(0) },
      ),
    ).toEqual({ kind: 'identical' })
  })

  test('二进制变化 → 计文件数、行数未知', async () => {
    const r = await diffFile(
      { exists: true, bytes: new Uint8Array([0x00, 0x01, 0xff, 0xfe]) },
      { exists: true, bytes: new Uint8Array([0x00, 0x02, 0xff, 0xfe]) },
    )
    expect(r.kind).toBe('changed')
    if (r.kind === 'changed') {
      expect(r.binary).toBe(true)
      expect(r.textStats).toBeUndefined()
      expect(r.statsUnavailableReason).toBe('binary')
    }
  })

  test('纯行尾差异（CRLF→LF）→ 逻辑行相同：changed 但行数 0/0', async () => {
    const r = await diffFile(
      { exists: true, bytes: enc('a\r\nb\r\n') },
      { exists: true, bytes: enc('a\nb\n') },
    )
    expect(r.kind).toBe('changed')
    if (r.kind === 'changed') {
      expect(r.textStats).toEqual({ additions: 0, deletions: 0 })
    }
  })
})
