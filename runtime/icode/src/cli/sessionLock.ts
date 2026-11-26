import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname, win32 } from 'node:path'
import { getWindowsLocalPathIssue } from '../../../../src/windowsLocalPath.js'
import { SessionRecoveryError } from './threadRecovery.js'

const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8

const POSIX_EINTR = 4
const POSIX_EWOULDBLOCK = process.platform === 'darwin' ? 35 : 11
const POSIX_F_GETFD = 1
const POSIX_F_SETFD = 2
const POSIX_FD_CLOEXEC = 1

const WIN32_GENERIC_READ_WRITE = 0xc0000000
const WIN32_FILE_SHARE_READ_WRITE = 0x00000003
const WIN32_OPEN_ALWAYS = 4
const WIN32_FILE_ATTRIBUTE_NORMAL_NO_FOLLOW = 0x00000080 | 0x00200000
const WIN32_FILE_TYPE_DISK = 1
const WIN32_FILE_ATTRIBUTE_DIRECTORY = 0x10
const WIN32_FILE_ATTRIBUTE_REPARSE_POINT = 0x400
const WIN32_LOCKFILE_FAIL_IMMEDIATELY = 0x00000001
const WIN32_LOCKFILE_EXCLUSIVE_LOCK = 0x00000002
const WIN32_ERROR_LOCK_VIOLATION = 33

export interface SessionLockHandle {
  readonly lockFile: string
  release(): void
}

interface PosixLockFfi {
  flock(fd: number, operation: number): number
  fcntl(fd: number, cmd: number, arg: number): number
  errno(): number
}

interface Win32LockFfi {
  CreateFileW: (
    lpFileName: Buffer,
    dwDesiredAccess: number,
    dwShareMode: number,
    lpSecurityAttributes: Buffer | null,
    dwCreationDisposition: number,
    dwFlagsAndAttributes: number,
    hTemplateFile: bigint,
  ) => bigint
  CloseHandle: (hObject: bigint) => number
  GetLastError: () => number
  GetFileType: (hFile: bigint) => number
  GetFileInformationByHandle: (hFile: bigint, lpFileInformation: Buffer) => number
  LockFileEx: (
    hFile: bigint,
    dwFlags: number,
    dwReserved: number,
    low: number,
    high: number,
    lpOverlapped: Buffer,
  ) => number
  UnlockFileEx: (
    hFile: bigint,
    dwReserved: number,
    low: number,
    high: number,
    lpOverlapped: Buffer,
  ) => number
}

let cachedPosixFfi: PosixLockFfi | undefined
let cachedWin32Ffi: Win32LockFfi | undefined

async function loadPosixLockFfi(): Promise<PosixLockFfi> {
  if (cachedPosixFfi) return cachedPosixFfi
  const ffi = await import('bun:ffi')
  if (process.platform === 'darwin') {
    const lib = ffi.dlopen('libSystem.B.dylib', {
      flock: { args: ['i32', 'i32'], returns: 'i32' },
      fcntl: { args: ['i32', 'i32', 'i32'], returns: 'i32' },
      __error: { args: [], returns: 'ptr' },
    })
    cachedPosixFfi = {
      flock: (fd, op) => lib.symbols.flock(fd, op),
      fcntl: (fd, cmd, arg) => lib.symbols.fcntl(fd, cmd, arg),
      errno: () => {
        const ptr = lib.symbols.__error()
        return ptr ? ffi.read.i32(ptr, 0) : 0
      },
    }
    return cachedPosixFfi
  }

  for (const candidate of ['libc.so.6', 'libc.so', 'libc.musl-x86_64.so.1', 'libc.musl-aarch64.so.1']) {
    try {
      const lib = ffi.dlopen(candidate, {
        flock: { args: ['i32', 'i32'], returns: 'i32' },
        fcntl: { args: ['i32', 'i32', 'i32'], returns: 'i32' },
        __errno_location: { args: [], returns: 'ptr' },
      })
      cachedPosixFfi = {
        flock: (fd, op) => lib.symbols.flock(fd, op),
        fcntl: (fd, cmd, arg) => lib.symbols.fcntl(fd, cmd, arg),
        errno: () => {
          const ptr = lib.symbols.__errno_location()
          return ptr ? ffi.read.i32(ptr, 0) : 0
        },
      }
      return cachedPosixFfi
    } catch {
      // Try next libc soname.
    }
  }
  throw new SessionRecoveryError(`Unable to load POSIX flock FFI symbols on ${process.platform}`)
}

export function applyPosixCloexecIfSupported(fd: number): void {
  if (process.platform === 'win32' || !cachedPosixFfi) return
  try {
    const flags = cachedPosixFfi.fcntl(fd, POSIX_F_GETFD, 0)
    if (flags >= 0 && (flags & POSIX_FD_CLOEXEC) === 0) {
      cachedPosixFfi.fcntl(fd, POSIX_F_SETFD, flags | POSIX_FD_CLOEXEC)
    }
  } catch {
    // Best-effort hardening when O_CLOEXEC is unavailable in runtime bindings.
  }
}

async function loadWin32LockFfi(): Promise<Win32LockFfi> {
  if (cachedWin32Ffi) return cachedWin32Ffi
  const ffi = await import('bun:ffi')
  const kernel = ffi.dlopen('kernel32.dll', {
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
    GetFileType: { args: ['u64'], returns: 'u32' },
    GetFileInformationByHandle: { args: ['u64', 'ptr'], returns: 'i32' },
    LockFileEx: { args: ['u64', 'u32', 'u32', 'u32', 'u32', 'ptr'], returns: 'i32' },
    UnlockFileEx: { args: ['u64', 'u32', 'u32', 'u32', 'ptr'], returns: 'i32' },
  })
  cachedWin32Ffi = kernel.symbols as unknown as Win32LockFfi
  return cachedWin32Ffi
}

function ensureSafeLockTarget(lockFile: string): void {
  const issue = getWindowsLocalPathIssue(lockFile, lockFile)
  if (issue) {
    throw new SessionRecoveryError(`Unsafe session lock path (${lockFile}): ${issue}`)
  }

  const lockDir = dirname(lockFile)
  try {
    const dirStat = lstatSync(lockDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SessionRecoveryError(`Session lock directory is unsafe: ${lockDir}`)
    }
  } catch (err) {
    if (err instanceof SessionRecoveryError) throw err
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SessionRecoveryError(`Cannot inspect session lock directory (${lockDir}): ${String(err)}`, err)
    }
    mkdirSync(lockDir, { recursive: true, mode: 0o700 })
    const createdStat = lstatSync(lockDir)
    if (createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
      throw new SessionRecoveryError(`Session lock directory is unsafe: ${lockDir}`)
    }
  }

  try {
    const fileStat = lstatSync(lockFile)
    if (fileStat.isSymbolicLink()) {
      throw new SessionRecoveryError(`Session lock file must not be a symbolic link: ${lockFile}`)
    }
    if (!fileStat.isFile()) {
      throw new SessionRecoveryError(`Session lock path is not a regular file: ${lockFile}`)
    }
  } catch (err) {
    if (err instanceof SessionRecoveryError) throw err
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SessionRecoveryError(`Cannot inspect session lock file (${lockFile}): ${String(err)}`, err)
    }
  }
}

export async function acquireSessionLock(lockFile: string): Promise<SessionLockHandle | null> {
  const localLockFile = process.platform === 'win32' ? win32.normalize(lockFile) : lockFile
  if (process.platform === 'win32' && !/^[A-Za-z]:\\/.test(localLockFile)) {
    throw new SessionRecoveryError(`Windows session lock requires an absolute local drive path: ${lockFile}`)
  }
  ensureSafeLockTarget(localLockFile)

  if (process.platform === 'win32') {
    const k = await loadWin32LockFfi()
    // Apply extended-length syntax only to the checked local drive path, at the FFI boundary.
    const pathBuf = Buffer.from(`${win32.toNamespacedPath(localLockFile)}\0`, 'utf16le')
    const handle = k.CreateFileW(
      pathBuf,
      WIN32_GENERIC_READ_WRITE,
      WIN32_FILE_SHARE_READ_WRITE,
      null,
      WIN32_OPEN_ALWAYS,
      WIN32_FILE_ATTRIBUTE_NORMAL_NO_FOLLOW,
      0n,
    )
    if (handle === 0n || handle === 0xffffffffffffffffn) {
      throw new SessionRecoveryError(`Failed to open Windows session lock file (${lockFile}): Win32 ${k.GetLastError()}`)
    }
    try {
      if (k.GetFileType(handle) !== WIN32_FILE_TYPE_DISK) {
        throw new SessionRecoveryError(`Session lock handle is not a disk file: ${lockFile}`)
      }
      const info = Buffer.alloc(52)
      if (!k.GetFileInformationByHandle(handle, info)) {
        throw new SessionRecoveryError(`GetFileInformationByHandle failed for ${lockFile}: Win32 ${k.GetLastError()}`)
      }
      const attrs = info.readUInt32LE(0)
      if ((attrs & (WIN32_FILE_ATTRIBUTE_DIRECTORY | WIN32_FILE_ATTRIBUTE_REPARSE_POINT)) !== 0) {
        throw new SessionRecoveryError(`Windows session lock target must be a regular file without reparse points: ${lockFile}`)
      }
      const overlapped = Buffer.alloc(32)
      const locked = k.LockFileEx(
        handle,
        WIN32_LOCKFILE_EXCLUSIVE_LOCK | WIN32_LOCKFILE_FAIL_IMMEDIATELY,
        0,
        1,
        0,
        overlapped,
      )
      if (!locked) {
        const winErr = k.GetLastError()
        if (winErr === WIN32_ERROR_LOCK_VIOLATION) {
          k.CloseHandle(handle)
          return null
        }
        throw new SessionRecoveryError(`LockFileEx failed for ${lockFile}: Win32 ${winErr}`)
      }
      let released = false
      return {
        lockFile,
        release() {
          if (released) return
          released = true
          try {
            k.UnlockFileEx(handle, 0, 1, 0, overlapped)
          } finally {
            k.CloseHandle(handle)
          }
        },
      }
    } catch (err) {
      k.CloseHandle(handle)
      throw err
    }
  }

  const posix = await loadPosixLockFfi()
  const nodeConstants = constants as Record<string, number>
  const flags = constants.O_CREAT | constants.O_RDWR | (nodeConstants.O_NOFOLLOW ?? 0) | (nodeConstants.O_CLOEXEC ?? 0)
  const fd = openSync(lockFile, flags, 0o600)
  try {
    applyPosixCloexecIfSupported(fd)
    const fdStat = fstatSync(fd)
    const pathStat = lstatSync(lockFile)
    if (
      !fdStat.isFile() ||
      pathStat.isSymbolicLink() ||
      fdStat.dev !== pathStat.dev ||
      fdStat.ino !== pathStat.ino
    ) {
      throw new SessionRecoveryError(`Session lock target identity mismatch: ${lockFile}`)
    }
    if (typeof process.getuid === 'function' && fdStat.uid !== process.getuid()) {
      throw new SessionRecoveryError(`Session lock file is owned by another user: ${lockFile}`)
    }
    if ((fdStat.mode & 0o077) !== 0) {
      throw new SessionRecoveryError(`Session lock file has insecure permissions: ${lockFile}`)
    }

    while (true) {
      const rc = posix.flock(fd, LOCK_EX | LOCK_NB)
      if (rc === 0) break
      const errno = posix.errno()
      if (errno === POSIX_EINTR) continue
      if (errno === POSIX_EWOULDBLOCK) {
        closeSync(fd)
        return null
      }
      throw new SessionRecoveryError(`flock failed for ${lockFile}: errno=${errno}`)
    }

    let released = false
    return {
      lockFile,
      release() {
        if (released) return
        released = true
        try {
          posix.flock(fd, LOCK_UN)
        } catch {
          // Closing fd releases the lock unconditionally.
        } finally {
          try {
            closeSync(fd)
          } catch {
            // Already closed.
          }
        }
      },
    }
  } catch (err) {
    try {
      closeSync(fd)
    } catch {
      // Ignore close error on cleanup path.
    }
    throw err
  }
}
