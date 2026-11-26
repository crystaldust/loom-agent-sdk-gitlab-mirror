import type { ChildProcess } from 'child_process'
import { stat } from 'fs/promises'
import type { Readable } from 'stream'
import treeKill from 'tree-kill'
import type { ToolExecutionOutcome } from '../../../../src/types.js'
import { generateTaskId } from '../Task.js'
import { formatDuration } from './format.js'
import { logError } from './log.js'
import {
  MAX_TASK_OUTPUT_BYTES,
  MAX_TASK_OUTPUT_BYTES_DISPLAY,
} from './task/diskOutput.js'
import { TaskOutput } from './task/TaskOutput.js'
import { shouldBackgroundShellChild } from './abortReason.js'
import { killLinuxShellSession } from './shell/linuxProcessGuard.js'

export type ExecResult = {
  stdout: string
  stderr: string
  code: number
  interrupted: boolean
  /** Observed process outcome, independent of the legacy shell status code. */
  execution?: ToolExecutionOutcome
  backgroundTaskId?: string
  backgroundedByUser?: boolean
  /** Set when assistant-mode auto-backgrounded a long-running blocking command. */
  assistantAutoBackgrounded?: boolean
  /** Set when stdout was too large to fit inline — points to the output file on disk. */
  outputFilePath?: string
  /** Total size of the output file in bytes (set when outputFilePath is set). */
  outputFileSize?: number
  /** The task ID for the output file (set when outputFilePath is set). */
  outputTaskId?: string
  /** Error message when the command failed before spawning (e.g., deleted cwd). */
  preSpawnError?: string
}

type ShellExit = { code: number; execution?: ToolExecutionOutcome }

export type ShellCommand = {
  background: (backgroundTaskId: string) => boolean
  result: Promise<ExecResult>
  kill: () => Promise<void>
  status: 'running' | 'backgrounded' | 'completed' | 'killed'
  /**
   * Cleans up stream resources (event listeners).
   * Should be called after the command completes or is killed to prevent memory leaks.
   */
  cleanup: () => void
  onTimeout?: (
    callback: (backgroundFn: (taskId: string) => boolean) => void,
  ) => void
  /** The TaskOutput instance that owns all stdout/stderr data and progress. */
  taskOutput: TaskOutput
}

const SIGKILL = 137
const SIGTERM = 143
// LOOM PATCH: 后台委托的收敛宽限期。spawnShellTask 注释自述
// "essentially synchronous"，10s 足够宽裕；超过即视为回调链失效，按 fail-closed 强杀
const AUTO_BACKGROUND_FALLBACK_MS = 10_000

// Background tasks write stdout/stderr directly to a file fd (no JS involvement),
// so a stuck append loop can fill the disk. Poll file size and kill when exceeded.
const SIZE_WATCHDOG_INTERVAL_MS = 5_000
const KILL_CONFIRM_MS = 2_000
type TreeKillFn = (
  pid: number,
  signal: string | number,
  callback: (error?: Error) => void,
) => void

function isChildAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (check() && Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 25))
  }
  return !check()
}

export async function killOwnedProcessGroup(pid: number): Promise<void> {
  if (!isOwnedProcessGroupAlive(pid)) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    // The group can disappear between the signal-0 probe and SIGKILL. That
    // race is a successful terminal state, not a cleanup failure.
    if ((error as NodeJS.ErrnoException | null)?.code === 'ESRCH') return
    throw error
  }
  if (await waitUntil(() => isOwnedProcessGroupAlive(pid), KILL_CONFIRM_MS)) return
  throw new Error(`shell process group ${pid} still alive after SIGKILL`)
}

export function isOwnedProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string } | null)?.code === 'EPERM'
  }
}

function prependStderr(prefix: string, stderr: string): string {
  return stderr ? `${prefix} ${stderr}` : prefix
}

/**
 * Thin pipe from a child process stream into TaskOutput.
 * Used in pipe mode (hooks) for stdout and stderr.
 * In file mode (bash commands), both fds go to the output file —
 * the child process streams are null and no wrappers are created.
 */
class StreamWrapper {
  #stream: Readable | null
  #isCleanedUp = false
  #taskOutput: TaskOutput | null
  #isStderr: boolean
  #onData = this.#dataHandler.bind(this)

  constructor(stream: Readable, taskOutput: TaskOutput, isStderr: boolean) {
    this.#stream = stream
    this.#taskOutput = taskOutput
    this.#isStderr = isStderr
    // Emit strings instead of Buffers - avoids repeated .toString() calls
    stream.setEncoding('utf-8')
    stream.on('data', this.#onData)
  }

  #dataHandler(data: Buffer | string): void {
    const str = typeof data === 'string' ? data : data.toString()

    if (this.#isStderr) {
      this.#taskOutput!.writeStderr(str)
    } else {
      this.#taskOutput!.writeStdout(str)
    }
  }

  cleanup(): void {
    if (this.#isCleanedUp) {
      return
    }
    this.#isCleanedUp = true
    this.#stream!.removeListener('data', this.#onData)
    // Release references so the stream, its StringDecoder, and
    // the TaskOutput can be GC'd independently of this wrapper.
    this.#stream = null
    this.#taskOutput = null
    this.#onData = () => {}
  }
}

/**
 * Implementation of ShellCommand that wraps a child process.
 *
 * For bash commands: both stdout and stderr go to a file fd via
 * stdio[1] and stdio[2] — no JS involvement. Progress is extracted
 * by polling the file tail.
 * For hooks: pipe mode with StreamWrappers for real-time detection.
 */
class ShellCommandImpl implements ShellCommand {
  #status: 'running' | 'backgrounded' | 'completed' | 'killed' = 'running'
  #backgroundTaskId: string | undefined
  #stdoutWrapper: StreamWrapper | null
  #stderrWrapper: StreamWrapper | null
  #childProcess: ChildProcess
  #timeoutId: NodeJS.Timeout | null = null
  #sizeWatchdog: NodeJS.Timeout | null = null
  #killedForSize = false
  #maxOutputBytes: number
  #abortSignal: AbortSignal
  #onTimeoutCallback:
    | ((backgroundFn: (taskId: string) => boolean) => void)
    | undefined
  #timeout: number
  #shouldAutoBackground: boolean
  // LOOM PATCH: 后台委托失败时的强杀宽限期（见 #handleTimeout / #abortHandler）
  #autoBackgroundFallbackMs: number
  #ownsProcessGroup: boolean
  #ownsLinuxShellSession: boolean
  #treeKillFn: TreeKillFn
  #treeKillFailure: Error | null = null
  #killFailure: Error | null = null
  #killPromise: Promise<void> | null = null
  #resultResolver: ((result: ExecResult) => void) | null = null
  #exitResolver: ((exit: ShellExit) => void) | null = null
  #boundAbortHandler: (() => void) | null = null
  readonly taskOutput: TaskOutput

  static #handleTimeout(self: ShellCommandImpl): void {
    if (self.#shouldAutoBackground && self.#onTimeoutCallback) {
      // LOOM PATCH: fail-closed 后备（2026-07-15 客户 P0）。auto-background 把唯一
      // 收敛机会交给上层跨层回调链（BashTool/PowerShellTool.startBackgrounding →
      // spawnShellTask → background()），该链任一环异常或静默失败时，原实现再无
      // 任何机制杀进程或 resolve result——客户 Windows 上慢盘递归 grep 就此卡满
      // 12 分钟直到手动取消。先武装宽限期强杀：background() 成功会走
      // #cleanupListeners 清掉本定时器；失败则宽限期后按普通超时收敛。
      // 复用 #timeoutId 槽位（原一次性超时已消费），退出/后台化路径统一清理。
      self.#timeoutId = setTimeout(() => {
        if (self.#status === 'running') {
          void self.#doKill(SIGTERM, { timedOut: true }).catch(logError)
        }
      }, self.#autoBackgroundFallbackMs) as NodeJS.Timeout
      // 回调同步抛错不许逃出 timer 回调（未捕获异常直接崩 CLI 进程）；记录后由
      // 上面武装好的宽限期强杀收敛——这正是「回调链异常」设计要覆盖的路径
      try {
        self.#onTimeoutCallback(self.background.bind(self))
      } catch (error) {
        logError(error)
      }
    } else {
      void self.#doKill(SIGTERM, { timedOut: true }).catch(logError)
    }
  }

  /**
   * Give the caller a bounded window to hand an interrupted command to the
   * background-task registry. The abort handler deliberately leaves an
   * `interrupt` command alive so BashTool/PowerShellTool can register it, but
   * that registration is an asynchronous cross-layer handoff. If it rejects
   * or silently fails, leaving the process alive would create an untracked
   * orphan and leave the foreground generator waiting forever.
   */
  #armBackgroundHandoffFallback(): void {
    const timeoutId = this.#timeoutId
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
    this.#timeoutId = setTimeout(() => {
      if (this.#status === 'running') {
        void this.#doKill(SIGKILL, { cancelled: true }).catch(logError)
      }
    }, this.#autoBackgroundFallbackMs) as NodeJS.Timeout
  }

  readonly result: Promise<ExecResult>
  readonly onTimeout?: (
    callback: (backgroundFn: (taskId: string) => boolean) => void,
  ) => void

  constructor(
    childProcess: ChildProcess,
    abortSignal: AbortSignal,
    timeout: number,
    taskOutput: TaskOutput,
    shouldAutoBackground = false,
    maxOutputBytes = MAX_TASK_OUTPUT_BYTES,
    autoBackgroundFallbackMs = AUTO_BACKGROUND_FALLBACK_MS,
    ownsProcessGroup = false,
    treeKillFn: TreeKillFn = treeKill,
    ownsLinuxShellSession = false,
  ) {
    this.#childProcess = childProcess
    this.#abortSignal = abortSignal
    this.#timeout = timeout
    this.#shouldAutoBackground = shouldAutoBackground
    this.#maxOutputBytes = maxOutputBytes
    this.#autoBackgroundFallbackMs = autoBackgroundFallbackMs
    this.#ownsProcessGroup = ownsProcessGroup
    this.#ownsLinuxShellSession = ownsLinuxShellSession
    this.#treeKillFn = treeKillFn
    this.taskOutput = taskOutput

    // In file mode (bash commands), both stdout and stderr go to the
    // output file fd — childProcess.stdout/.stderr are both null.
    // In pipe mode (hooks), wrap streams to funnel data into TaskOutput.
    this.#stderrWrapper = childProcess.stderr
      ? new StreamWrapper(childProcess.stderr, taskOutput, true)
      : null
    this.#stdoutWrapper = childProcess.stdout
      ? new StreamWrapper(childProcess.stdout, taskOutput, false)
      : null

    if (shouldAutoBackground) {
      this.onTimeout = (callback): void => {
        this.#onTimeoutCallback = callback
      }
    }

    this.result = this.#createResultPromise()
  }

  get status(): 'running' | 'backgrounded' | 'completed' | 'killed' {
    return this.#status
  }

  #abortHandler(): void {
    // On 'interrupt' (user submitted a new message), don't kill — let the
    // caller background the process so the model can see partial output.
    //
    // LOOM PATCH（spec 2026-08-14-background-task-intent-and-stop-entry-design）：
    // 判据回到上游原样，**只认「转向」**。这里是「比特 B」的唯一消费点之一
    // （另一处是 PowerShellTool 的 interrupt 分支，同构面，改一处必须改另一处）。
    //
    // 'interrupt' = 用户提交了新消息 / 队列来了 priority:'now' —— 用户没喊停，只是想换个
    // 方向，留着命令跑完、完成时通知是对的。
    // 'stop' = 用户点了停止按钮 / 宿主拆 thread —— 落到下面的 kill()。
    //
    // ⚠️ 2026-08-14 当天这里曾叠一个 `!hostHasNoBackgroundTaskSurface()`（env
    // LOOM_NO_BACKGROUND_TASK_SURFACE），论据是「四个 GUI 宿主都没有后台任务面」。
    // 该论据已被实测推翻 —— 四个宿主都消费 task_notification（VSCode 的 tabSessionAdapter、
    // IntelliJ 的 LoomServerEventTranslator、VS 的 AppServerV1Protocol 回填工具卡，
    // loomx 落 outputFile + 弹 toast），只是形态不是 TUI 的 /tasks 列表。整条 env 链已删。
    // ❌ 别再往这个判据上叠「宿主能力」维度：宿主能不能看见后台任务，与用户这次想不想停，
    // 是两件事。要表达「这次要停」就在产出点传 'stop'。
    if (shouldBackgroundShellChild(this.#abortSignal.reason)) {
      // The caller must either call background() or fail closed. Without a
      // bounded fallback, a rejected background registration leaves both the
      // child process and this result promise alive indefinitely.
      this.#armBackgroundHandoffFallback()
      return
    }
    void this.#doKill(SIGKILL, { cancelled: true }).catch(logError)
  }

  #exitHandler(code: number | null, signal: NodeJS.Signals | null): void {
    // Leader exit after a failed tree/group kill does not prove descendants
    // are gone. Keep result pending until a later kill confirms cleanup.
    if (this.#killPromise || this.#killFailure) return
    const exitCode =
      code !== null && code !== undefined
        ? code
        : signal === 'SIGTERM'
          ? 144
          : 1
    this.#resolveExit(exitCode, { exitCode: code, ...(signal ? { signal } : {}) })
  }

  #errorHandler(): void {
    if (this.#killPromise || this.#killFailure) return
    this.#resolveExit(1)
  }

  #resolveExit(code: number, execution?: ToolExecutionOutcome): void {
    if (this.#exitResolver) {
      this.#exitResolver({ code, execution })
      this.#exitResolver = null
    }
  }

  // Note: exit/error listeners are NOT removed here — they're needed for
  // the result promise to resolve. They clean up when the child process exits.
  #cleanupListeners(): void {
    this.#clearSizeWatchdog()
    const timeoutId = this.#timeoutId
    if (timeoutId) {
      clearTimeout(timeoutId)
      this.#timeoutId = null
    }
    const boundAbortHandler = this.#boundAbortHandler
    if (boundAbortHandler) {
      this.#abortSignal.removeEventListener('abort', boundAbortHandler)
      this.#boundAbortHandler = null
    }
  }

  #clearSizeWatchdog(): void {
    if (this.#sizeWatchdog) {
      clearInterval(this.#sizeWatchdog)
      this.#sizeWatchdog = null
    }
  }

  #startSizeWatchdog(): void {
    this.#sizeWatchdog = setInterval(() => {
      void stat(this.taskOutput.path).then(
        s => {
          // Bail if the watchdog was cleared while this stat was in flight
          // (process exited on its own) — otherwise we'd mislabel stderr.
          if (
            s.size > this.#maxOutputBytes &&
            this.#status === 'backgrounded' &&
            this.#sizeWatchdog !== null
          ) {
            this.#killedForSize = true
            this.#clearSizeWatchdog()
            void this.#doKill(SIGKILL).catch(logError)
          }
        },
        () => {
          // ENOENT before first write, or unlinked mid-run — skip this tick
        },
      )
    }, SIZE_WATCHDOG_INTERVAL_MS)
    this.#sizeWatchdog.unref()
  }

  #createResultPromise(): Promise<ExecResult> {
    this.#boundAbortHandler = this.#abortHandler.bind(this)
    this.#abortSignal.addEventListener('abort', this.#boundAbortHandler, {
      once: true,
    })

    // Use 'exit' not 'close': 'close' waits for stdio to close, which includes
    // grandchild processes that inherit file descriptors (e.g. `sleep 30 &`).
    // 'exit' fires when the shell itself exits, returning control immediately.
    this.#childProcess.once('exit', this.#exitHandler.bind(this))
    this.#childProcess.once('error', this.#errorHandler.bind(this))

    this.#timeoutId = setTimeout(
      ShellCommandImpl.#handleTimeout,
      this.#timeout,
      this,
    ) as NodeJS.Timeout

    const exitPromise = new Promise<ShellExit>(resolve => {
      this.#exitResolver = resolve
    })

    return new Promise<ExecResult>(resolve => {
      this.#resultResolver = resolve
      void exitPromise.then(this.#handleExit.bind(this))
    })
  }

  async #handleExit({ code, execution }: ShellExit): Promise<void> {
    this.#cleanupListeners()
    if (this.#status === 'running' || this.#status === 'backgrounded') {
      this.#status = 'completed'
    }

    const stdout = await this.taskOutput.getStdout()
    const result: ExecResult = {
      code,
      stdout,
      stderr: this.taskOutput.getStderr(),
      interrupted: code === SIGKILL,
      ...(execution ? { execution } : {}),
      backgroundTaskId: this.#backgroundTaskId,
    }

    if (this.taskOutput.stdoutToFile && !this.#backgroundTaskId) {
      if (this.taskOutput.outputFileRedundant) {
        // Small file — full content is in result.stdout, delete the file
        void this.taskOutput.deleteOutputFile()
      } else {
        // Large file — tell the caller where the full output lives
        result.outputFilePath = this.taskOutput.path
        result.outputFileSize = this.taskOutput.outputFileSize
        result.outputTaskId = this.taskOutput.taskId
      }
    }

    if (this.#killedForSize) {
      result.stderr = prependStderr(
        `Background command killed: output file exceeded ${MAX_TASK_OUTPUT_BYTES_DISPLAY}`,
        result.stderr,
      )
    } else if (execution?.timedOut) {
      result.stderr = prependStderr(
        `Command timed out after ${formatDuration(this.#timeout)}`,
        result.stderr,
      )
    }

    const resultResolver = this.#resultResolver
    if (resultResolver) {
      this.#resultResolver = null
      resultResolver(result)
    }
  }

  #doKill(code = SIGKILL, disposition?: Pick<ToolExecutionOutcome, 'timedOut' | 'cancelled'>): Promise<void> {
    if (this.#killPromise) return this.#killPromise
    const child = this.#childProcess
    const previousStatus = this.#status
    this.#status = 'killed'
    this.#killPromise = (async () => {
      try {
        if (process.platform !== 'win32' && this.#ownsProcessGroup) {
          const pid = child.pid
          if (pid !== undefined) {
            if (this.#ownsLinuxShellSession) await killLinuxShellSession(pid, true)
            else await killOwnedProcessGroup(pid)
          }
        } else {
          await this.#killTreeAndConfirmRoot()
        }
      } catch (error) {
        // A failed kill must remain retryable. Resolving result here would let
        // result consumers clear the only ChildProcess handle while the tree
        // is still alive; retaining the previous status also keeps killTask
        // eligible for another attempt.
        this.#killFailure =
          error instanceof Error ? error : new Error(String(error))
        this.#status = previousStatus
        this.#killPromise = null
        throw error
      }
      this.#killFailure = null
      const { exitCode, signalCode } = child
      this.#resolveExit(code, { exitCode, ...(signalCode ? { signal: signalCode } : {}), ...disposition })
    })()
    return this.#killPromise
  }

  async #killTreeAndConfirmRoot(): Promise<void> {
    const child = this.#childProcess
    if (!isChildAlive(child) || child.pid === undefined) {
      // tree-kill can partially kill a tree (including its leader) before a
      // later descendant fails. Once the leader is gone, retry cannot
      // rediscover surviving orphans, so leader exit is not proof of cleanup.
      if (this.#treeKillFailure) throw this.#treeKillFailure
      return
    }
    const treeKillError = await new Promise<Error | undefined>(resolve => {
      this.#treeKillFn(child.pid!, 'SIGKILL', error => resolve(error ?? undefined))
    })
    if (treeKillError) {
      this.#treeKillFailure = treeKillError
      logError(treeKillError)
      // Killing only the leader after tree traversal failed would sever the
      // parent chain and make a later retry unable to find descendants.
      throw treeKillError
    }
    // A successful traversal supersedes any prior failed attempt while the
    // leader was still alive and its descendant relationships were intact.
    this.#treeKillFailure = null
    if (await waitUntil(() => isChildAlive(child), KILL_CONFIRM_MS)) return
    try {
      child.kill('SIGKILL')
    } catch (error) {
      logError(error)
    }
    if (await waitUntil(() => isChildAlive(child), KILL_CONFIRM_MS)) return
    throw new Error(`shell process ${child.pid} still alive after tree-kill fallback`)
  }

  kill(): Promise<void> {
    return this.#doKill()
  }

  background(taskId: string): boolean {
    if (this.#status === 'running') {
      this.#backgroundTaskId = taskId
      this.#status = 'backgrounded'
      this.#cleanupListeners()
      if (this.taskOutput.stdoutToFile) {
        // File mode: child writes directly to the fd with no JS involvement.
        // The foreground timeout is gone, so watch file size to prevent
        // a stuck append loop from filling the disk (768GB incident).
        this.#startSizeWatchdog()
      } else {
        // Pipe mode: spill the in-memory buffer so readers can find it on disk.
        this.taskOutput.spillToDisk()
      }
      return true
    }
    return false
  }

  cleanup(): void {
    this.#stdoutWrapper?.cleanup()
    this.#stderrWrapper?.cleanup()
    this.taskOutput.clear()
    // Must run before nulling #abortSignal — #cleanupListeners() calls
    // removeEventListener on it. Without this, a kill()+cleanup() sequence
    // crashes: kill() queues #handleExit as a microtask, cleanup() nulls
    // #abortSignal, then #handleExit runs #cleanupListeners() on the null ref.
    this.#cleanupListeners()
    // Release references to allow GC of ChildProcess internals and AbortController chain
    this.#childProcess = null!
    this.#abortSignal = null!
    this.#onTimeoutCallback = undefined
  }
}

/**
 * Wraps a child process to enable flexible handling of shell command execution.
 */
export function wrapSpawn(
  childProcess: ChildProcess,
  abortSignal: AbortSignal,
  timeout: number,
  taskOutput: TaskOutput,
  shouldAutoBackground = false,
  maxOutputBytes = MAX_TASK_OUTPUT_BYTES,
  autoBackgroundFallbackMs?: number,
  ownsProcessGroup = false,
  treeKillFn: TreeKillFn = treeKill,
  ownsLinuxShellSession = false,
): ShellCommand {
  return new ShellCommandImpl(
    childProcess,
    abortSignal,
    timeout,
    taskOutput,
    shouldAutoBackground,
    maxOutputBytes,
    autoBackgroundFallbackMs,
    ownsProcessGroup,
    treeKillFn,
    ownsLinuxShellSession,
  )
}

/**
 * Static ShellCommand implementation for commands that were aborted before execution.
 */
class AbortedShellCommand implements ShellCommand {
  readonly status = 'killed' as const
  readonly result: Promise<ExecResult>
  readonly taskOutput: TaskOutput

  constructor(opts?: {
    backgroundTaskId?: string
    stderr?: string
    code?: number
  }) {
    this.taskOutput = new TaskOutput(generateTaskId('local_bash'), null)
    this.result = Promise.resolve({
      code: opts?.code ?? 145,
      stdout: '',
      stderr: opts?.stderr ?? 'Command aborted before execution',
      interrupted: true,
      backgroundTaskId: opts?.backgroundTaskId,
    })
  }

  background(): boolean {
    return false
  }

  async kill(): Promise<void> {}

  cleanup(): void {}
}

export function createAbortedCommand(
  backgroundTaskId?: string,
  opts?: { stderr?: string; code?: number },
): ShellCommand {
  return new AbortedShellCommand({
    backgroundTaskId,
    ...opts,
  })
}

export function createFailedCommand(preSpawnError: string): ShellCommand {
  const taskOutput = new TaskOutput(generateTaskId('local_bash'), null)
  return {
    status: 'completed' as const,
    result: Promise.resolve({
      code: 1,
      stdout: '',
      stderr: preSpawnError,
      interrupted: false,
      preSpawnError,
    }),
    taskOutput,
    background(): boolean {
      return false
    },
    async kill(): Promise<void> {},
    cleanup(): void {},
  }
}
