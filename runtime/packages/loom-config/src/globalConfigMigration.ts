import { promises as fs } from "fs"
import { randomUUID } from "crypto"
import { join } from "path"
import { loomHomeDir } from "./paths"
import { globalConfigSuffix } from "./paths"
import { withGlobalConfigLock, type GlobalConfigLockOptions } from "./globalConfigLock"

/**
 * 把存量全局配置从 legacy 名**复制**到新品牌名（spec 2026-07-30 §4 方案 B'）。
 *
 * 与 spec 初稿否决的方案 B 的关键差别：**只 copy、绝不删除原件**。
 * - copy 成功 → 用户此后用 .loom{suffix}.json，token / MCP server / 项目信任状态
 *   一并带过去，**不掉登录、不用重配 MCP**
 * - copy 失败（权限 / 磁盘满 / 只读卷）→ 静默回落，解析链继续用 legacy 名，零损失
 * - 用户降级回老版本 → 老版本读得到原封不动的 legacy 文件，仍然可用
 *
 * 因此这是 best-effort 的**品牌收敛**动作，不是功能不变式；`globalConfigPath()` 的
 * legacy 兼容读是安全网，两者叠加后「配置丢失」没有可达路径。
 *
 * ⚠️ 不要改成 rename/move：move 失败的中间态会让两个名字都不完整，而这个文件含登录
 * token 与用户手配的 MCP server，损坏代价远高于品牌收益。
 */
export interface MigrateGlobalConfigResult {
  /** 实际发生复制的文件名（按后缀变体可能多个）；为空表示无需迁移或全部失败。 */
  migrated: string[]
  /** 尝试过但失败的文件名 + 原因，供调用方打日志。 */
  failed: { name: string; reason: string }[]
  /**
   * 检测到 legacy 原件比已迁移的新名文件更新 —— 说明**有未升级的宿主还在写旧名**
   * （spec 2026-07-30 §12「滚动升级分叉」）。方案 B' 无法阻止这件事：新版读写新名、
   * 旧版读写旧名，双锁只能串行化写入、同步不了内容。这里不做任何自动合并（会引入
   * 两份真相的冲突判定），只把它变成**可诊断**的：调用方打日志，用户报「面板里的
   * MCP server 在另一个 IDE 看不到」时能立刻对上。
   */
  legacyDiverged: string[]
}

export async function migrateGlobalConfigToLoomName(
  configDir: string = loomHomeDir(),
  env: NodeJS.ProcessEnv = process.env,
  /** 锁参数（Kotlin / C# 侧同样可注入，保持三宿主可测性一致）。 */
  lockOptions: Pick<GlobalConfigLockOptions, "lockRetryDelayMs" | "lockTimeoutMs" | "staleLockMs"> = {},
): Promise<MigrateGlobalConfigResult> {
  const result: MigrateGlobalConfigResult = { migrated: [], failed: [], legacyDiverged: [] }

  // 只在配置目录已存在时做：目录不存在 = 全新安装，没有任何东西要搬
  if (!(await exists(configDir))) return result

  // 迁移会写盘，必须与其它 writer 互斥 —— 否则可能把别的宿主写了一半的内容复制过去，
  // 或在复制期间被覆盖。锁与文件名解耦，正好覆盖新旧两个名字。
  //
  // ⚠️ 整段 try/catch：取锁本身会在超时（别的宿主持锁 > 5s）时抛，而迁移是 best-effort
  // 的品牌收敛动作 —— 让它把调用方（extension activate / loom-cli 启动前置）打挂是
  // 纯粹的功能倒退。失败当成「本次没迁」，解析链的 legacy 兼容读照样工作。
  try {
    await withGlobalConfigLock(configDir, { ...lockOptions, host: "migration", env }, async () => {
      // .config.json 是更早一次改名的 legacy，优先级最高且仍被内核直接使用。
      // 它存在时整条解析链都会走它，复制到新名不会被读到、只会制造双份真相，故跳过。
      if (await exists(join(configDir, ".config.json"))) return

      // ⚠️ **只迁当前 env 决定的活动后缀**，不顺带收敛其余变体。
      //
      // 加锁能覆盖的只有活动变体：内核锁的是 `${它自己解析出的配置文件}.lock`，而每个内核
      // 进程按自己的 env 只解析一个后缀。带不同 oauth env 的另一个 daemon 可能正在写
      // `.claude-staging-oauth.json`，把它复制过去就会把写了一半的内容发布成
      // `.loom-staging-oauth.json`，而解析链此后优先读这个损坏的新文件。
      //
      // 不迁非活动变体也没有损失：原件永不删除，`~/.loom` 里始终看得到 `.claude*.json`，
      // 多迁一份不带来品牌收益；用户真的切到那个 oauth 环境时，下次启动的迁移会处理它
      // （每次启动都跑且幂等）。
      const suffix = globalConfigSuffix(env)
      const legacy = join(configDir, `.claude${suffix}.json`)
      const target = join(configDir, `.loom${suffix}.json`)
      const legacyStat = await statOrNull(legacy)
      if (!legacyStat) return
      // 幂等：已迁移过、或用户本来就在新名上，一律不动（更不能反向覆盖）
      const targetStat = await statOrNull(target)
      if (targetStat) {
        // 已迁移过，但 legacy 又被写新了 = 有未升级宿主在写旧名（见 legacyDiverged 注释）
        if (legacyStat.mtimeMs > targetStat.mtimeMs) {
          result.legacyDiverged.push(`.claude${suffix}.json`)
        }
        return
      }

      // 先写临时文件再 rename 发布：copyFile 直接落最终路径的话，中途崩溃 / I/O 错误
      // 会留下**半截的** .loom{suffix}.json，而解析链只看存在性 —— 完整的 legacy 从此
      // 被忽略，用户表现为掉登录 + MCP 全丢。rename 是同目录原子操作，要么没有这个
      // 文件、要么是完整副本，没有中间态。
      const tmp = `${target}.tmp-${randomUUID()}`
      try {
        // mode 0o600：这个文件含登录 token。copyFile 不继承源权限，必须显式收窄，
        // 否则新副本按 umask 落 0o644 变成世界可读（与 atomicWriteFile 同款约束）。
        await fs.copyFile(legacy, tmp)
        await fs.chmod(tmp, 0o600).catch(() => {})
        await fs.rename(tmp, target)
        // 原件也要收窄：它被保留下来做回滚源，但同样含 token，留着 0o644 就是一个
        // 世界可读的凭证副本，而且此后不再有任何写入路径会去修它的权限。
        await fs.chmod(legacy, 0o600).catch(() => {})
        result.migrated.push(`.loom${suffix}.json`)
      } catch (e) {
        // 半截的临时文件不带正式名，不会被解析链选中，但仍要清掉免得堆积
        await fs.unlink(tmp).catch(() => {})
        result.failed.push({
          name: `.loom${suffix}.json`,
          reason: e instanceof Error ? e.message : String(e),
        })
      }
    })
  } catch (e) {
    result.failed.push({
      name: "(lock)",
      reason: e instanceof Error ? e.message : String(e),
    })
  }

  return result
}

async function exists(path: string): Promise<boolean> {
  return await fs.stat(path).then(() => true, () => false)
}

async function statOrNull(path: string): Promise<{ mtimeMs: number } | null> {
  return await fs.stat(path).then((s) => ({ mtimeMs: s.mtimeMs }), () => null)
}
