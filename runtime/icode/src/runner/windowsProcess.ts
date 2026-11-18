import { win32 } from 'node:path'
import type { WindowsProcessIdentity } from './windowsRunnerIdentity.js'

/** Query one held process handle; never infer ownership from an executable name. */
export async function inspectWindowsProcess(pid: number): Promise<WindowsProcessIdentity | null> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required for Runner process inspection')
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) throw new Error('Invalid Windows process PID')
  const { dlopen } = await import('bun:ffi')
  const { windowsProcessUserSid } = await import('./windowsNamedPipe.js')
  const library = dlopen('kernel32.dll', {
    GetLastError: { args: [], returns: 'u32' },
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'u64' },
    GetProcessTimes: { args: ['u64', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
    WaitForSingleObject: { args: ['u64', 'u32'], returns: 'u32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
  })
  const k = library.symbols
  let handle = 0n
  try {
    handle = k.OpenProcess(0x00101000, 0, pid) // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    if (handle === 0n) {
      const code = k.GetLastError()
      if (code === 87) return null
      throw new Error(`Cannot inspect Runner process ${pid} (Win32 ${code})`)
    }
    const state = k.WaitForSingleObject(handle, 0)
    if (state === 0) return null
    if (state !== 258) throw new Error(`Cannot observe Runner process ${pid} (Win32 ${k.GetLastError()})`)
    const created = Buffer.alloc(8)
    if (!k.GetProcessTimes(handle, created, Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8))) {
      throw new Error(`Cannot read Runner process creation time (Win32 ${k.GetLastError()})`)
    }
    return { pid, creationTime: created.readBigUInt64LE().toString(), sid: windowsProcessUserSid(handle) }
  } finally {
    if (handle !== 0n) k.CloseHandle(handle)
    library.close()
  }
}

/** CommandLineToArgvW-compatible quoting; no command shell interprets these arguments. */
export function quoteWindowsArgument(value: string): string {
  if (value.includes('\0')) throw new Error('Windows process arguments must not contain NUL')
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/** Start under the current token, outside an SSH job, with only private log/NUL handles inherited. */
export async function startDetachedWindowsProcess(options: {
  executable: string
  args: readonly string[]
  cwd: string
  logPath: string
}): Promise<number> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required for Runner background startup')
  for (const path of [options.executable, options.cwd, options.logPath]) {
    if (!win32.isAbsolute(path) || path.includes('\0')) throw new Error('Runner startup requires absolute paths without NUL')
  }
  const commandLine = [options.executable, ...options.args].map(quoteWindowsArgument).join(' ')
  if (commandLine.length >= 32767) throw new Error('Runner startup command line exceeds the Windows limit')
  const { dlopen, ptr } = await import('bun:ffi')
  const library = dlopen('kernel32.dll', {
    GetLastError: { args: [], returns: 'u32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    InitializeProcThreadAttributeList: { args: ['ptr', 'u32', 'u32', 'ptr'], returns: 'i32' },
    UpdateProcThreadAttribute: { args: ['ptr', 'u32', 'u64', 'ptr', 'u64', 'ptr', 'ptr'], returns: 'i32' },
    DeleteProcThreadAttributeList: { args: ['ptr'], returns: 'void' },
    CreateProcessW: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'i32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
  })
  const native = library.symbols
  const wide = (value: string) => Buffer.from(value + '\0', 'utf16le')
  const check = (result: number, operation: string) => {
    if (!result) throw new Error(`${operation} failed (Win32 ${native.GetLastError()})`)
  }
  const handles: bigint[] = []
  const own = (handle: number | bigint, operation: string): bigint => {
    const value = BigInt(handle)
    if (value === 0n || value === 0xffffffffffffffffn) throw new Error(`${operation} failed (Win32 ${native.GetLastError()})`)
    handles.push(value)
    return value
  }
  let attributes: Buffer | undefined
  let initialized = false
  try {
    const security = Buffer.alloc(24)
    security.writeUInt32LE(24)
    security.writeUInt32LE(1, 16)
    const log = own(native.CreateFileW(wide(options.logPath), 0x00100004, 7, security, 4, 0x80, 0n), 'Open Runner log')
    const input = own(native.CreateFileW(wide('NUL'), 0x80000000, 3, security, 3, 0x80, 0n), 'Open NUL')
    const required = Buffer.alloc(8)
    native.InitializeProcThreadAttributeList(null, 1, 0, required)
    const bytes = Number(required.readBigUInt64LE())
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 65536) throw new Error('Invalid Windows process attribute size')
    attributes = Buffer.alloc(bytes)
    check(native.InitializeProcThreadAttributeList(attributes, 1, 0, required), 'Initialize process attributes')
    initialized = true
    const inherited = Buffer.alloc(16)
    inherited.writeBigUInt64LE(log)
    inherited.writeBigUInt64LE(input, 8)
    check(native.UpdateProcThreadAttribute(attributes, 0, 0x20002n, inherited, 16n, null, null), 'Limit inherited handles')
    const startup = Buffer.alloc(112)
    startup.writeUInt32LE(startup.length)
    startup.writeUInt32LE(0x100, 60) // STARTF_USESTDHANDLES
    startup.writeBigUInt64LE(input, 80)
    startup.writeBigUInt64LE(log, 88)
    startup.writeBigUInt64LE(log, 96)
    startup.writeBigUInt64LE(BigInt(ptr(attributes)), 104)
    const information = Buffer.alloc(24)
    // BREAKAWAY_FROM_JOB | NO_WINDOW | NEW_PROCESS_GROUP | EXTENDED_STARTUPINFO_PRESENT.
    const flags = 0x01000000 | 0x08000000 | 0x00000200 | 0x00080000
    const started = native.CreateProcessW(wide(options.executable), wide(commandLine), null, null, 1,
      flags, null, wide(options.cwd), startup, information)
    if (!started) {
      throw new Error(`Runner background startup failed (Win32 ${native.GetLastError()}); the SSH job must allow process breakaway`)
    }
    own(information.readBigUInt64LE(), 'Runner process handle')
    own(information.readBigUInt64LE(8), 'Runner thread handle')
    return information.readUInt32LE(16)
  } finally {
    if (initialized && attributes) native.DeleteProcThreadAttributeList(attributes)
    for (const handle of handles.reverse()) native.CloseHandle(handle)
    library.close()
  }
}
