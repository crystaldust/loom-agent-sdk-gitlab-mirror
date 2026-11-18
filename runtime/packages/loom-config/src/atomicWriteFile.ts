import { promises as fs } from "fs"
import { randomBytes } from "crypto"
import { renameWithRetry } from "./fsReplace"

export interface AtomicWriteOptions {
  /** 文件 mode（仅 POSIX 生效）。敏感数据务必传 0o600；否则 rename 替换后会按
   *  默认 umask（典型 0o644）落盘，原本 0o600 的文件会被降权为世界可读。 */
  mode?: number
  /** 文本编码，默认 utf-8。 */
  encoding?: BufferEncoding
}

/**
 * 原子写文件：写 tmp + rename 替换目标。
 *
 * 与 visual-studio 端 File.Replace / File.Move 对齐：进程被 kill / 断电时目标
 * 文件不会被截断为空，避免损坏 ~/.loom/.loom.json、credentials 等敏感配置。
 *
 * 失败路径：writeFile 或 rename 任一抛错都会清理 tmp，再向上抛原错。
 * Windows 下 rename 遇 EBUSY/EPERM/EACCES 自动重试（10ms / 50ms / 200ms）。
 */
export async function atomicWriteFile(
  path: string,
  data: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const tmp = `${path}.tmp-${randomBytes(8).toString("hex")}`
  try {
    await fs.writeFile(tmp, data, {
      encoding: options.encoding ?? "utf-8",
      mode: options.mode,
    })
    await renameWithRetry(tmp, path)
  } catch (e) {
    try {
      await fs.unlink(tmp)
    } catch {
      /* swallow: tmp 可能尚未创建或已被 rename 走 */
    }
    throw e
  }
}
