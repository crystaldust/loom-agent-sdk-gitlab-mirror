import { promises as fs } from "fs"
import { dirname, join } from "path"
import { globalConfigPath } from "./paths"

/**
 * 全局配置跨进程锁（spec 2026-07-30 §6.1）。所有**写** `~/.loom` 全局配置的 TS 端
 * 都必须经过这里：VSCode 扩展的 MCP 面板、loom-cli 的 onboarding 补丁。
 *
 * 三把锁都持有才算拿到写权：
 * - primary 与配置文件名解耦，配置改名后锁名不变，升级后的写入者之间始终互斥
 * - legacy 写死为旧配置名派生的锁名，让尚未升级、仍锁 `.loom.json.lock` 的宿主
 *   与本进程互斥
 * - derived = `<本次解析出的配置文件>.lock`，这是**内核**的锁名（config.ts
 *   saveConfigWithLock 用 `${file}.lock`）。内核是这个文件的第 5 个写入者、也是最频繁的
 *   那个（登录态 / 项目信任 / 运行状态都由它写），漏掉它 = 面板写与 daemon 写不互斥，
 *   双方各基于自己的旧快照整文件写回、丢对方字段。改名前 legacy 恰好等于内核锁，所以
 *   这条不是新需求而是**改名后必须补回的等价物**。
 *
 * ⚠️ LEGACY_LOCK_FILE_NAME 不得改成从当前配置路径派生 —— 配置改名后它会跟着变，
 * 与未升级宿主锁的不再是同一个文件，互斥当场失效、并发写丢配置。要一直保留到所有
 * 宿主版本都跨过 Phase 1。Kotlin / C# 各有一份平行副本，靠 mcpLockNameParity 守护。
 */
export const LOCK_FILE_NAME = ".mcp-config.lock"
export const LEGACY_LOCK_FILE_NAME = ".loom.json.lock"

export interface GlobalConfigLockOptions {
  /** 写进 owner.json 供诊断，取值如 "vscode" / "loom-cli"。 */
  host: string
  lockRetryDelayMs?: number
  /** 整个加锁过程（三把锁合计）的上界，不是每把锁各一份。 */
  lockTimeoutMs?: number
  staleLockMs?: number
  now?: () => number
  ownerId?: string
  log?: (line: string) => void
  /** 锁内解析配置路径用；仅测试需要覆盖。 */
  env?: NodeJS.ProcessEnv
  /**
   * 覆盖锁内的路径解析。调用方自己有解析入口（如 VSCode 的
   * `LoomMcpConfigService.getConfigPath()`，测试会 mock 它）时必须传，否则本函数用
   * 自己算出的路径去读写，调用方那层的覆盖就被绕过了。
   *
   * ⚠️ 传的必须是**函数**而不是路径：解析要在锁内发生（见函数注释）。
   */
  resolveConfigPath?: () => string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isEEXIST(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === "EEXIST"
}

/** 锁是**配置目录**级的（与具体文件名无关），这样新旧配置名的写入者之间互斥仍然成立。 */
export function globalConfigLockPaths(configDir: string): { primary: string; legacy: string } {
  return {
    primary: join(configDir, LOCK_FILE_NAME),
    legacy: join(configDir, LEGACY_LOCK_FILE_NAME),
  }
}

/**
 * 取三把锁执行 fn，并把**锁内解析出的配置路径**交给它。
 *
 * 传入的是**配置目录**而不是配置文件路径：锁与文件名解耦是本设计的要点，而且解析必须
 * 在锁内做 —— 解析依赖 existsSync，而从锁外解析到真正拿到锁之间可能有数秒等待，其间
 * 另一个 writer（含 migration）会创建 `.loom{suffix}.json`。用锁外快照就会让读、备份、
 * 写全部落在已被弃用的 legacy 文件上，本次写入对所有人不可见。
 */
export async function withGlobalConfigLock<T>(
  configDir: string,
  opts: GlobalConfigLockOptions,
  fn: (cfgPath: string) => Promise<T>,
): Promise<T> {
  const retryDelayMs = opts.lockRetryDelayMs ?? 50
  const timeoutMs = opts.lockTimeoutMs ?? 5_000
  const staleLockMs = opts.staleLockMs ?? 30_000
  const now = opts.now ?? (() => Date.now())
  const ownerId = opts.ownerId ?? `${process.pid}`
  const log = opts.log ?? (() => {})
  const { primary, legacy } = globalConfigLockPaths(configDir)

  await fs.mkdir(configDir, { recursive: true })

  // 三把锁共享一个超时预算：timeoutMs 是整个加锁过程的上界，否则串行取锁会让最坏
  // 等待翻倍（调用方传 5s 却可能等 15s）。
  const deadline = now() + timeoutMs

  const acquire = async (lockPath: string): Promise<void> => {
    let acquired = false
    while (!acquired) {
      try {
        await fs.mkdir(lockPath)
        acquired = true
      } catch (e) {
        if (!isEEXIST(e)) throw e
        if (await recoverStaleLock(lockPath, now, staleLockMs)) continue
        if (now() >= deadline) {
          throw new Error(`MCP 配置正在被另一个宿主修改，请稍后重试（配置目录：${dirname(lockPath)}）`)
        }
        await sleep(retryDelayMs)
      }
    }
    try {
      // 锁已持有后写 owner.json 失败必须回收锁再抛，否则锁目录泄漏、所有写入者都要
      // 等到 staleLockMs 才恢复。
      await fs.writeFile(join(lockPath, "owner.json"), JSON.stringify({
        host: opts.host,
        pid: process.pid,
        ownerId,
        configDir,
        startedAt: new Date().toISOString(),
      }))
    } catch (e) {
      await fs.rm(lockPath, { recursive: true, force: true }).catch(() => {})
      throw e
    }
  }

  const release = async (lockPath: string): Promise<void> => {
    // best-effort：抛错会覆盖 fn() 的真实异常。但必须留痕 —— 释放失败会让所有写入者
    // 等到陈旧锁超时，用户只看到「正在被另一个宿主修改」，冲突方其实是自己泄漏的锁。
    try {
      await fs.rm(lockPath, { recursive: true, force: true })
    } catch (e) {
      log(`[global-config-lock] 释放失败，其它写入将等待陈旧锁超时：${lockPath} ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // 获取顺序固定 legacy → primary → derived，所有实现必须一致：顺序不一致会让两个
  // 写入者交叉持锁死锁（A 持 legacy 等 primary，B 持 primary 等 legacy）。
  await acquire(legacy)
  let primaryHeld = false
  let derived: string | null = null
  let cfgPath: string
  try {
    await acquire(primary)
    primaryHeld = true
    // 解析放在锁内（理由见函数注释），derived 由它派生 —— 内核锁的就是这个名字。
    cfgPath = opts.resolveConfigPath?.() ?? globalConfigPath(configDir, opts.env)
    const derivedPath = `${cfgPath}.lock`
    // ⚠️ 必须去重：配置仍是 legacy 名时 derived 恰好等于 legacy 锁，重复取同一把锁
    // 会跟自己抢、空转到超时并误报「另一个宿主正在修改」。
    if (derivedPath !== legacy && derivedPath !== primary) {
      await acquire(derivedPath)
      derived = derivedPath
    }
  } catch (e) {
    if (primaryHeld) await release(primary)
    await release(legacy)
    throw e
  }

  try {
    return await fn(cfgPath)
  } finally {
    // 反序释放
    if (derived) await release(derived)
    await release(primary)
    await release(legacy)
  }
}

async function recoverStaleLock(
  lockPath: string,
  now: () => number,
  staleLockMs: number,
): Promise<boolean> {
  try {
    const st = await fs.stat(lockPath)
    if (now() - st.mtimeMs < staleLockMs) return false
    await fs.rm(lockPath, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}
