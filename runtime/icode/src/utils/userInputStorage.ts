/**
 * 持久化超大用户输入到磁盘，与 toolResultStorage 的 tool result 落盘同构。
 * 目录与 tool-results 并列在同一个 session 目录下，共用既有清理逻辑。
 */

import { createHash } from 'crypto'
import { mkdir } from 'fs/promises'
import { join, sep } from 'path'
import { toError } from './errors.js'
import { writeFileExclusive } from './exclusiveWrite.js'
import { formatFileSize } from './format.js'
import { logForDebugging } from './debug.js'
import { logError } from './log.js'
import { getSessionId } from '../bootstrap/state.js'
import { getSessionDir } from './toolResultStorage.js'

/** 与 TOOL_RESULTS_SUBDIR 并列的子目录名 */
export const USER_INPUTS_SUBDIR = 'user-inputs'

export function getUserInputsDir(): string {
  return join(getSessionDir(), USER_INPUTS_SUBDIR)
}

/** 落盘文件名的稳定 key：同一段内容恒得同一个 key，与调用方传什么 uuid 无关。 */
export function userInputContentKey(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 32)
}

export function getUserInputPath(contentKey: string): string {
  return join(getUserInputsDir(), `${contentKey}.txt`)
}

/**
 * 各 session 实际**写成功**过的 user-inputs 目录。
 *
 * 为什么需要：权限白名单（permissions/filesystem.ts）原本按 `getOriginalCwd()` 现算
 * 目录，而 EnterWorktree 会在会话中途改掉它（`setOriginalCwd`）——模型先拿到引用块、
 * 再切进 worktree，随后 Read 那个路径时算出来的免审目录已是另一个 sanitize 名，前缀
 * 对不上 → 落回 ask。非交互（`--print` / SDK）下等于拿不到用户原话，而正文还在强制
 * 要求它读完再答。
 *
 * **必须按 sessionId 归属，不能用进程级 Set。** daemon 一个进程跑多个 thread，
 * session 状态经 ALS 隔离（`getSessionId()` 读 activeState）。进程级 Set 会让 thread A
 * 写过的目录被 thread B 放行——那是跨会话的 Read 越权，且 thread stop 后还永久留着。
 * 按 sessionId 归属同时满足两个需求：EnterWorktree 只改 originalCwd 不改 sessionId，
 * 所以切 worktree 后仍认；不同 thread 的 sessionId 不同，天然隔离。
 *
 * **只登记写成功的目录。** mkdir 成功不代表文件落下去了，提前登记等于给一个可能空的
 * 目录发免审通行证。
 *
 * 容量有界：daemon 长驻，而 `disposeThread` 拿不到内核 sessionId（ThreadSession 上没有
 * 这个字段），暂时没接 teardown。超过上限时按插入序淘汰最旧的——淘汰方向是 fail-safe：
 * 那个 session 的路径退回「现算目录」判据，最坏多一次审批弹窗，绝不会把不该放行的
 * 放行。每条目只是一两个目录字符串，上限取得宽裕。
 */
const MAX_TRACKED_SESSIONS = 256
const persistedDirsBySession = new Map<string, Set<string>>()

/** 这个路径是否落在**当前 session** 写成功过的某个 user-inputs 目录下（权限白名单用）。 */
export function isPersistedUserInputPath(normalizedPath: string): boolean {
  const dirs = persistedDirsBySession.get(getSessionId())
  if (!dirs) return false
  for (const dir of dirs) {
    const withSep = dir.endsWith(sep) ? dir : dir + sep
    if (normalizedPath === dir || normalizedPath.startsWith(withSep)) return true
  }
  return false
}

/**
 * 释放某个 session 的登记。
 *
 * ⚠️ **目前没有任何生产调用点**——`disposeThread` 拿不到内核 sessionId（ThreadSession
 * 上没有这个字段），teardown 还没接上，容量靠上面的 MAX_TRACKED_SESSIONS + FIFO 淘汰兜。
 * 保留它是为了接 teardown 时有现成入口，别据此以为已经接好了。
 */
export function clearPersistedUserInputDirs(sessionId: string): void {
  persistedDirsBySession.delete(sessionId)
}

/**
 * 为恢复/分叉的会话登记已确认落盘的 user-inputs 目录（调用方必须先核实目录内已有复制/持久化的文件，
 * 不得对空目录或未落盘会话提前登记）。
 */
export function registerPersistedUserInputDirForSession(
  sessionId: string,
  dir: string,
): void {
  if (!sessionId || !dir) return
  let dirs = persistedDirsBySession.get(sessionId)
  if (!dirs) {
    if (persistedDirsBySession.size >= MAX_TRACKED_SESSIONS) {
      const oldest = persistedDirsBySession.keys().next().value
      if (oldest !== undefined) persistedDirsBySession.delete(oldest)
    }
    persistedDirsBySession.set(sessionId, (dirs = new Set()))
  }
  dirs.add(dir)
}

async function ensureUserInputsDir(): Promise<void> {
  try {
    await mkdir(getUserInputsDir(), { recursive: true, mode: 0o700 })
  } catch {
    // 目录可能已存在
  }
}

/**
 * 落盘一条超大用户输入。
 *
 * **文件名取自内容哈希，不取 messageUuid。** 用 writeFileExclusive 写（'wx' +
 * EEXIST 幂等，与 persistToolResult 同款）只有在文件名跨重放稳定时才真的幂等，而 messageUuid 在
 * 主产线上并不稳定：daemon 路径（loomx / VSCode 插件走的 appServerTurnRunner.ts）
 * 的 ask() 调用不传 promptUuid，QueryEngine.submitMessage 每轮都退回 randomUUID()。
 * 若按 uuid 命名，用户对同一条 200KB 消息重试 5 次就会落下 5 份同内容文件，且要等
 * 30 天清理周期才回收。改用内容哈希后，同内容恒同路径，重试第二次起直接命中
 * EEXIST，不再重复写盘。
 *
 * messageUuid 保留在签名里仅用于调试日志的关联，不参与路径构造。
 */
export async function persistUserInput(
  content: string,
  messageUuid: string,
): Promise<{ filepath: string } | { error: string }> {
  await ensureUserInputsDir()
  const filepath = getUserInputPath(userInputContentKey(content))
  try {
    const outcome = await writeFileExclusive(filepath, content)
    // 只在写成功后登记（含幂等命中——那说明盘上已有完整内容）
    const sid = getSessionId()
    let dirs = persistedDirsBySession.get(sid)
    if (!dirs) {
      if (persistedDirsBySession.size >= MAX_TRACKED_SESSIONS) {
        const oldest = persistedDirsBySession.keys().next().value
        if (oldest !== undefined) persistedDirsBySession.delete(oldest)
      }
      persistedDirsBySession.set(sid, (dirs = new Set()))
    }
    dirs.add(getUserInputsDir())
    if (outcome !== 'already-complete') {
      logForDebugging(
        `Persisted oversized user input to ${filepath} (${formatFileSize(
          Buffer.byteLength(content, 'utf8'),
        )}, msg ${messageUuid}, ${outcome})`,
      )
    }
  } catch (error) {
    logError(toError(error))
    return { error: toError(error).message }
  }
  return { filepath }
}
