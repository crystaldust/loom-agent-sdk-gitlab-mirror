import { promises as fs } from "fs"

// Windows 下杀毒 / 索引服务 / file watcher 持有目标时，rename 会抛 EBUSY / EPERM /
// EACCES。短暂退避重试一般能拿到锁；其它错误（ENOENT / ENOSPC 等）不重试，立即抛。
const WINDOWS_RENAME_RETRYABLE_CODES = new Set(["EBUSY", "EPERM", "EACCES"])
const WINDOWS_RENAME_RETRY_DELAYS_MS = [10, 50, 200]

/**
 * fs.rename 包一层 Windows 瞬时锁重试（10/50/200ms）。POSIX 一次到位、不重试。
 * 仅对 EBUSY/EPERM/EACCES 重试，其它错误码立即向上抛。
 */
export async function renameWithRetry(src: string, dst: string): Promise<void> {
  if (process.platform !== "win32") {
    await fs.rename(src, dst)
    return
  }
  let lastErr: unknown
  for (let attempt = 0; attempt <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await fs.rename(src, dst)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (!code || !WINDOWS_RENAME_RETRYABLE_CODES.has(code)) throw err
      lastErr = err
      if (attempt < WINDOWS_RENAME_RETRY_DELAYS_MS.length) {
        await new Promise((resolve) => setTimeout(resolve, WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]))
      }
    }
  }
  throw lastErr
}

async function dirExists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/**
 * replaceDirSafely 连旧目录都无法还原时抛此错误：destDir 已空，旧内容完整保留在
 * backupDir。调用方据此**保留 backupDir 不删除**并提示用户，旧内容可恢复、不丢失。
 */
export class DirReplaceBackupError extends Error {
  constructor(
    public readonly backupDir: string,
    public readonly cause: unknown,
  ) {
    super(`目录替换失败且无法还原旧内容；旧内容已保留在 ${backupDir}，可手动恢复`)
    this.name = "DirReplaceBackupError"
  }
}

/**
 * 用 srcDir 的内容替换 destDir，数据安全 + Windows 友好。
 *
 * 朴素做法 `rm(destDir) + rename(srcDir, destDir)` 在 Windows 上有数据丢失窗口：rm 成功后
 * rename 若被瞬时句柄锁挡下（杀毒 / 索引器 / 正在 watch 的进程），旧目录已删、新目录没进来 →
 * 用户原内容丢失且不可恢复。本函数改「先移开旧目录、再移入新目录、失败把旧目录移回」，
 * 旧内容在新内容确认就位前永不删除：
 *   1. destDir 存在 → rename 到 asideDir（移开，不删）
 *   2. rename(srcDir → destDir)；失败则清掉可能半成的 destDir、把 asideDir 移回原位，再抛原错
 *   3. 若连「移回」都失败（极端：destDir 路径被持久锁穿透全部重试），旧内容仍完整躺在
 *      asideDir → 抛 DirReplaceBackupError(asideDir)，让调用方保留备份目录、不删除。
 * 全程 rename 走 renameWithRetry 吸收 Windows 瞬时锁。这样无论哪条失败路径，旧内容要么
 * 回到 destDir、要么保留在 asideDir，**永不静默丢失**。
 *
 * 约束：
 * - srcDir、destDir、asideDir 三者必须在同一文件系统（rename 跨设备会 EXDEV，不在重试码内、
 *   立即抛）。调用方通常让三者都落在同一父目录下（如 staging 与 target 同在 skills 目录）。
 * - asideDir 当前不存在，且不应落在会被外部枚举的位置（如技能扫描层级）；调用方通常用
 *   staging 子目录，既同盘、又不被扫描。
 * - 普通成功 / 失败路径下 asideDir 残留旧内容，由调用方清理；但收到 DirReplaceBackupError
 *   时调用方必须**保留** asideDir（它是旧内容的唯一副本）。
 */
export async function replaceDirSafely(
  srcDir: string,
  destDir: string,
  asideDir: string,
): Promise<void> {
  const hadOld = await dirExists(destDir)
  if (hadOld) {
    await renameWithRetry(destDir, asideDir)
  }
  try {
    await renameWithRetry(srcDir, destDir)
  } catch (err) {
    if (hadOld) {
      // 还原：清掉可能半成的 destDir，把旧目录移回原位。
      await fs.rm(destDir, { recursive: true, force: true }).catch(() => {})
      try {
        await renameWithRetry(asideDir, destDir)
      } catch (restoreErr) {
        // 连还原都失败：旧内容是唯一副本、仍在 asideDir。抛专用错误让调用方保留它，
        // 而非把原错抛上去后被调用方的 staging 清理顺手删掉 → 旧内容不丢。
        throw new DirReplaceBackupError(asideDir, err)
      }
    }
    throw err
  }
}
