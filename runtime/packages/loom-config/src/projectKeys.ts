import { promises as fs } from "fs"
import { createHash } from "crypto"
import { basename, dirname, join, resolve } from "path"
import { loomHomeDir } from "./paths"
import { atomicWriteFile } from "./atomicWriteFile"
import { createSerialQueue } from "./serialQueue"

/**
 * 本地项目唯一 key：ADE 物理工作区注册的服务端幂等键。
 * 文件格式是跨宿主 SSOT；generation 2 使用独立的 project-keys-v2.json，绝不读取 legacy 文件。
 *
 * 键的粒度是**账号 × 目录**（spec docs/specs/2026-07-27-account-scoped-workspace-key-design.md）：
 * 同一目录换账号必须拿到不同 key，否则服务端按 client_project_id 去重会把前一个账号的工作区
 * 返回给新账号（会话 / 保存点 / 文档全落进别人的工作区）。
 */

const FILE_VERSION = 1
export const WORKSPACE_KEY_GENERATION = 2
export const PROJECT_KEYS_FILE_NAME = "project-keys-v2.json"
const WORKSPACE_KEY_NAMESPACE = "b97f1b72-e87d-4c58-8861-862e9640daae"

interface ProjectKeyEntry {
  /** 兼容字段；generation 2 客户端只以带 keyGeneration 的 byAccount 为查询真值。 */
  key: string
  createdAt: string
  keyGeneration?: number
  /** 裸 key 的兼容归属。 */
  claimedBy?: string
  /** identity → 该账号在此目录的 generation 2 key。 */
  byAccount?: Record<string, { key: string; createdAt: string; keyGeneration?: number }>
  /** 前向兼容：其他宿主 / 未来版本写入的条目级未知字段，读写保留 */
  [extra: string]: unknown
}

/**
 * 账号身份单点：归一化 serverUrl（去尾斜杠 + scheme/authority 折小写，path 原样保留）+ userId 字面量。
 * 必须含 serverUrl —— 同一 userId 在不同 LBS 部署（测试 / 生产）是不同账号。
 * userId 类型是 number | string，统一 String() 归一，否则同账号会分裂出两个 key。
 */
export function buildAccountIdentity(serverUrl: string, userId: number | string): string {
  return `${normalizeIdentityServerUrl(serverUrl)}|${String(userId)}`
}

/**
 * identity 用的 serverUrl 归一：去尾斜杠，**只**把 scheme + authority 折小写（RFC 3986 里只有这两段
 * 大小写不敏感），path 及其后原样保留。
 *
 * 折 scheme/authority 是必须的，且比 adeWorkerApiBase 的尾斜杠归一更进一步：identity 决定落盘 key，
 * 一旦分叉就是"同账号同目录在服务端多出一个工作区、旧会话/文档锚点全看不到"。而 serverUrl 的
 * 大小写在链路上并不稳定 —— 登录表单原样收用户输入（loomAuth.login 只 trim + 去尾斜杠），
 * restore 从 credentials.json 回填时更不做任何归一，loom-cli 与扩展写的值也可能大小写不同。
 *
 * 不整串折叠（2026-07-27 codex R1 P2 修正）：serverUrl 是登录表单自由文本，未限制为 origin，
 * 带路径前缀（`https://gw.example/TenantA`）时 adeWorkerApiBase 会把它原样当前缀拼出站 ——
 * 出站区分大小写而 identity 不区分，就会把两个真实不同的部署合成同一账号，同一 projectKey /
 * cacheKey 被两边共用，等于把本设计要消除的跨账号复用换个维度放了回来。
 *
 * 用下标切分而非 URL 解析：三语言（TS / Kotlin / C#）可逐字对齐，且对 `host:8080/Path` 这类
 * 无 scheme 的输入同样成立。serverUrl 是 base URL，不预期带 query / fragment。
 */
function normalizeIdentityServerUrl(serverUrl: string): string {
  const s = serverUrl.trim().replace(/\/+$/, "")
  const schemeEnd = s.indexOf("://")
  const authorityStart = schemeEnd >= 0 ? schemeEnd + 3 : 0
  const pathStart = authorityStart >= s.length ? -1 : s.indexOf("/", authorityStart)
  return pathStart < 0 ? s.toLowerCase() : s.slice(0, pathStart).toLowerCase() + s.slice(pathStart)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

function stringField(rec: Record<string, unknown> | undefined, name: string): string | undefined {
  const v = rec?.[name]
  return typeof v === "string" && v.length > 0 ? v : undefined
}

interface ProjectKeysFile {
  version: number
  workspaceKeyGeneration: number
  createdAt: string
  projects: Record<string, ProjectKeyEntry>
  /** 前向兼容：未来版本 / 其他宿主写入的顶层未知字段，读写保留不丢弃（多宿主多版本共存基线） */
  [extra: string]: unknown
}

function projectKeysPath(): string {
  return join(loomHomeDir(), PROJECT_KEYS_FILE_NAME)
}

/** 固定 namespace + 名称拼接，保证 TS/Kotlin/C# 在删除或损坏文件后仍恢复同一个 ID。 */
export function deriveGeneration2ProjectKey(identity: string, normalizedDir: string): string {
  const name = `workspace-key-generation-2\0${identity.length}:${identity}${normalizedDir}`
  const namespace = Buffer.from(WORKSPACE_KEY_NAMESPACE.replaceAll("-", ""), "hex")
  const digest = createHash("sha1")
    .update(Buffer.concat([namespace, Buffer.from(name, "utf8")]))
    .digest()
  digest[6] = (digest[6] & 0x0f) | 0x50
  digest[8] = (digest[8] & 0x3f) | 0x80
  const hex = digest.subarray(0, 16).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function newProjectKeysFile(): ProjectKeysFile {
  return {
    version: FILE_VERSION,
    workspaceKeyGeneration: WORKSPACE_KEY_GENERATION,
    createdAt: new Date().toISOString(),
    projects: {},
  }
}

class UnsupportedWorkspaceKeyGenerationError extends Error {}

/**
 * realpath 归一软链；目录暂不可达时退回 resolve() 的绝对路径。
 * 已接受妥协：fallback 拿不到 canonical 形式，symlink 路径在「realpath 瞬时失败」的调用里
 * 可能得到与 realpath 不同的键 → 生成第二个 key（服务端多一个孤儿工作区，无业务危害）。
 * 调用场景 cwd 是已打开的 workspace 目录，realpath 几乎恒成功，窗口极小。
 * Windows 文件系统大小写不敏感：全路径统一小写，消除 realpath（真实大小写）与
 * resolve（输入大小写）之间的形式差异。
 */
async function normalizeDir(dirPath: string): Promise<string> {
  let p: string
  try {
    p = await fs.realpath(dirPath)
  } catch {
    p = resolve(dirPath)
  }
  if (process.platform === "win32") {
    p = p.toLowerCase()
  }
  return p
}

// corrupt 备份只保留最近 N 份，防反复损坏时无界堆积（文件名含 13 位 ms 时间戳，字典序即时间序）
const MAX_CORRUPT_BACKUPS = 3

async function pruneCorruptBackups(filePath: string): Promise<void> {
  try {
    const dir = dirname(filePath)
    const prefix = `${basename(filePath).replace(/\.json$/, "")}.corrupt-`
    const backups = (await fs.readdir(dir)).filter((f) => f.startsWith(prefix)).sort()
    for (const f of backups.slice(0, Math.max(0, backups.length - MAX_CORRUPT_BACKUPS))) {
      await fs.unlink(join(dir, f))
    }
  } catch {
    /* best-effort：清理失败不影响主流程 */
  }
}

/** 损坏时备份重建：不静默丢原文件（写入防丢失基线），备份失败也继续重建保注册链路可用 */
async function readOrRecover(filePath: string): Promise<ProjectKeysFile> {
  let raw: string
  try {
    raw = await fs.readFile(filePath, "utf8")
  } catch {
    return newProjectKeysFile()
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ProjectKeysFile> | null
    // Array.isArray 必须显式排除：typeof [] === "object"，而数组上设字符串键会被
    // JSON.stringify 静默丢弃 → key 永不落盘、每次重新生成（比走损坏重建更糟）。
    if (
      parsed && typeof parsed === "object" &&
      parsed.projects && typeof parsed.projects === "object" && !Array.isArray(parsed.projects)
    ) {
      if (parsed.workspaceKeyGeneration !== WORKSPACE_KEY_GENERATION) {
        throw new UnsupportedWorkspaceKeyGenerationError(
          `project-keys-v2 workspaceKeyGeneration 必须为 ${WORKSPACE_KEY_GENERATION}`,
        )
      }
      // 顶层未知字段 spread 保留；version 只升不降，避免新旧客户端交替写入时来回翻转。
      const version =
        typeof parsed.version === "number" && parsed.version > FILE_VERSION ? parsed.version : FILE_VERSION
      return {
        ...parsed,
        version,
        workspaceKeyGeneration: WORKSPACE_KEY_GENERATION,
        createdAt: stringField(parsed, "createdAt") ?? new Date().toISOString(),
        projects: parsed.projects as Record<string, ProjectKeyEntry>,
      }
    }
    throw new Error("invalid project-keys shape")
  } catch (err) {
    if (err instanceof UnsupportedWorkspaceKeyGenerationError) throw err
    const backup = filePath.endsWith(".json")
      ? `${filePath.slice(0, -5)}.corrupt-${Date.now()}.json`
      : `${filePath}.corrupt-${Date.now()}`
    try {
      await fs.rename(filePath, backup)
    } catch {
      /* 备份失败也继续重建：宁可孤儿化旧 key，不能让注册链路死掉 */
    }
    await pruneCorruptBackups(filePath)
    return newProjectKeysFile()
  }
}

// 进程内串行化 read-modify-write：多 tab 并发 getOrCreate 时防自我覆盖丢条目。
// 跨进程（多窗口）竞态是 spec §5.1 已接受的已知妥协。
const runExclusive = createSerialQueue()

/**
 * 取（或首次生成）account × dir 的项目 key。
 *
 * identity 必填且不接受空值：注册守卫（宿主 resolveCacheKey）已保证 serverUrl / userId 齐全，
 * 空 identity 只可能是编程错误——静默回落"全局键"等于把跨账号复用的缺陷放回来，故 fail-closed 抛错。
 *
 * generation 2 的查询真值仅为 byAccount[identity].keyGeneration === 2；裸 key 只为
 * 新文件兼容而保留，绝不认领 legacy 随机 key。文件被删除、损坏或被并发陈旧写覆盖时，
 * UUIDv5 都能从 identity × normalizedDir 自愈为同一 key。
 */
export async function getOrCreateProjectKey(
  dirPath: string,
  identity: string,
  opts?: { filePath?: string },
): Promise<string> {
  if (!identity.trim()) throw new Error("getOrCreateProjectKey: identity 不能为空（账号作用域必填）")
  const filePath = opts?.filePath ?? projectKeysPath()
  return runExclusive(async () => {
    const normalized = await normalizeDir(dirPath)
    const file = await readOrRecover(filePath)
    // 非对象条目（外部写坏）按缺失处理并覆盖：留着它 byAccount 永远写不进去
    const existing = isRecord(file.projects[normalized]) ? file.projects[normalized] : undefined
    const byAccount = isRecord(existing?.byAccount) ? existing.byAccount : undefined
    const accountEntry = isRecord(byAccount?.[identity]) ? byAccount[identity] : undefined
    const hit = accountEntry?.keyGeneration === WORKSPACE_KEY_GENERATION
      ? stringField(accountEntry, "key")
      : undefined
    if (hit) {
      // 早期 generation 2 文件可能只在 byAccount 写了代际，或 entry 写入了错误代际。
      // 仅补这个兼容态的 entry 标记；
      // 已规范条目保持零写命中，避免每次启动都触发一次原子替换。
      if (existing?.keyGeneration === WORKSPACE_KEY_GENERATION) return hit
      file.projects[normalized] = {
        ...existing,
        keyGeneration: WORKSPACE_KEY_GENERATION,
      } as ProjectKeyEntry
      await fs.mkdir(dirname(filePath), { recursive: true })
      await atomicWriteFile(filePath, JSON.stringify(file, null, 2))
      return hit
    }

    const legacyKey = stringField(existing, "key")
    const claimedBy = stringField(existing, "claimedBy")
    const now = new Date().toISOString()
    const legacyCreatedAt = stringField(existing, "createdAt") ?? now
    const key = deriveGeneration2ProjectKey(identity, normalized)
    const createdAt = stringField(accountEntry, "createdAt") ?? now

    // 裸槽位仅作为同 generation 新文件的兼容字段：已有值永远不动，缺失才由当前账号补齐。
    const bare =
      legacyKey !== undefined
        ? { key: legacyKey, createdAt: legacyCreatedAt, claimedBy: claimedBy ?? identity }
        : { key, createdAt: now, claimedBy: identity }

    file.projects[normalized] = {
      // 条目级未知字段透传（多宿主多版本共存）
      ...existing,
      ...bare,
      keyGeneration: WORKSPACE_KEY_GENERATION,
      byAccount: {
        ...byAccount,
        [identity]: { ...accountEntry, key, createdAt, keyGeneration: WORKSPACE_KEY_GENERATION },
      },
    } as ProjectKeyEntry
    await fs.mkdir(dirname(filePath), { recursive: true })
    await atomicWriteFile(filePath, JSON.stringify(file, null, 2))
    return key
  })
}
