/**
 * 落盘模块共用的「独占写 + 完整性校验」。
 *
 * 两个落盘模块（toolResultStorage / userInputStorage）都用 `flag: 'wx'` 写、把
 * EEXIST 当成幂等命中。**但文件存在 ≠ 内容完整**：'wx' 的语义是 O_CREAT|O_EXCL，
 * 文件在数据写完之前就已经存在于路径上。一次写到一半失败（ENOSPC / EIO / 进程被
 * kill / 上层 Promise.race 超时后放弃等待在途写）会留下一个残缺文件，而 Node 的
 * writeFile 不做回滚。此后任何走同一路径的写入都拿到 EEXIST——直接当成功，调用方
 * 就会对模型断言「完整内容已保存在此」，模型读到截断内容却按指令声称读了全文。
 * 这是静默的内容污染，比读不到更糟。
 *
 * 撞 EEXIST 在两个模块上都是**常走路径**而非极端情况：
 *  - tool result 按 toolUseId 命名，microcompact 每轮重放同一条消息即撞
 *  - user input 按内容哈希命名，用户重发同一段文本即撞
 *
 * 故 EEXIST 分支必须比对字节数，不符就删掉重写。
 */

import { constants as fsConstants } from 'fs'
import { lstat, open, unlink, utimes } from 'fs/promises'
import { getErrnoCode } from './errors.js'

async function writeAndSyncFile(
  filepath: string,
  content: string,
  modeFlag: 'wx' | 'w',
): Promise<void> {
  const buf = Buffer.from(content, 'utf8')
  const openFlags =
    modeFlag === 'wx'
      ? fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
      : fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(filepath, openFlags, 0o600)
  try {
    let offset = 0
    while (offset < buf.length) {
      const { bytesWritten } = await handle.write(buf, offset, buf.length - offset)
      if (bytesWritten <= 0) {
        throw new Error(`Short write while writing ${filepath}`)
      }
      offset += bytesWritten
    }
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export type ExclusiveWriteOutcome =
  /** 路径原本为空，本次写入 */
  | 'written'
  /** 路径已有同样字节数的文件，幂等命中，未重写 */
  | 'already-complete'
  /** 路径上是残缺文件（字节数不符），已删除并重写 */
  | 'repaired'

/**
 * 独占写入 filepath。已存在且字节数一致 → 幂等返回；字节数不一致 → 判定为上一次
 * 写入未完成，删除后重写。失败一律抛出，由调用方决定降级形态。
 *
 * 调用前提：同一 filepath 恒对应同一段 content（tool result 由 toolUseId + 内容
 * 确定性保证，user input 由内容哈希保证）。字节数因此是充分判据——不需要读回全文
 * 比对，那会把每轮重放的成本从一次 stat 抬成一次全量读。
 */
export async function writeFileExclusive(
  filepath: string,
  content: string,
): Promise<ExclusiveWriteOutcome> {
  try {
    await writeAndSyncFile(filepath, content, 'wx')
    return 'written'
  } catch (error) {
    if (getErrnoCode(error) !== 'EEXIST') throw error
  }

  const expectedBytes = Buffer.byteLength(content, 'utf8')
  let existingBytes: number | undefined
  try {
    const lst = await lstat(filepath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error(`Refusing unsafe artifact target at ${filepath}`)
    }
    existingBytes = lst.size
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') throw err
    // 文件在 EEXIST 与 lstat 之间消失（并发清理 / 外部删除）——当作不完整走重写
  }
  if (existingBytes === expectedBytes) {
    // 幂等命中也要把 mtime 推到现在：清理按 mtime 删（cleanup.ts 的 unlinkIfOld），
    // 而落盘文件写一次后 mtime 就冻住了。一个长期活跃的会话反复引用同一段超大内容
    // （内容哈希命名 → 每次都命中这一支），30 天后文件被清掉，但 transcript 里的
    // 引用块还在——模型被指令去读一个已不存在的路径。
    // 刷新失败不致命：文件仍在，只是可能被提前回收，比写失败轻得多。
    try {
      const now = new Date()
      await utimes(filepath, now, now)
    } catch {
      // 忽略：只读挂载 / 权限受限时保持原 mtime
    }
    return 'already-complete'
  }

  // 已经确认盘上那份不可用，删掉重写。unlink 失败不致命（文件可能已被别人删掉），
  // 后面的 writeFile 会给出真正的失败原因。这里用 'w' 而非 'wx'：刚 unlink 过，
  // 再撞 EEXIST 只可能是并发写入者，而按上面的调用前提它写的是同一段内容，覆盖
  // 结果一致。
  try {
    await unlink(filepath)
  } catch {
    // 忽略：文件可能已不存在
  }
  await writeAndSyncFile(filepath, content, 'w')
  return 'repaired'
}
