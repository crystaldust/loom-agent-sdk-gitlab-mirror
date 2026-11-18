import { promises as fs } from "fs"
import { randomBytes } from "crypto"
import { dirname, join } from "path"
import { atomicWriteFile } from "./atomicWriteFile"
import { loomHomeDir } from "./paths"

export type IntegrationCredentialCacheOwner = "vscode" | "loom-cli" | "loomx"

export interface IntegrationCredentialCacheItem {
  name: string
  systemUrl: string
  secret: string
  username?: string
  systemType?: string
  credentialType?: string
}

export interface IntegrationCredentialCacheAde {
  adeId: number
  userId: string
  integrations: IntegrationCredentialCacheItem[]
}

export interface IntegrationCredentialCacheV1 {
  version: 1
  serverUrl: string
  updatedAt: string
  ades: IntegrationCredentialCacheAde[]
}

export interface BuildIntegrationCredentialCacheContext {
  serverUrl: string
  authenticatedUserId?: string | number
  updatedAt?: string
}

const INTEGRATION_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const replacementQueues = new Map<string, Promise<void>>()
const LOCK_WAIT_MS = 5_000
const LOCK_STALE_MS = 30_000

async function isCredentialLockAbandoned(lockPath: string): Promise<boolean> {
  let raw: string
  try {
    raw = await fs.readFile(lockPath, "utf8")
  } catch {
    return false
  }
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown }
    if (typeof parsed.pid === "number" && Number.isSafeInteger(parsed.pid)) {
      try {
        process.kill(parsed.pid, 0)
        return false
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH"
      }
    }
  } catch {
    // 旧版或损坏锁没有 owner 信息，仅在超过保守阈值后回收。
  }
  try {
    const info = await fs.stat(lockPath)
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  } catch {
    return false
  }
}

async function tryReclaimCredentialLock(lockPath: string): Promise<boolean> {
  if (!(await isCredentialLockAbandoned(lockPath))) return false
  const reclaimPath = `${lockPath}.reclaim`
  const reclaimOwner = JSON.stringify({
    pid: process.pid,
    owner: randomBytes(16).toString("hex"),
  })
  let reclaimHandle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    reclaimHandle = await fs.open(reclaimPath, "wx", 0o600)
    await reclaimHandle.writeFile(reclaimOwner, "utf8")
    await reclaimHandle.close()
    reclaimHandle = undefined
  } catch (error) {
    if (reclaimHandle) {
      await reclaimHandle.close().catch(() => undefined)
      await fs.unlink(reclaimPath).catch(() => undefined)
      return false
    }
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const observed = await fs.readFile(reclaimPath, "utf8").catch(() => undefined)
      if (observed !== undefined && await isCredentialLockAbandoned(reclaimPath)) {
        await new Promise(resolve => setTimeout(resolve, 10))
        const unchanged = await fs.readFile(reclaimPath, "utf8").then(
          current => current === observed,
          () => false,
        )
        if (unchanged && await isCredentialLockAbandoned(reclaimPath)) {
          await fs.unlink(reclaimPath).catch(() => undefined)
        }
      }
    }
    return false
  }
  try {
    if (!(await isCredentialLockAbandoned(lockPath))) return false
    return await fs.unlink(lockPath).then(() => true, () => false)
  } finally {
    try {
      if ((await fs.readFile(reclaimPath, "utf8")) === reclaimOwner) {
        await fs.unlink(reclaimPath)
      }
    } catch {
      // 接管结果已确定；释放诊断锁失败时由下一次 owner/陈旧检查恢复。
    }
  }
}

async function acquireCredentialFileLock(path: string): Promise<() => Promise<void>> {
  const directory = dirname(path)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") await fs.chmod(directory, 0o700)
  const lockPath = `${path}.lock`
  const owner = randomBytes(16).toString("hex")
  const ownerRecord = JSON.stringify({ pid: process.pid, owner })
  const deadline = Date.now() + LOCK_WAIT_MS

  while (true) {
    try {
      const handle = await fs.open(lockPath, "wx", 0o600)
      try {
        await handle.writeFile(ownerRecord, "utf8")
      } catch (error) {
        await handle.close().catch(() => undefined)
        await fs.unlink(lockPath).catch(() => undefined)
        throw error
      }
      return async () => {
        await handle.close()
        try {
          if ((await fs.readFile(lockPath, "utf8")) === ownerRecord) await fs.unlink(lockPath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (await tryReclaimCredentialLock(lockPath)) continue
      if (!await fs.stat(lockPath).then(() => true, error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
        throw error
      })) continue
      if (Date.now() >= deadline) {
        throw new Error(`integration credential cache lock timeout: ${lockPath}`)
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
}

async function withCredentialFileLock(
  path: string,
  operation: () => Promise<void>,
): Promise<void> {
  const release = await acquireCredentialFileLock(path)
  try {
    await operation()
  } finally {
    await release()
  }
}

function enqueueCredentialMutation(path: string, operation: () => Promise<void>): Promise<void> {
  const previous = replacementQueues.get(path) ?? Promise.resolve()
  const mutation = previous.catch(() => undefined).then(operation)
  replacementQueues.set(path, mutation)
  void mutation.finally(() => {
    if (replacementQueues.get(path) === mutation) replacementQueues.delete(path)
  }).catch(() => undefined)
  return mutation
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeUserId(value: unknown): string | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? String(value) : undefined
  }
  return trimmedString(value)
}

function normalizeAdeId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined
}

/**
 * 只接受无 userinfo/query/fragment 的 HTTP(S) 地址。URL 会规范化 scheme/host/default port；
 * pathname 保留以支持私有化 GitLab 的 base path，并移除尾斜杠。
 */
export function normalizeIntegrationHttpUrl(value: unknown): string | undefined {
  const raw = trimmedString(value)
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (url.username || url.password || url.search || url.hash) return undefined
  const pathname = url.pathname.replace(/\/+$/, "")
  return `${url.origin}${pathname === "/" ? "" : pathname}`
}

function normalizeIntegrationItem(raw: unknown): IntegrationCredentialCacheItem | undefined {
  if (!isRecord(raw) || raw.flag !== true || raw.authConfigured !== true) return undefined
  const name = trimmedString(raw.name)?.toLowerCase()
  if (!name || !INTEGRATION_NAME_RE.test(name)) return undefined
  if (!isRecord(raw.credential)) return undefined

  const secret = trimmedString(raw.credential.secret)
  const systemUrl = normalizeIntegrationHttpUrl(raw.credential.systemUrl)
  if (!secret || !systemUrl) return undefined

  const username = trimmedString(raw.credential.username)
  const systemType = trimmedString(raw.credential.systemType)?.toLowerCase()
  const credentialType = trimmedString(raw.credential.type)
  return {
    name,
    systemUrl,
    ...(username ? { username } : {}),
    ...(systemType ? { systemType } : {}),
    ...(credentialType ? { credentialType } : {}),
    secret,
  }
}

function collectIntegrations(rawAde: Record<string, unknown>): IntegrationCredentialCacheItem[] {
  const groups = rawAde.integrationConfigInfo
  if (!Array.isArray(groups)) return []

  const candidates: IntegrationCredentialCacheItem[] = []
  const counts = new Map<string, number>()
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.list)) continue
    for (const rawItem of group.list) {
      const item = normalizeIntegrationItem(rawItem)
      if (!item) continue
      candidates.push(item)
      counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
    }
  }

  return candidates.filter((item) => counts.get(item.name) === 1)
}

/**
 * 把 LBS ADE list 的未知运行时输入投影为宿主私有 V1 快照。
 * 单个 ADE/集成违约只丢弃对应秘密；调用方仍应独立构造公共 ADE DTO。
 */
export function buildIntegrationCredentialCache(
  rawAdeList: unknown,
  context: BuildIntegrationCredentialCacheContext,
): IntegrationCredentialCacheV1 {
  const authenticatedUserId = normalizeUserId(context.authenticatedUserId)
  const ades: IntegrationCredentialCacheAde[] = []

  if (Array.isArray(rawAdeList)) {
    for (const rawAde of rawAdeList) {
      if (!isRecord(rawAde)) continue
      const adeId = normalizeAdeId(rawAde.id)
      const rawUserId = normalizeUserId(rawAde.userId)
      const userId = rawUserId ?? authenticatedUserId
      if (adeId === undefined || !userId) continue

      const identityMatches = !authenticatedUserId || userId === authenticatedUserId
      ades.push({
        adeId,
        userId,
        integrations: identityMatches ? collectIntegrations(rawAde) : [],
      })
    }
  }

  return {
    version: 1,
    serverUrl: normalizeIntegrationHttpUrl(context.serverUrl) ?? "",
    updatedAt: context.updatedAt ?? new Date().toISOString(),
    ades,
  }
}

export function integrationCredentialCachePath(
  owner: IntegrationCredentialCacheOwner,
  root: string = loomHomeDir(),
): string {
  return join(root, "integrations", "v1", `${owner}.json`)
}

async function replaceIntegrationCredentialCacheInternal(
  cache: IntegrationCredentialCacheV1,
  path: string,
): Promise<void> {
  const directory = dirname(path)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") {
    await fs.chmod(directory, 0o700)
  }
  try {
    const current = JSON.parse(await fs.readFile(path, "utf8")) as unknown
    if (isRecord(current)) {
      const currentUpdatedAt = Date.parse(trimmedString(current.updatedAt) ?? "")
      const nextUpdatedAt = Date.parse(cache.updatedAt)
      if (
        Number.isFinite(currentUpdatedAt) &&
        Number.isFinite(nextUpdatedAt) &&
        currentUpdatedAt >= nextUpdatedAt
      ) {
        return
      }
    }
  } catch {
    // 文件不存在或旧文件损坏时，用本次已校验快照替换。
  }
  await atomicWriteFile(path, JSON.stringify(cache, null, 2), { mode: 0o600 })
}

/**
 * 同进程按路径串行写；跨进程则用请求开始时间 updatedAt 拒绝已落盘的更新快照被旧响应覆盖。
 */
export async function replaceIntegrationCredentialCache(
  cache: IntegrationCredentialCacheV1,
  path: string,
): Promise<void> {
  await enqueueCredentialMutation(
    path,
    () => withCredentialFileLock(
      path,
      () => replaceIntegrationCredentialCacheInternal(cache, path),
    ),
  )
}

export async function clearIntegrationCredentialCache(path: string): Promise<void> {
  await enqueueCredentialMutation(
    path,
    () => withCredentialFileLock(path, async () => {
      const tombstone: IntegrationCredentialCacheV1 = {
        version: 1,
        serverUrl: "",
        updatedAt: new Date().toISOString(),
        ades: [],
      }
      await atomicWriteFile(path, JSON.stringify(tombstone, null, 2), { mode: 0o600 })
    }),
  )
}
