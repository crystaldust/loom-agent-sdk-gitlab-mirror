// This file represents useful wrappers over node:child_process
// These wrappers ease error handling and cross-platform compatbility
// By using execa, Windows automatically gets shell escaping + BAT / CMD handling

import { type ExecaError, execa } from 'execa'
import { stripDaemonIdentity } from './subprocessEnv.js'
import { getCwd } from '../utils/cwd.js'
import { logError } from './log.js'

export { execSyncWithDefaults_DEPRECATED } from './execFileNoThrowPortable.js'

const MS_IN_SECOND = 1000
const SECONDS_IN_MINUTE = 60

// execa 9 的 maxBuffer 默认就是 100MB（见 node_modules/execa/types/arguments/options.d.ts `@default 100_000_000`）。
// git ls-files / diff / LSPTool / worktree 在大仓库或大 diff 上能输出数十 MB，必须保留这个量级——
// 否则超过上限 execa 直接杀进程报 MaxBufferError（result.failed），大输出静默截断/失败。
const DEFAULT_MAX_BUFFER = 100_000_000

type ExecFileOptions = {
  abortSignal?: AbortSignal
  timeout?: number
  preserveOutputOnError?: boolean
  // Setting useCwd=false avoids circular dependencies during initialization
  // getCwd() -> PersistentShell -> logEvent() -> execFileNoThrow
  useCwd?: boolean
  env?: NodeJS.ProcessEnv
  stdin?: 'ignore' | 'inherit' | 'pipe'
  input?: string
}

export function execFileNoThrow(
  file: string,
  args: string[],
  {
    abortSignal,
    timeout,
    preserveOutputOnError,
    // useCwd 必须 destructure inline 默认（而非签名级 `= {...}`）：旧实现把 `useCwd:true` 写进默认 options，
    // 但调用方一旦传 partial options（如 `{ preserveOutputOnError: false }`）整个默认 options 被替换，
    // useCwd 退化为 undefined（falsy）→ cwd 变 undefined，daemon 多 cwd 隔离击穿：context.ts git status/log/config
    // 与多处 git/gh 调用都会跑到 daemon spawn cwd 而非当前 thread cwd。inline 默认让 useCwd 独立有缺省语义。
    // 与 execFileNoThrowWithCwd 的 maxBuffer 同模式（统一 pattern：所有易丢字段都走 destructure inline）。
    useCwd = true,
    env,
    stdin,
    input,
  }: ExecFileOptions = {},
): Promise<{ stdout: string; stderr: string; code: number; error?: string }> {
  return execFileNoThrowWithCwd(file, args, {
    abortSignal,
    timeout,
    preserveOutputOnError,
    cwd: useCwd ? getCwd() : undefined,
    env,
    stdin,
    input,
  })
}

type ExecFileWithCwdOptions = {
  abortSignal?: AbortSignal
  timeout?: number
  preserveOutputOnError?: boolean
  maxBuffer?: number
  cwd?: string
  env?: NodeJS.ProcessEnv
  shell?: boolean | string | undefined
  stdin?: 'ignore' | 'inherit' | 'pipe'
  input?: string
}

type ExecaResultWithError = {
  shortMessage?: string
  signal?: string
}

/**
 * Extracts a human-readable error message from an execa result.
 *
 * Priority order:
 * 1. shortMessage - execa's human-readable error (e.g., "Command failed with exit code 1: ...")
 *    This is preferred because it already includes signal info when a process is killed,
 *    making it more informative than just the signal name.
 * 2. signal - the signal that killed the process (e.g., "SIGTERM")
 * 3. errorCode - fallback to just the numeric exit code
 */
function getErrorMessage(
  result: ExecaResultWithError,
  errorCode: number,
): string {
  if (result.shortMessage) {
    return result.shortMessage
  }
  if (typeof result.signal === 'string') {
    return result.signal
  }
  return String(errorCode)
}

/**
 * execFile, but always resolves (never throws)
 */
export function execFileNoThrowWithCwd(
  file: string,
  args: string[],
  {
    // 所有易丢字段都走 destructure inline 默认（统一 pattern：partial options 替换签名级 `= {...}` 时
    // 单字段缺省语义不被波及）。与 execFileNoThrow 同口径。maxBuffer 命门：旧签名级默认对象写死
    // `maxBuffer: 1_000_000`，调用方一旦传 partial options（如 `{ cwd }` / `{ timeout }`）整段被替换 →
    // maxBuffer 退化为 undefined → 落 execa 内置默认 100MB（绝大多数 callsite 都走这条，实际是 100MB）。
    // 故 inline 默认必须取 execa 同量级的 DEFAULT_MAX_BUFFER（100MB），否则 partial-options 调用会从 100MB
    // 回退到 1MB，大仓库 git ls-files/diff/LSP/worktree 输出被静默截断/失败（review !327 R 修复的对偶面）。
    abortSignal,
    timeout: finalTimeout = 10 * SECONDS_IN_MINUTE * MS_IN_SECOND,
    preserveOutputOnError: finalPreserveOutput = true,
    cwd: finalCwd,
    env: finalEnv,
    maxBuffer = DEFAULT_MAX_BUFFER,
    shell,
    stdin: finalStdin,
    input: finalInput,
  }: ExecFileWithCwdOptions = {},
): Promise<{ stdout: string; stderr: string; code: number; error?: string }> {
  return new Promise(resolve => {
    // Use execa for cross-platform .bat/.cmd compatibility on Windows
    execa(file, args, {
      maxBuffer,
      signal: abortSignal,
      timeout: finalTimeout,
      cwd: finalCwd,
      // 防线 0 + execa 的合并语义（2026-08-13 对抗式评审第三轮 F1）：execa 的 `extendEnv` 默认
      // 为 true，它会先铺一遍 process.env 再合并调用方给的 env —— 于是从副本里 delete 掉的键
      // **又被带回来**，调用方那侧的 stripDaemonIdentity 完全空转。必须在这里自己完成合并并
      // 关掉 extendEnv。
      // 合并顺序与 extendEnv:true 时逐字等价（process.env 打底、调用方覆盖），唯一差别是最后
      // 剥掉 daemon 身份 —— 这也让所有经本函数的调用点（含不传 env 的）一并受防线 0 覆盖。
      env: stripDaemonIdentity({ ...process.env, ...finalEnv }),
      extendEnv: false,
      shell,
      stdin: finalStdin,
      input: finalInput,
      reject: false, // Don't throw on non-zero exit codes
    })
      .then(result => {
        if (result.failed) {
          if (finalPreserveOutput) {
            const errorCode = result.exitCode ?? 1
            void resolve({
              stdout: result.stdout || '',
              stderr: result.stderr || '',
              code: errorCode,
              error: getErrorMessage(
                result as unknown as ExecaResultWithError,
                errorCode,
              ),
            })
          } else {
            void resolve({ stdout: '', stderr: '', code: result.exitCode ?? 1 })
          }
        } else {
          void resolve({
            stdout: result.stdout,
            stderr: result.stderr,
            code: 0,
          })
        }
      })
      .catch((error: ExecaError) => {
        logError(error)
        void resolve({ stdout: '', stderr: '', code: 1 })
      })
  })
}
