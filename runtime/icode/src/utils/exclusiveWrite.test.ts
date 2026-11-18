import { describe, expect, it, beforeEach } from 'bun:test'
import { mkdtemp, readFile, stat, symlink, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { writeFileExclusive } from './exclusiveWrite.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'exw-'))
})

describe('writeFileExclusive', () => {
  it('writes when the path is empty', async () => {
    const p = join(dir, 'a.txt')
    expect(await writeFileExclusive(p, 'hello')).toBe('written')
    expect(await readFile(p, 'utf-8')).toBe('hello')
  })

  it('is idempotent when the existing file is complete', async () => {
    const p = join(dir, 'b.txt')
    await writeFileExclusive(p, 'hello')
    expect(await writeFileExclusive(p, 'hello')).toBe('already-complete')
    expect(await readFile(p, 'utf-8')).toBe('hello')
  })

  // 幂等命中必须把 mtime 推到现在：清理按 mtime 删（cleanup.ts 的 unlinkIfOld），
  // 而落盘文件写一次后 mtime 就冻住。长期活跃的会话反复引用同一段超大内容时
  // （内容哈希命名 → 每次都命中这一支），30 天后文件被清掉但 transcript 里的引用块
  // 还在，模型被指令去读一个已不存在的路径。
  it('refreshes mtime on an idempotent hit so cleanup does not reap a live reference', async () => {
    const p = join(dir, 'b2.txt')
    await writeFileExclusive(p, 'hello')
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000)
    await utimes(p, old, old)
    expect((await stat(p)).mtimeMs).toBeLessThan(Date.now() - 300 * 24 * 60 * 60 * 1000)

    expect(await writeFileExclusive(p, 'hello')).toBe('already-complete')
    expect((await stat(p)).mtimeMs).toBeGreaterThan(Date.now() - 60_000)
  })

  // 核心回归：'wx' 的 O_CREAT|O_EXCL 让文件在数据写完之前就存在于路径上，一次写到
  // 一半失败（ENOSPC / 进程被 kill / 上层超时后放弃在途写）会留下残缺文件且 Node
  // 不回滚。旧实现把随后的 EEXIST 直接当成功，调用方于是对模型断言「完整内容已保存
  // 在此」——模型读到截断内容却按指令声称读了全文。
  it('repairs a truncated leftover instead of reporting success', async () => {
    const p = join(dir, 'c.txt')
    const full = 'x'.repeat(150_000)
    await writeFile(p, full.slice(0, 100), 'utf-8') // 上一次写只落了 100 字节

    expect(await writeFileExclusive(p, full)).toBe('repaired')
    expect(await readFile(p, 'utf-8')).toBe(full)
  })

  it('repairs when the leftover is a zero-byte file', async () => {
    const p = join(dir, 'd.txt')
    await writeFile(p, '', 'utf-8')
    expect(await writeFileExclusive(p, 'complete')).toBe('repaired')
    expect(await readFile(p, 'utf-8')).toBe('complete')
  })

  // 字节数判据必须按 UTF-8 字节算，不能按 content.length：中文下字符数只有字节数的
  // 1/3，用 length 比对会把「已完整落盘的中文文件」误判成残缺并每轮重写一次。
  it('compares UTF-8 byte length, not character count', async () => {
    const p = join(dir, 'e.txt')
    const cjk = '中文内容'.repeat(1000) // 4000 chars / 12000 bytes
    await writeFileExclusive(p, cjk)
    expect(await writeFileExclusive(p, cjk)).toBe('already-complete')
  })

  it('propagates non-EEXIST write failures to the caller', async () => {
    // 目标路径的父级是一个文件而不是目录 → ENOTDIR
    const notADir = join(dir, 'file')
    await writeFile(notADir, 'x', 'utf-8')
    await expect(
      writeFileExclusive(join(notADir, 'nested.txt'), 'y'),
    ).rejects.toThrow()
  })

  it('rejects a symlinked destination without modifying target mtime or contents', async () => {
    const victim = join(dir, 'victim.txt')
    const content = 'victim-secret'
    await writeFile(victim, content, 'utf-8')
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    await utimes(victim, old, old)
    const oldMtime = (await stat(victim)).mtimeMs

    const linkPath = join(dir, 'link.txt')
    await symlink(victim, linkPath)
    await expect(writeFileExclusive(linkPath, content)).rejects.toThrow(/symlink|unsafe/i)
    await expect(writeFileExclusive(linkPath, 'different-content')).rejects.toThrow(/symlink|unsafe/i)
    expect((await stat(victim)).mtimeMs).toBe(oldMtime)
    expect(await readFile(victim, 'utf-8')).toBe(content)
  })
})
