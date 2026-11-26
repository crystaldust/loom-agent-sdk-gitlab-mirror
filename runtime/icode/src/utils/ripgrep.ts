import type { ChildProcess, ExecFileException } from 'child_process'
import { execFile, spawn } from 'child_process'
import { accessSync, constants, existsSync, statSync } from 'fs'
import memoize from 'lodash-es/memoize.js'
import { homedir } from 'os'
import * as path from 'path'
import { logEvent } from 'src/services/analytics/index.js'
import { fileURLToPath } from 'url'
import { isInBundledMode } from './bundledMode.js'
import { logForDebugging } from './debug.js'
import { isEnvDefinedFalsy } from './envUtils.js'
import { execFileNoThrow } from './execFileNoThrow.js'
import { findExecutable } from './findExecutable.js'
import { logError } from './log.js'
import { getPlatform } from './platform.js'
// LOOM PATCH: 嵌入 rg 的运行时提取（设计见 docs/specs/2026-07-15-icode-ripgrep-native-fix-design.md）
import { hasLoomEmbeddedRg, resolveLoomRipgrep } from './ripgrepEmbedded.js'
import { countCharInString } from './stringUtils.js'
import { isDirectProviderMode } from '../cli/directProviderState.js'

const __filename = fileURLToPath(import.meta.url)
// we use node:path.join instead of node:url.resolve because the former doesn't encode spaces
const __dirname = path.join(
  __filename,
  process.env.NODE_ENV === 'test' ? '../../../' : '../',
)

// LOOM PATCH: mode 联合类型 SSOT——'loom-extracted' = 编译期嵌入、运行时提取的 rg
// （见 ripgrepEmbedded.ts）。消费方（doctorDiagnostic 等）必须引用本类型而非手抄
// 字面量联合，否则加新 mode 时静默漂移（icode 无 typecheck gate，tsc 抓不住）。
export type RipgrepMode = 'system' | 'builtin' | 'embedded' | 'loom-extracted'

type RipgrepConfig = {
  mode: RipgrepMode
  command: string
  args: string[]
  argv0?: string
}

const getRipgrepConfig = memoize((): RipgrepConfig => {
  if (isDirectProviderMode()) {
    const candidate = process.env.LOOM_RIPGREP_PATH?.trim() ||
      path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'rg.exe' : 'rg')
    try {
      if (!statSync(candidate).isFile()) throw new Error('not a regular file')
      accessSync(candidate, constants.X_OK)
    } catch {
      throw new Error(`Runtime ripgrep is missing or not executable: ${candidate}. Place rg next to loom-runtime or set ripgrepPath.`)
    }
    return { mode: 'builtin', command: candidate, args: ['--no-config'] }
  }
  // 1. Explicit static ripgrep path passed by SDK (preferred for Linux Electron / noexec / ELF-verified environments)
  const explicitRg = process.env.LOOM_RIPGREP_PATH?.trim()
  if (explicitRg && existsSync(explicitRg)) {
    return { mode: 'builtin', command: explicitRg, args: ['--no-config'] }
  }

  // 2. Sibling static rg executable placed next to the compiled runtime binary (outside app.asar)
  const rgBinName = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const siblingRg = path.join(path.dirname(process.execPath), rgBinName)
  if (existsSync(siblingRg)) {
    return { mode: 'builtin', command: siblingRg, args: ['--no-config'] }
  }

  const userWantsSystemRipgrep = isEnvDefinedFalsy(
    process.env.USE_BUILTIN_RIPGREP,
  )

  // Try system ripgrep if user wants it
  if (userWantsSystemRipgrep) {
    const { cmd: systemPath } = findExecutable('rg', [])
    if (systemPath !== 'rg') {
      // SECURITY: Use command name 'rg' instead of systemPath to prevent PATH hijacking
      // If we used systemPath, a malicious ./rg.exe in current directory could be executed
      // Using just 'rg' lets the OS resolve it safely with NoDefaultCurrentDirectoryInExePath protection
      return { mode: 'system', command: 'rg', args: [] }
    }
  }

  // LOOM PATCH: loom 编译产物嵌入的 rg（提取到 <LOOM_CONFIG_DIR>/bin 后 spawn）。
  // 顺序约束：本分支必须在 isInBundledMode() 之前——嵌入 rg 会让 Bun.embeddedFiles
  // 非空，使下方上游 embedded 分支被误触发（自 spawn argv0='rg' 而我们的入口没有
  // dispatch，会把 rg 调用跑成第二个 CLI 进程）。
  // args 与下方上游 embedded 分支对齐带 --no-config：loom-extracted 是官方 binary
  // embedded 路径的替代，必须同样隔离用户 RIPGREP_CONFIG_PATH 配置（--glob/--ignore/
  // --pre 会改变内部 Grep/Glob 语义）。builtin/system 分支上游即不隔离，保持不动。
  const loomRg = resolveLoomRipgrep()
  if (loomRg) {
    return { mode: 'loom-extracted', command: loomRg, args: ['--no-config'] }
  }

  // In bundled (native) mode, ripgrep is statically compiled into bun-internal
  // and dispatches based on argv[0]. We spawn ourselves with argv0='rg'.
  // LOOM PATCH: 仅上游官方 binary 满足此前提。loom 产物（hasLoomEmbeddedRg）嵌入
  // asset 后 Bun.embeddedFiles 非空会误触发本分支，且提取失败的降级路径也会落到
  // 这里——两种情况都必须跳过（自 spawn argv0='rg' 无 dispatch = 跑成第二个 CLI），
  // 让解析链落到下方 builtin / 系统 rg 兜底。
  if (isInBundledMode() && !hasLoomEmbeddedRg()) {
    return {
      mode: 'embedded',
      command: process.execPath,
      args: ['--no-config'],
      argv0: 'rg',
    }
  }

  const rgRoot = path.resolve(__dirname, 'vendor', 'ripgrep')
  const command =
    process.platform === 'win32'
      ? path.resolve(rgRoot, `${process.arch}-win32`, 'rg.exe')
      : path.resolve(rgRoot, `${process.arch}-${process.platform}`, 'rg')

  // LOOM PATCH: builtin 路径不存在时（历史上 fork 无 vendor/ripgrep，即客户 P0 的
  // uv_spawn ENOENT 形态）兜底尝试系统 rg——沿用上游做法传命令名交给 OS 解析，防
  // PATH 劫持。仍找不到则保持原 builtin 返回值，让调用方拿到与历史一致的 ENOENT。
  if (!existsSync(command)) {
    const { cmd: systemPath } = findExecutable('rg', [])
    if (systemPath !== 'rg') {
      return { mode: 'system', command: 'rg', args: [] }
    }
  }

  return { mode: 'builtin', command, args: [] }
})

export function ripgrepCommand(): {
  rgPath: string
  rgArgs: string[]
  argv0?: string
} {
  const config = getRipgrepConfig()
  return {
    rgPath: config.command,
    rgArgs: config.args,
    argv0: config.argv0,
  }
}

const MAX_BUFFER_SIZE = 20_000_000 // 20MB; large monorepos can have 200k+ files

/**
 * Check if an error is EAGAIN (resource temporarily unavailable).
 * This happens in resource-constrained environments (Docker, CI) when
 * ripgrep tries to spawn too many threads.
 */
function isEagainError(stderr: string): boolean {
  return (
    stderr.includes('os error 11') ||
    stderr.includes('Resource temporarily unavailable')
  )
}

/**
 * Custom error class for ripgrep timeouts.
 * This allows callers to distinguish between "no matches" and "timed out".
 */
export class RipgrepTimeoutError extends Error {
  constructor(
    message: string,
    public readonly partialResults: string[],
  ) {
    super(message)
    this.name = 'RipgrepTimeoutError'
  }
}

function getRipgrepTimeoutMs(): number {
  // WSL filesystem reads can be substantially slower than native reads.
  const defaultTimeout = getPlatform() === 'wsl' ? 60_000 : 20_000
  if (isDirectProviderMode()) return defaultTimeout
  const seconds = parseInt(process.env.LOOM_GLOB_TIMEOUT_SECONDS || '', 10)
  return seconds > 0 ? seconds * 1000 : defaultTimeout
}

function ripGrepRaw(
  args: string[],
  target: string,
  abortSignal: AbortSignal,
  timeout: number,
  callback: (
    error: ExecFileException | null,
    stdout: string,
    stderr: string,
  ) => void,
  singleThread = false,
): ChildProcess {
  // NB: When running interactively, ripgrep does not require a path as its last
  // argument, but when run non-interactively, it will hang unless a path or file
  // pattern is provided

  const { rgPath, rgArgs, argv0 } = ripgrepCommand()

  // Use single-threaded mode only if explicitly requested for this call's retry
  const threadArgs = singleThread ? ['-j', '1'] : []
  const fullArgs = [...rgArgs, ...threadArgs, ...args, target]

  // For embedded ripgrep, use spawn with argv0 (execFile doesn't support argv0 properly)
  if (argv0) {
    const child = spawn(rgPath, fullArgs, {
      argv0,
      signal: abortSignal,
      // Prevent visible console window on Windows (no-op on other platforms)
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let stdoutTruncated = false
    let stderrTruncated = false

    child.stdout?.on('data', (data: Buffer) => {
      if (!stdoutTruncated) {
        stdout += data.toString()
        if (stdout.length > MAX_BUFFER_SIZE) {
          stdout = stdout.slice(0, MAX_BUFFER_SIZE)
          stdoutTruncated = true
        }
      }
    })

    child.stderr?.on('data', (data: Buffer) => {
      if (!stderrTruncated) {
        stderr += data.toString()
        if (stderr.length > MAX_BUFFER_SIZE) {
          stderr = stderr.slice(0, MAX_BUFFER_SIZE)
          stderrTruncated = true
        }
      }
    })

    // Set up timeout with SIGKILL escalation.
    // SIGTERM alone may not kill ripgrep if it's blocked in uninterruptible I/O
    // (e.g., deep filesystem traversal). If SIGTERM doesn't work within 5 seconds,
    // escalate to SIGKILL which cannot be caught or ignored.
    // On Windows, child.kill('SIGTERM') throws; use default signal.
    let killTimeoutId: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      if (process.platform === 'win32') {
        child.kill()
      } else {
        child.kill('SIGTERM')
        killTimeoutId = setTimeout(c => c.kill('SIGKILL'), 5_000, child)
      }
    }, timeout)

    // On Windows, both 'close' and 'error' can fire for the same process
    // (e.g. when AbortSignal kills the child). Guard against double-callback.
    let settled = false
    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      clearTimeout(killTimeoutId)
      if (!timedOut && (code === 0 || code === 1)) {
        // 0 = matches found, 1 = no matches (both are success)
        callback(null, stdout, stderr)
      } else {
        const error: ExecFileException = new Error(
          `ripgrep exited with code ${code}`,
        )
        error.code = code ?? undefined
        error.signal = signal ?? undefined
        error.killed = timedOut
        callback(error, stdout, stderr)
      }
    })

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      clearTimeout(killTimeoutId)
      const error: ExecFileException = err
      callback(error, stdout, stderr)
    })

    return child
  }

  // For non-embedded ripgrep, use execFile
  // Use SIGKILL as killSignal because SIGTERM may not terminate ripgrep
  // when it's blocked in uninterruptible filesystem I/O.
  // On Windows, SIGKILL throws; use default (undefined) which sends SIGTERM.
  return execFile(
    rgPath,
    fullArgs,
    {
      maxBuffer: MAX_BUFFER_SIZE,
      signal: abortSignal,
      timeout,
      killSignal: process.platform === 'win32' ? undefined : 'SIGKILL',
    },
    callback,
  )
}

/**
 * Stream-count lines from `rg --files` without buffering stdout.
 *
 * On large repos (e.g. 247k files, 16MB of paths), calling `ripGrep()` just
 * to read `.length` materializes the full stdout string plus a 247k-element
 * array. This counts newline bytes per chunk instead; peak memory is one
 * stream chunk (~64KB).
 *
 * Intentionally minimal: the only caller is telemetry (countFilesRoundedRg),
 * which swallows all errors. No EAGAIN retry, no stderr capture, no internal
 * timeout (callers pass AbortSignal.timeout; spawn's signal option kills rg).
 */
async function ripGrepFileCount(
  args: string[],
  target: string,
  abortSignal: AbortSignal,
): Promise<number> {
  await codesignRipgrepIfNecessary()
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()

  return new Promise<number>((resolve, reject) => {
    const child = spawn(rgPath, [...rgArgs, ...args, target], {
      argv0,
      signal: abortSignal,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    let lines = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      lines += countCharInString(chunk, '\n')
    })

    // On Windows, both 'close' and 'error' can fire for the same process.
    let settled = false
    child.on('close', code => {
      if (settled) return
      settled = true
      if (code === 0 || code === 1) resolve(lines)
      else reject(new Error(`rg --files exited ${code}`))
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

/**
 * Stream lines from ripgrep as they arrive, calling `onLines` per stdout chunk.
 *
 * Unlike `ripGrep()` which buffers the entire stdout, this flushes complete
 * lines as soon as each chunk arrives — first results paint while rg is still
 * walking the tree (the fzf `change:reload` pattern). Partial trailing lines
 * are carried across chunk boundaries.
 *
 * Callers that want to stop early (e.g. after N matches) should abort the
 * signal — spawn's signal option kills rg. No EAGAIN retry, no internal
 * timeout, stderr is ignored; interactive callers own recovery.
 */
export async function ripGrepStream(
  args: string[],
  target: string,
  abortSignal: AbortSignal,
  onLines: (lines: string[]) => void,
): Promise<void> {
  await codesignRipgrepIfNecessary()
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()

  return new Promise<void>((resolve, reject) => {
    const child = spawn(rgPath, [...rgArgs, ...args, target], {
      argv0,
      signal: abortSignal,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })

    const stripCR = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l)
    let remainder = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const data = remainder + chunk.toString()
      const lines = data.split('\n')
      remainder = lines.pop() ?? ''
      if (lines.length) onLines(lines.map(stripCR))
    })

    // On Windows, both 'close' and 'error' can fire for the same process.
    let settled = false
    child.on('close', code => {
      if (settled) return
      // Abort races close — don't flush a torn tail from a killed process.
      // Promise still settles: spawn's signal option fires 'error' with
      // AbortError → reject below.
      if (abortSignal.aborted) return
      settled = true
      if (code === 0 || code === 1) {
        if (remainder) onLines([stripCR(remainder)])
        resolve()
      } else {
        reject(new Error(`ripgrep exited with code ${code}`))
      }
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

function readRipgrepOutput(stdout: string, complete: boolean): string[] {
  if (isDirectProviderMode()) {
    // Separate the records without removing spaces from a filename or match.
    const lines = stdout.split(process.platform === 'win32' ? /\r?\n/ : '\n')
    if (!complete) lines.pop()
    return lines.filter(Boolean)
  }
  const lines = stdout.trim().split('\n').map(line => line.replace(/\r$/, '')).filter(Boolean)
  return complete ? lines : lines.slice(0, -1)
}

export async function ripGrep(
  args: string[],
  target: string,
  abortSignal: AbortSignal,
): Promise<string[]> {
  await codesignRipgrepIfNecessary()

  // Test ripgrep on first use and cache the result (fire and forget)
  void testRipgrepOnFirstUse().catch(error => {
    logError(error)
  })

  return new Promise((resolve, reject) => {
    const timeout = getRipgrepTimeoutMs()
    const deadline = performance.now() + timeout
    const failTimeout = (lines: string[]): void => {
      reject(new RipgrepTimeoutError(
        `Ripgrep search timed out after ${timeout / 1000} seconds. The search may have matched files but did not complete in time. Try searching a more specific path or pattern.`,
        lines,
      ))
    }
    const handleResult = (
      error: ExecFileException | null,
      stdout: string,
      stderr: string,
      isRetry: boolean,
    ): void => {
      if (abortSignal.aborted || error?.code === 'ABORT_ERR') {
        reject(abortSignal.reason ?? error)
        return
      }
      // Success case
      if (!error) {
        resolve(readRipgrepOutput(stdout, true))
        return
      }

      const isBufferOverflow = error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      // execFile sets killed for its own timeout, whereas a child that exits
      // on a signal outside our control is a process failure.
      const isTimeout = error.killed === true && !isBufferOverflow

      // Exit code 1 is normal "no matches"
      if (error.code === 1 && !isTimeout) {
        resolve([])
        return
      }

      // Critical errors that indicate ripgrep is broken, not "no matches"
      // These should be surfaced to the user rather than silently returning empty results
      const CRITICAL_ERROR_CODES = ['ENOENT', 'EACCES', 'EPERM']
      if (CRITICAL_ERROR_CODES.includes(error.code as string)) {
        reject(error)
        return
      }

      // If we hit EAGAIN and haven't retried yet, retry with single-threaded mode
      // Note: We only use -j 1 for this specific retry, not for future calls.
      // Persisting single-threaded mode globally caused timeouts on large repos
      // where EAGAIN was just a transient startup error.
      if (!isRetry && !isTimeout && !isBufferOverflow && isEagainError(stderr)) {
        const remaining = Math.floor(deadline - performance.now())
        if (remaining <= 0) {
          failTimeout(readRipgrepOutput(stdout, false))
          return
        }
        logForDebugging(
          `rg EAGAIN error detected, retrying with single-threaded mode (-j 1)`,
        )
        logEvent('tengu_ripgrep_eagain_retry', {})
        ripGrepRaw(
          args,
          target,
          abortSignal,
          remaining,
          (retryError, retryStdout, retryStderr) => {
            handleResult(retryError, retryStdout, retryStderr, true)
          },
          true, // Force single-threaded mode for this retry only
        )
        return
      }

      if (!isTimeout && !isBufferOverflow) {
        const status = typeof error.code === 'number'
          ? `exit code ${error.code}`
          : error.code ?? error.signal ?? 'unknown status'
        // ripgrep stderr and execFile errors can echo patterns and local paths.
        const detail = stderr.startsWith('rg: regex parse error:')
          ? ' Invalid regular expression.'
          : stderr.startsWith('rg: error parsing glob ')
            ? ' Invalid glob pattern.'
            : ''
        const failure = new Error(`Ripgrep search failed (${status}).${detail}`)
        if (error.code !== 2) logError(failure)
        reject(failure)
        return
      }

      // Timeouts and output limits can leave complete matches before a torn tail.
      const lines = readRipgrepOutput(stdout, false)

      logForDebugging(
        `rg error (signal=${error.signal}, code=${error.code}), ${lines.length} partial results`,
      )

      if (isTimeout && (isDirectProviderMode() || lines.length === 0)) {
        failTimeout(lines)
        return
      }

      if (isBufferOverflow && lines.length === 0) {
        reject(new Error('Ripgrep search exceeded the output limit. Try a narrower search.'))
        return
      }

      resolve(lines)
    }

    ripGrepRaw(args, target, abortSignal, timeout, (error, stdout, stderr) => {
      handleResult(error, stdout, stderr, false)
    })
  })
}

/**
 * Count files in a directory recursively using ripgrep and round to the nearest power of 10 for privacy
 *
 * This is much more efficient than using native Node.js methods for counting files
 * in large directories since it uses ripgrep's highly optimized file traversal.
 *
 * @param path Directory path to count files in
 * @param abortSignal AbortSignal to cancel the operation
 * @param ignorePatterns Optional additional patterns to ignore (beyond .gitignore)
 * @returns Approximate file count rounded to the nearest power of 10
 */
export const countFilesRoundedRg = memoize(
  async (
    dirPath: string,
    abortSignal: AbortSignal,
    ignorePatterns: string[] = [],
  ): Promise<number | undefined> => {
    // Skip file counting if we're in the home directory to avoid triggering
    // macOS TCC permission dialogs for Desktop, Downloads, Documents, etc.
    if (path.resolve(dirPath) === path.resolve(homedir())) {
      return undefined
    }

    try {
      // Build ripgrep arguments:
      // --files: List files that would be searched (rather than searching them)
      // --count: Only print a count of matching lines for each file
      // --no-ignore-parent: Don't respect ignore files in parent directories
      // --hidden: Search hidden files and directories
      const args = ['--files', '--hidden']

      // Add ignore patterns if provided
      ignorePatterns.forEach(pattern => {
        args.push('--glob', `!${pattern}`)
      })

      const count = await ripGrepFileCount(args, dirPath, abortSignal)

      // Round to nearest power of 10 for privacy
      if (count === 0) return 0

      const magnitude = Math.floor(Math.log10(count))
      const power = Math.pow(10, magnitude)

      // Round to nearest power of 10
      // e.g., 8 -> 10, 42 -> 100, 350 -> 100, 750 -> 1000
      return Math.round(count / power) * power
    } catch (error) {
      // AbortSignal.timeout firing is expected on large/slow repos, not an error.
      if ((error as Error)?.name !== 'AbortError') logError(error)
    }
  },
  // lodash memoize's default resolver only uses the first argument.
  // ignorePatterns affect the result, so include them in the cache key.
  // abortSignal is intentionally excluded — it doesn't affect the count.
  (dirPath, _abortSignal, ignorePatterns = []) =>
    `${dirPath}|${ignorePatterns.join(',')}`,
)

// Singleton to store ripgrep availability status
let ripgrepStatus: {
  working: boolean
  lastTested: number
  config: RipgrepConfig
} | null = null

/**
 * Get ripgrep status and configuration info
 * Returns current configuration immediately, with working status if available
 */
export function getRipgrepStatus(): {
  mode: RipgrepMode
  path: string
  working: boolean | null // null if not yet tested
} {
  const config = getRipgrepConfig()
  return {
    mode: config.mode,
    path: config.command,
    working: ripgrepStatus?.working ?? null,
  }
}

/**
 * Test ripgrep availability on first use and cache the result
 */
const testRipgrepOnFirstUse = memoize(async (): Promise<void> => {
  // Already tested
  if (ripgrepStatus !== null) {
    return
  }

  const config = getRipgrepConfig()

  try {
    let test: { code: number; stdout: string }

    // For embedded ripgrep, use Bun.spawn with argv0
    if (config.argv0) {
      // Only Bun embeds ripgrep.
      // eslint-disable-next-line custom-rules/require-bun-typeof-guard
      const proc = Bun.spawn([config.command, '--version'], {
        argv0: config.argv0,
        stderr: 'ignore',
        stdout: 'pipe',
      })

      // Bun's ReadableStream has .text() at runtime, but TS types don't reflect it
      const [stdout, code] = await Promise.all([
        (proc.stdout as unknown as Blob).text(),
        proc.exited,
      ])
      test = {
        code,
        stdout,
      }
    } else {
      test = await execFileNoThrow(
        config.command,
        [...config.args, '--version'],
        {
          timeout: 5000,
        },
      )
    }

    const working =
      test.code === 0 && !!test.stdout && test.stdout.startsWith('ripgrep ')

    ripgrepStatus = {
      working,
      lastTested: Date.now(),
      config,
    }

    logForDebugging(
      `Ripgrep first use test: ${working ? 'PASSED' : 'FAILED'} (mode=${config.mode}, path=${config.command})`,
    )

    // Log telemetry for actual ripgrep availability
    logEvent('tengu_ripgrep_availability', {
      working: working ? 1 : 0,
      using_system: config.mode === 'system' ? 1 : 0,
    })
  } catch (error) {
    ripgrepStatus = {
      working: false,
      lastTested: Date.now(),
      config,
    }
    logError(error)
  }
})

let alreadyDoneSignCheck = false
async function codesignRipgrepIfNecessary() {
  if (process.platform !== 'darwin' || alreadyDoneSignCheck) {
    return
  }

  alreadyDoneSignCheck = true

  // Only sign the standalone vendored rg binary (npm builds)
  // LOOM PATCH: loom-extracted 有意排除在重签路径外，不许加回来——
  // 1. 提取产物无需重签：writeFileSync 按字节写入，官方 adhoc/linker 签名随字节完整
  //    保留、新文件无 com.apple.quarantine，默认 macOS（含 Apple Silicon）spawn 实测
  //    正常；公证强制的 MDM 机器 adhoc 重签同样救不了，需要更强签名走发版签名链
  // 2. 就地重签会破坏提取缓存：codesign --sign - 改写 __LINKEDIT 改变文件尺寸，
  //    extractEmbeddedRg 的「目标存在且尺寸与资产一致即复用」幂等判据失效 →
  //    每次启动重新提取再重签；多进程并发重签同一 <hash>/rg 还有写竞争
  const config = getRipgrepConfig()
  if (config.mode !== 'builtin') {
    return
  }
  const builtinPath = config.command

  // First, check to see if ripgrep is already signed
  const lines = (
    await execFileNoThrow('codesign', ['-vv', '-d', builtinPath], {
      preserveOutputOnError: false,
    })
  ).stdout.split('\n')

  const needsSigned = lines.find(line => line.includes('linker-signed'))
  if (!needsSigned) {
    return
  }

  try {
    const signResult = await execFileNoThrow('codesign', [
      '--sign',
      '-',
      '--force',
      '--preserve-metadata=entitlements,requirements,flags,runtime',
      builtinPath,
    ])

    if (signResult.code !== 0) {
      logError(
        new Error(
          `Failed to sign ripgrep: ${signResult.stdout} ${signResult.stderr}`,
        ),
      )
    }

    const quarantineResult = await execFileNoThrow('xattr', [
      '-d',
      'com.apple.quarantine',
      builtinPath,
    ])

    if (quarantineResult.code !== 0) {
      logError(
        new Error(
          `Failed to remove quarantine: ${quarantineResult.stdout} ${quarantineResult.stderr}`,
        ),
      )
    }
  } catch (e) {
    logError(e)
  }
}
