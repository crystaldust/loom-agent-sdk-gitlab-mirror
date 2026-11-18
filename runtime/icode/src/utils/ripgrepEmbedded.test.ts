import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { isAbsolute, join, relative } from 'path'
import { extractEmbeddedRg, isBunVirtualPath, probeRgSpawnable } from './ripgrepEmbedded.js'

const RG_BIN = process.platform === 'win32' ? 'rg.exe' : 'rg'

describe('isBunVirtualPath', () => {
  test('识别 unix 虚拟盘路径', () => {
    expect(isBunVirtualPath('/$bunfs/root/rg')).toBe(true)
  })

  test('识别 Windows 虚拟盘路径（客户实锤形态）', () => {
    expect(
      isBunVirtualPath('B:\\~BUN\\root\\vendor\\ripgrep\\x64-win32\\rg.exe'),
    ).toBe(true)
  })

  test('真实路径不误判', () => {
    expect(isBunVirtualPath('/usr/local/bin/rg')).toBe(false)
    expect(isBunVirtualPath('C:\\Users\\wu\\.loom\\bin\\ripgrep\\rg.exe')).toBe(
      false,
    )
  })
})

describe('extractEmbeddedRg', () => {
  let workDir: string
  let assetPath: string
  const payload = 'fake-rg-binary-payload-0123456789'

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'rg-extract-test-'))
    assetPath = join(workDir, 'asset.bin')
    writeFileSync(assetPath, payload)
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  test('提取出内容一致的真实文件，目录按内容哈希版本化', () => {
    const dest = extractEmbeddedRg(assetPath, workDir)
    expect(dest).not.toBeNull()
    expect(dest!).toContain(join(workDir, 'bin', 'ripgrep'))
    expect(dest!.endsWith(RG_BIN)).toBe(true)
    expect(readFileSync(dest!, 'utf8')).toBe(payload)
  })

  test('unix 下带可执行位', () => {
    if (process.platform === 'win32') return
    const dest = extractEmbeddedRg(assetPath, workDir)
    expect(statSync(dest!).mode & 0o100).toBeTruthy()
  })

  test('幂等：二次调用返回同一路径且不残留 tmp 文件', () => {
    const first = extractEmbeddedRg(assetPath, workDir)
    const second = extractEmbeddedRg(assetPath, workDir)
    expect(second).toBe(first)
    const dir = join(first!, '..')
    const leftovers = require('fs')
      .readdirSync(dir)
      .filter((f: string) => f.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  test('内容变化换目录：新旧版本互不覆盖', () => {
    const first = extractEmbeddedRg(assetPath, workDir)
    writeFileSync(assetPath, payload + '-v2')
    const second = extractEmbeddedRg(assetPath, workDir)
    expect(second).not.toBe(first)
    expect(existsSync(first!)).toBe(true)
    expect(readFileSync(second!, 'utf8')).toBe(payload + '-v2')
  })

  test('资产不可读时 fail-soft 返回 null 而非抛出', () => {
    const dest = extractEmbeddedRg(join(workDir, 'no-such-asset'), workDir)
    expect(dest).toBeNull()
  })

  test('同长度篡改的缓存不被复用：重建为资产原字节（长度判据可被绕过，须全量 sha256）', () => {
    const first = extractEmbeddedRg(assetPath, workDir)
    expect(first).not.toBeNull()
    const tampered = 'evil' + payload.slice(4) // 同长度、不同内容
    writeFileSync(first!, tampered)
    const second = extractEmbeddedRg(assetPath, workDir)
    expect(second).toBe(first)
    expect(readFileSync(second!, 'utf8')).toBe(payload) // 绝不返回篡改内容的可执行文件
  })

  test('symlink 缓存被拒绝并替换为真实文件（执行面不许经 symlink 间接）', () => {
    if (process.platform === 'win32') return // win32 建 symlink 需特权，跳过
    const first = extractEmbeddedRg(assetPath, workDir)
    expect(first).not.toBeNull()
    const target = join(workDir, 'elsewhere-rg')
    writeFileSync(target, payload) // 内容相同也不行——symlink 本身即拒
    rmSync(first!)
    symlinkSync(target, first!)
    const second = extractEmbeddedRg(assetPath, workDir)
    expect(second).toBe(first)
    expect(lstatSync(second!).isSymbolicLink()).toBe(false)
    expect(readFileSync(second!, 'utf8')).toBe(payload)
  })

  test('destRoot 为相对路径时返回绝对路径（codex 第 4 轮 P2：防 chdir 后缓存失效）', () => {
    // LOOM_CONFIG_DIR 可以是相对值；返回路径被双层 memoize 缓存，若保持相对，
    // worktree 进出的 process.chdir 会让它按新 cwd 解析成 ENOENT
    const relRoot = relative(process.cwd(), workDir)
    if (isAbsolute(relRoot)) return // 跨盘符（Windows）等场景构造不出相对路径，跳过
    const dest = extractEmbeddedRg(assetPath, relRoot)
    expect(dest).not.toBeNull()
    expect(isAbsolute(dest!)).toBe(true)
    expect(readFileSync(dest!, 'utf8')).toBe(payload)
  })
})

describe('probeRgSpawnable（codex 第 5 轮：文件存在 ≠ 可执行）', () => {
  test('真 rg 二进制探针通过', () => {
    const vendorRg = join(
      import.meta.dir,
      '..',
      '..',
      'vendor',
      'ripgrep',
      `${process.arch}-${process.platform}`,
      RG_BIN,
    )
    expect(probeRgSpawnable(vendorRg)).toBe(true)
  })

  test('不可执行的假文件探针失败且不抛出（dyld 拒载类场景的代形）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-probe-test-'))
    try {
      const fake = join(dir, RG_BIN)
      writeFileSync(fake, 'not-a-real-binary\n', { mode: 0o755 })
      expect(probeRgSpawnable(fake)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('vendor/ripgrep 入库完整性（dev/test builtin 分支的前提）', () => {
  test('当前平台的 vendor rg 存在（修复前该文件不存在 → Grep 必 ENOENT）', () => {
    // NODE_ENV=test 时 ripgrep.ts 的 __dirname 指向 resources/icode/，与本测试同根
    const vendorRg = join(
      import.meta.dir,
      '..',
      '..',
      'vendor',
      'ripgrep',
      `${process.arch}-${process.platform}`,
      RG_BIN,
    )
    expect(existsSync(vendorRg)).toBe(true)
  })
})
