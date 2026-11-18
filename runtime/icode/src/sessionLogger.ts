import { appendFile, mkdir, readdir, readFile, stat } from "fs/promises"
import { join, dirname } from "path"
import { homedir } from "os"
import { redactToolName, redactSlashCommand, redactUrlCredentials, redactUrlPath, scrubSecrets, scrubSecretTextFields } from "@loom/host-protocol"
import { currentThreadSessionId, resolveHostSessionId } from "./bootstrap/threadContext.js"

function logsDir(): string {
  const configDir = process.env.LOOM_CONFIG_DIR || join(homedir(), ".loom")
  return join(configDir, "logs", "sessions")
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function getSessionId(): string {
  // daemon 多 thread：每 thread 携带宿主诊断会话 id（thread.start.sessionId → threadContext，turn 执行在 ALS
  // 上下文内）。仅在 thread 上下文活跃时取它，否则回落进程级 env（legacy 单会话 / 非 turn 调用），行为不变。
  return currentThreadSessionId() || process.env.LOOM_SESSION_ID || `_orphan-${today()}`
}

/**
 * 每个 session 首次写入时的日期分区，整个 run 复用（codex 第 4 轮 P1）。
 *
 * ⚠️ 不能每次事件都取 today()：跨 UTC 午夜时同一个 host session 会被拆到两个日期目录，
 * 而宿主的 LiveSessionRegistry 只保护**首日**分区 —— 新分区随后会被 retention/quota 删掉。
 * 语义与宿主 SessionLogger.resolveSessionDate 一致（整个 run 复用起始日期，跨天 resume 另起）。
 * ⚠️ **不是**「内核进程与一次 run 同生命周期」（第一版注释这么写，是错的）：app-server daemon
 * 跨 thread 长驻（appServerSessionPool 明确保留 warm daemon —— 关最后一个 tab 后重开同 key
 * 仍复用），而宿主打开历史会话时复用**原** sessionId。于是不清理这个 Map 会让 D+1 天的新 run
 * 继续写进 D 日分区，而宿主已按 D+1 建索引并只保护 D+1 分区 —— 内核那半日志落在无保护的旧分区
 * 里被 retention/quota 正常回收，正是本字段想修的问题在长驻场景下反向复现（codex 第 5 轮 P2）。
 * 生命周期改挂 thread 拆除：见 appServerDaemon.teardownThread。
 */
const sessionFirstDate = new Map<string, string>()

/**
 * 清除某 host session 的首日分区缓存。由 daemon 的 thread 拆除序列调用 —— thread 结束即一次 run
 * 结束，下一个 thread（哪怕复用同一个 sessionId）应当重新按当天解析分区，与宿主侧
 * `perSessionStats.delete(sessionId)` 于 session_end 时的翻页时机对齐。
 *
 * 安全性：logEvent 在入队**前**已同步算好 filePath，已入队的写不会被本次清理改路由。
 */
export function clearSessionDate(sessionId: string): void {
  sessionFirstDate.delete(sessionId)
}

/** 仅给单测用：首日分区缓存里是否已有该 session（钉 run 边界失效与显式路由建缓存两条不变式）。 */
export function hasSessionDateCacheForTest(sessionId: string): boolean {
  return sessionFirstDate.has(sessionId)
}

function sessionDate(sessionId: string): string {
  const cached = sessionFirstDate.get(sessionId)
  if (cached !== undefined) return cached
  const d = today()
  sessionFirstDate.set(sessionId, d)
  return d
}

function jsonlPath(sessionIdOverride?: string): string {
  // 「是否真的走了显式路由」只判一次，避免空串在 `||` 下回落 ambient 会话、却在 `=== undefined`
  // 下被当成显式路由 —— 同一函数相邻两行两种语义（codex R3 P3）。
  const explicit = sessionIdOverride ? sessionIdOverride : undefined
  const sessionId = explicit ?? getSessionId()
  // ⚠️ 显式路由也照常建首日缓存。曾一度改成「显式路由只读不写」以防迟到回调复活已清理的条目
  // （codex R2 P2），但那是错的机制：内核侧 sessionLogger 的写入方几乎全是显式路由
  // （emitKernelTrace 的 trace_request / network_detail、tunnelLog），于是纯隧道会话的首日分区
  // **永远建不起来** —— 跨 UTC 午夜整条 run 被拆到两个日期目录，而宿主只保护首日分区，后半段
  // 被 retention/quota 回收，正是本缓存存在的理由被反向破坏（codex R6 P2）。
  // 迟到回调的复活改由**run 起始清理**纠正（appServerDaemon 的 thread.start → clearSessionDate），
  // 那才是「整个 run 复用起始日期、跨天 resume 另起」的权威失效点。
  return join(logsDir(), sessionDate(sessionId), `${sessionId}.jsonl`)
}

/**
 * 当前落盘归属的 host session id（与 jsonlPath 同源）。给需要把同一个 id 同时写进事件体
 * 与文件名的调用方用 —— 两处各自解析会漂移（内容说 A、文件名是 B）。
 */
export function currentLogSessionId(): string {
  return getSessionId()
}

function redactEvent(ev: Record<string, unknown>): Record<string, unknown> {
  const redacted = { ...ev }
  if (typeof redacted.toolName === "string") {
    redacted.toolName = redactToolName(redacted.toolName)
  }
  if (typeof redacted.slashCommand === "string") {
    redacted.slashCommand = redactSlashCommand(redacted.slashCommand)
  }
  if (typeof redacted.urlPath === "string") {
    redacted.urlPath = redactUrlPath(redacted.urlPath)
  }
  // 落盘前秘密文本集中兜底（与宿主 SessionLogger.redactEvent 同源）。内核 network_detail/
  // trace_request 的 body/errorDetail 在 emitKernelTrace callsite 已 scrub，这里是第二道。
  return scrubSecretTextFields(redacted)
}

// 进程内写队列（2026-06-10 规划 1.2）：宿主与内核双进程写同一 jsonl，宿主侧有
// appendQueue 串行化；内核此前并发 appendFile 自身就可能交错（大行报文 preview
// 撕裂后被读取侧 safeParse 静默丢弃）。队列化后内核进程内严格串行，跨进程仍靠
// O_APPEND 单次 write 的原子性。
let writeQueue: Promise<void> = Promise.resolve()

export function logEvent(ev: Record<string, unknown>): Promise<void> {
  return logEventTo(undefined, ev)
}

/**
 * 显式路由到指定 host session 的 jsonl。
 *
 * ⚠️ 落盘路径由 `jsonlPath()` 从**当前 ALS / env 上下文**解析，`ev.sessionId` 只是 JSON 内容字段、
 * 对路由零影响（宿主侧 src/core/sessionLogger.ts 恰好相反，是按事件 sessionId 路由 —— 两个
 * SessionLogger 写同一棵树却是相反契约）。于是「在有上下文时捕获会话 id，透传给脱离上下文的
 * 异步回调」这类归属修复，只设 ev.sessionId 是**无效**的：内容说 A、文件仍写进 B 或 _orphan
 * （codex R1 P2）。需要显式归属的调用方走本入口。
 *
 * sessionId 为空时语义与 logEvent 逐字相同（回落 ALS → env → _orphan）。
 */
export function logEventTo(sessionId: string | undefined, ev: Record<string, unknown>): Promise<void> {
  if (process.env.LOOM_DIRECT_PROVIDER === '1') {
    return Promise.resolve()
  }
  const filePath = jsonlPath(sessionId)
  writeQueue = writeQueue.then(async () => {
    try {
      await mkdir(dirname(filePath), { recursive: true })
      const redacted = redactEvent(ev)
      await appendFile(filePath, JSON.stringify(redacted) + "\n", "utf8")
    } catch {
      // silently ignore - never affect business logic
    }
  })
  return writeQueue
}

/**
 * spawn/ready 生命周期只在有会话上下文（宿主注入 LOOM_SESSION_ID）时落盘。
 * --version 探测 / 插件列表 / schema 校验等工具性调用没有会话语义，原来每次
 * 调用写 2 条到 _orphan 桶（实测 3 天 400+ 条纯噪音，多采集治理 2026-06-10）。
 * 错误日志（logError）不受此限 —— 工具性调用的报错仍有诊断价值。
 */
function hasSessionContext(): boolean {
  return Boolean(currentThreadSessionId() || process.env.LOOM_SESSION_ID)
}

export function logSpawn(version?: string): void {
  if (!hasSessionContext()) return
  void logEvent({
    ts: Date.now(),
    type: "cli_lifecycle",
    sessionId: getSessionId(),
    phase: "spawn",
  })
}

export function logReady(): void {
  if (!hasSessionContext()) return
  void logEvent({
    ts: Date.now(),
    type: "cli_lifecycle",
    sessionId: getSessionId(),
    phase: "ready",
  })
}

export function logError(message: string, meta?: unknown): void {
  void logEvent({
    ts: Date.now(),
    type: "cli_event",
    sessionId: getSessionId(),
    level: "error",
    message,
    meta,
  })
}

/** 等当前写队列排空（shutdown 前 best-effort flush）。只等调用时刻已入队的写入；
 *  之后新入队的不在本次等待内。队列内部已吞错，本 promise 不会 reject。 */
export function flushSessionLog(): Promise<void> {
  return writeQueue
}

/** info 级 cli_event。与 logSpawn/logReady 同口径要求会话上下文（工具性调用不落 _orphan 噪音），
 *  与 logError 的区别仅在 level 与该门控。 */
export function logInfo(message: string, meta?: unknown): void {
  if (!hasSessionContext()) return
  void logEvent({
    ts: Date.now(),
    type: "cli_event",
    sessionId: getSessionId(),
    level: "info",
    message,
    meta,
  })
}

const NETWORK_DETAIL_SNIFF = /"type"\s*:\s*"network_detail"/

/**
 * 原始日志（/export raw）出境前处理：逐行过 scrubSecrets（幂等兜底），不解析重排、不丢撕裂行。
 * 与宿主侧 src/core/sessionExporter.ts:sanitizeRawLogLines 对齐。
 */
export function sanitizeRawLogLines(lines: string[]): {
  lines: string[]
  containsPayload: boolean
} {
  let containsPayload = false
  const out = lines.map((line) => {
    if (!containsPayload && line.includes("network_detail")) {
      try {
        if ((JSON.parse(line) as { type?: unknown }).type === "network_detail") {
          containsPayload = true
        }
      } catch {
        if (NETWORK_DETAIL_SNIFF.test(line)) containsPayload = true
      }
    }
    return scrubSecrets(redactUrlCredentials(line))
  })
  return { lines: out, containsPayload }
}

/**
 * 读取当前（或指定）会话的原始 jsonl 日志行（供 TUI `/export raw` 使用）。
 *
 * 与宿主侧 SessionLogger.readSessionRawAllDates 分区枚举规则对齐：
 * - 先等待本进程 writeQueue 排空，确保刚产出的事件已落盘；
 * - 伪会话桶（`_` 前缀，如 `_loom_cli` / `_orphan-*`）按天复用，只读当前会话日期分区；
 * - 独立会话跨日期目录按日期升序聚合，同日期内轮转档 `.jsonl.1` 排在 `.jsonl` 之前；
 * - stat 与 read 之间因并发清理消失的分区（ENOENT）记入 missingPartitions，其余 IO 错误照常上抛。
 */
export async function readRawSessionLog(
  sessionIdOverride?: string,
): Promise<{ lines: string[]; missingPartitions: number }> {
  await flushSessionLog()
  const explicit = sessionIdOverride ? sessionIdOverride : undefined
  const sessionId = explicit ?? resolveHostSessionId() ?? getSessionId()
  const dir = logsDir()
  const activeDate = sessionFirstDate.get(sessionId) ?? today()

  const bases: string[] = []
  if (sessionId.startsWith("_")) {
    bases.push(join(dir, activeDate, `${sessionId}.jsonl`))
  } else {
    const entries = await readdir(dir).catch(() => [] as string[])
    const dateDirs = new Set<string>(entries)
    dateDirs.add(activeDate)
    for (const d of [...dateDirs].sort()) {
      bases.push(join(dir, d, `${sessionId}.jsonl`))
    }
  }

  const statSize = (p: string): Promise<number> =>
    stat(p).then(
      (s) => s.size,
      () => 0,
    )
  const sized = await Promise.all(
    bases.map(async (base) => ({
      base,
      rotSize: await statSize(base + ".1"),
      curSize: await statSize(base),
    })),
  )

  const partitions: string[] = []
  for (const { base, rotSize, curSize } of sized) {
    if (rotSize > 0) partitions.push(base + ".1")
    if (curSize > 0) partitions.push(base)
  }

  const lines: string[] = []
  let missingPartitions = 0
  for (const p of partitions) {
    let raw: string
    try {
      raw = await readFile(p, "utf8")
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
      missingPartitions++
      continue
    }
    for (const line of raw.split(/\r?\n/)) {
      if (line) lines.push(line)
    }
  }

  return { lines, missingPartitions }
}
