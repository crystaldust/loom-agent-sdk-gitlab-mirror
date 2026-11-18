import { promises as fs } from "fs"
import { dirname, join, resolve, sep } from "path"
import { unzipSync } from "fflate"

/**
 * 跨平台 zip 解压（纯 JS / fflate），宿主层单一来源。
 *
 * 替代「spawn 系统 unzip 命令」：Windows 默认无 unzip、精简容器常缺 unzip/tar，
 * 委托外部命令意味着「功能能否用」取决于运行环境恰好装没装某个工具，不满足
 * 跨平台稳定的目标。fflate 是纯 JS、所有平台行为一致，且与 icode 内核
 * resources/icode/src/utils/dxt/zip.ts 同选型、同安全模型。
 *
 * 安全性结构性增强：我们自己决定每个字节写到哪 → zip-slip 只要校验 entry 名即可
 * 彻底拦截；且只写普通文件、绝不创建 symlink → symlink 逃逸物理上不可能发生
 * （比 unzip 命令更安全）。
 */

export interface ZipLimits {
  /** 单个文件解压后最大字节数 */
  maxFileSize: number
  /** 整个归档解压后总字节数上限 */
  maxTotalSize: number
  /** 归档内最大文件数 */
  maxFileCount: number
  /** 压缩比上限（总解压 / 总压缩）；超过视为 zip 炸弹 */
  maxCompressionRatio: number
}

/** 与内核 dxt/zip.ts LIMITS 对齐；技能包远低于此，仅作恶意包兜底。 */
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxFileSize: 512 * 1024 * 1024,
  maxTotalSize: 1024 * 1024 * 1024,
  maxFileCount: 100000,
  maxCompressionRatio: 50,
}

/**
 * 技能包专用限额（远小于通用归档）。技能是 SKILL.md + 少量脚本 / 引用，KB～MB 级；
 * unzipSync 会同步把整包 materialize 进宿主线程内存，故收紧到几十 MB，避免一个压缩比
 * 合规（< 50:1）但解压后接近 1GB 的「准合规大包」卡死 / OOM 扩展宿主。同步远端技能时
 * 经 extractZipToDir 的 opts.limits 传入。
 */
export const SKILL_ZIP_LIMITS: ZipLimits = {
  maxFileSize: 32 * 1024 * 1024,
  maxTotalSize: 64 * 1024 * 1024,
  maxFileCount: 5000,
  maxCompressionRatio: 50,
}

export interface ExtractZipOptions {
  /** 覆盖默认安全限额（一般不用动）。 */
  limits?: Partial<ZipLimits>
}

/**
 * zip entry 名安全判定（平台无关）。
 *
 * 不依赖 path.isAbsolute / path.normalize —— 它们的行为随宿主 OS 变化（win32 上
 * `/a` 不算绝对、posix 上 `C:\x` 不算绝对），用于校验「来自不可信归档的 entry 名」
 * 会留缝。这里用平台无关的字面规则，是 loomx isSafeZipEntryName 与内核
 * containsPathTraversal 两者的并集：
 *  - 空名
 *  - 含 NUL 字符：恶意截断
 *  - 含 backslash：zip 规范用 forward slash，backslash 非法且会被各平台不同解释 → 逃逸风险
 *  - 绝对路径（前导 /）
 *  - Windows 盘符（C: 开头）
 *  - 任意 `..` 路径段
 */
export function isZipEntryPathSafe(name: string): boolean {
  if (!name) return false
  if (name.includes("\0")) return false
  if (name.includes("\\")) return false
  if (name.startsWith("/")) return false
  if (/^[a-zA-Z]:/.test(name)) return false
  if (name.split("/").some((seg) => seg === "..")) return false
  return true
}

/**
 * 从 zip 中央目录解析 Unix 文件 mode（name → st_mode）。
 *
 * fflate 的 unzipSync 只返回 Record<path, Uint8Array>，不暴露 external file
 * attributes → 可执行位（+x）会丢，所有文件退化为默认权限。技能包若含可执行脚本
 * 时需要靠这个 helper 补回。逐字移植自内核 dxt/zip.ts parseZipModes。
 *
 * 仅返回 Unix 主机创建的条目（versionMadeBy 高字节 === 3）；其它主机或无 mode 位
 * 的条目省略，调用方把「缺 key」当「用默认 mode」。
 * 不处理 ZIP64（>4GB 或 >65535 条目时返回 {}），技能包远不及此。
 */
export function parseZipModes(data: Uint8Array): Record<string, number> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const modes: Record<string, number> = {}

  // End of Central Directory（sig 0x06054b50）落在尾部 22 + 65535 字节内，倒着扫。
  const minEocd = Math.max(0, buf.length - 22 - 0xffff)
  let eocd = -1
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return modes

  const entryCount = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)

  // 遍历中央目录条目（sig 0x02014b50）：46 字节定长头 + 变长 name/extra/comment。
  for (let i = 0; i < entryCount; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break
    const versionMadeBy = buf.readUInt16LE(off + 4)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const externalAttr = buf.readUInt32LE(off + 38)
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen)

    // versionMadeBy 高字节 = 主机 OS，3 = Unix；Unix zip 的 externalAttr 高 16 位是 st_mode。
    if (versionMadeBy >> 8 === 3) {
      const mode = (externalAttr >>> 16) & 0xffff
      if (mode) modes[name] = mode
    }

    off += 46 + nameLen + extraLen + commentLen
  }

  return modes
}

interface ZipBombState {
  fileCount: number
  totalUncompressedSize: number
  compressedSize: number
}

/**
 * filter 期单条目早拒：路径安全 + 文件数 / 总大小 / 压缩比上限。不安全/触限即抛错。
 * declaredSize 是头部声明的大小（取 originalSize 与 size 较大值，二者皆可篡改），仅作早拒；
 * 真实写出大小由 extractZipToDir 解出后按 content.byteLength 权威复核。
 */
function assertEntryWithinLimits(
  name: string,
  declaredSize: number,
  state: ZipBombState,
  limits: ZipLimits,
): void {
  state.fileCount++

  if (state.fileCount > limits.maxFileCount) {
    throw new Error(`归档文件数过多：${state.fileCount}（上限 ${limits.maxFileCount}）`)
  }
  if (!isZipEntryPathSafe(name)) {
    throw new Error(`归档含不安全路径条目（路径穿越 / 绝对路径 / 盘符），已拒绝解压：${name}`)
  }
  if (declaredSize > limits.maxFileSize) {
    throw new Error(
      `文件「${name}」过大：${Math.round(declaredSize / 1024 / 1024)}MB（上限 ${Math.round(limits.maxFileSize / 1024 / 1024)}MB）`,
    )
  }

  state.totalUncompressedSize += declaredSize
  if (state.totalUncompressedSize > limits.maxTotalSize) {
    throw new Error(
      `归档解压总大小过大：${Math.round(state.totalUncompressedSize / 1024 / 1024)}MB（上限 ${Math.round(limits.maxTotalSize / 1024 / 1024)}MB）`,
    )
  }

  const ratio = state.compressedSize > 0 ? state.totalUncompressedSize / state.compressedSize : 0
  if (ratio > limits.maxCompressionRatio) {
    throw new Error(`可疑压缩比 ${ratio.toFixed(1)}:1（上限 ${limits.maxCompressionRatio}:1），疑似 zip 炸弹`)
  }
}

/**
 * 把 zip 字节解压到 destDir（destDir 须已存在）。
 *
 * - 纯 JS（fflate.unzipSync），跨平台一致、无系统命令依赖。
 * - 拦截 zip-slip（绝对路径 / .. / 盘符 / backslash）与 zip 炸弹（文件数 / 总大小 / 压缩比）。
 * - 只写普通文件 + 目录，绝不创建 symlink → symlink 逃逸物理上不可能。
 * - 还原 Unix 可执行位（+x，仅在归档记录了执行位时），其余权限走系统默认。
 * - 任一条目不安全或触限即抛错；调用方负责清理 staging。
 *
 * 注意：unzipSync 同步解压并把整个归档读进内存。技能包是 KB～MB 级，影响可忽略；
 * 超大恶意包由上面的 zip 炸弹限额兜底。内核同样选 sync 版（避免 fflate worker 在
 * bun 下崩溃）。
 */
export async function extractZipToDir(
  zipData: Buffer | Uint8Array,
  destDir: string,
  opts: ExtractZipOptions = {},
): Promise<void> {
  const limits: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...opts.limits }
  const bytes = zipData instanceof Uint8Array ? zipData : new Uint8Array(zipData)

  const state: ZipBombState = {
    fileCount: 0,
    totalUncompressedSize: 0,
    compressedSize: bytes.length,
  }

  // filter 在解压每个条目前先跑校验，触限/不安全即抛（fflate 会把同步异常向上传播）。
  // 用 max(originalSize, size) 而非单看 originalSize：两者都来自可篡改的中央目录头，store
  // 条目 fflate 实际写出的是 size（压缩=原始）字节，攻击者把 originalSize 谎报成 1、size 留真
  // 即可绕过——取较大值在 fflate 拷贝字节前就拦下（早拒 + 保内存）。
  const entries = unzipSync(bytes, {
    filter: (file) => {
      assertEntryWithinLimits(file.name, Math.max(file.originalSize ?? 0, file.size ?? 0), state, limits)
      return true
    },
  })

  // 权威大小复核：originalSize / size 均可篡改，filter 只是早拒；真正写盘的是 fflate 解出的
  // 真实字节。deflate 条目尤甚——header 可谎报 originalSize 极小却 inflate 出巨量数据。故按
  // content.byteLength 重新统计 maxFileSize / maxTotalSize / 压缩比，全过才落盘；任一超限在写
  // 任何文件前抛，避免恶意包绕过 SKILL_ZIP_LIMITS 写出远超上限的内容。
  let realTotal = 0
  for (const [relPath, content] of Object.entries(entries)) {
    const realSize = content.byteLength
    if (realSize > limits.maxFileSize) {
      throw new Error(
        `文件「${relPath}」过大：${Math.round(realSize / 1024 / 1024)}MB（上限 ${Math.round(limits.maxFileSize / 1024 / 1024)}MB）`,
      )
    }
    realTotal += realSize
    if (realTotal > limits.maxTotalSize) {
      throw new Error(
        `归档解压总大小过大：${Math.round(realTotal / 1024 / 1024)}MB（上限 ${Math.round(limits.maxTotalSize / 1024 / 1024)}MB）`,
      )
    }
  }
  const realRatio = bytes.length > 0 ? realTotal / bytes.length : 0
  if (realRatio > limits.maxCompressionRatio) {
    throw new Error(`可疑压缩比 ${realRatio.toFixed(1)}:1（上限 ${limits.maxCompressionRatio}:1），疑似 zip 炸弹`)
  }

  const modes = parseZipModes(bytes)
  const destRoot = resolve(destDir)

  for (const [relPath, content] of Object.entries(entries)) {
    // 纵深防御：filter 已校验，这里再核一次，并确保最终写入路径仍在 destDir 内。
    if (!isZipEntryPathSafe(relPath)) {
      throw new Error(`归档含不安全路径条目，已拒绝解压：${relPath}`)
    }
    const fullPath = resolve(destRoot, relPath)
    if (fullPath !== destRoot && !fullPath.startsWith(destRoot + sep)) {
      throw new Error(`归档条目逃出目标目录，已拒绝解压：${relPath}`)
    }
    // 解析后等于根目录（"." / "./" 这类退化条目）：无实际文件可写，跳过；
    // 否则下面会对 destRoot 目录本身 writeFile 触发 EISDIR，整个解压被一个空条目搞挂。
    if (fullPath === destRoot) {
      continue
    }

    // 目录条目（路径以 / 结尾）只建目录。
    if (relPath.endsWith("/")) {
      await fs.mkdir(fullPath, { recursive: true })
      continue
    }

    await fs.mkdir(dirname(fullPath), { recursive: true })
    await fs.writeFile(fullPath, content)

    // 还原 +x（仅归档记录了执行位时）；chmod 在 Windows 上基本 no-op，吞错无害。
    const mode = modes[relPath]
    if (mode && mode & 0o111) {
      await fs.chmod(fullPath, mode & 0o777).catch(() => {})
    }
  }
}
