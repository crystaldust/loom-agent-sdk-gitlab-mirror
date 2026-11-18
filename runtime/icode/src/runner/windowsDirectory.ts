import { dlopen } from 'bun:ffi'
import { Data, type RunnerV1 } from '@loom/host-protocol'
import { currentWindowsUserSid } from './windowsNamedPipe.js'

function loadDirectoryApis() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows directory inspection requires Windows x64')
  return dlopen('kernel32.dll', {
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    GetFileInformationByHandle: { args: ['u64', 'ptr'], returns: 'i32' },
    GetFinalPathNameByHandleW: { args: ['u64', 'ptr', 'u32', 'u32'], returns: 'u32' },
    GetLastError: { args: [], returns: 'u32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
  })
}
let directoryApis: ReturnType<typeof loadDirectoryApis> | undefined
const api = () => (directoryApis ??= loadDirectoryApis()).symbols
const wide = (path: string) => Buffer.from(path + '\0', 'utf16le')
const validHandle = (handle: bigint) => handle !== 0n && handle !== 0xffffffffffffffffn

/** The Win32 API returns an extended path; only DOS drive paths are supported. */
export function canonicalWindowsDirectoryPath(finalPath: string): string {
  const nativePath = finalPath.startsWith('\\\\?\\') ? finalPath.slice(4) : finalPath
  return Data.RemoteWindowsPathSchema.parse(nativePath)
}

export function inspectWindowsDirectory(path: string): Extract<RunnerV1.RemoteDirectoryIdentity, { platform: 'win32' }>
  & { readable: true; writable: boolean } {
  Data.RemoteWindowsPathSchema.parse(path)
  const k = api()
  // Read/list and write-create capabilities are checked by Windows ACLs without
  // creating a probe file. fs.access on Windows does not check directory ACLs.
  const opened = k.CreateFileW(wide(path), 0x81, 7, null, 3, 0x02000000, 0n)
  if (!validHandle(opened)) throw new Error(`Cannot read remote directory (Win32 ${k.GetLastError()})`)
  try {
    const information = Buffer.alloc(52)
    if (!k.GetFileInformationByHandle(opened, information)) throw new Error(`Cannot inspect remote directory (Win32 ${k.GetLastError()})`)
    if (!(information.readUInt32LE() & 0x10)) throw new Error('Path is not a directory')
    const filename = Buffer.alloc(4097 * 2)
    const length = k.GetFinalPathNameByHandleW(opened, filename, 4097, 0)
    if (!length) throw new Error(`Cannot resolve remote directory (Win32 ${k.GetLastError()})`)
    if (length >= 4097) throw new Error('Remote directory path exceeds the protocol limit')
    const remoteCwd = canonicalWindowsDirectoryPath(filename.toString('utf16le', 0, length * 2))
    const writeHandle = k.CreateFileW(wide(remoteCwd), 0x6, 7, null, 3, 0x02000000, 0n)
    let writable = validHandle(writeHandle)
    if (writable) k.CloseHandle(writeHandle)
    else {
      const code = k.GetLastError()
      if (code !== 5 && code !== 19) throw new Error(`Cannot inspect remote directory write access (Win32 ${code})`)
      writable = false
    }
    return { platform: 'win32', sid: currentWindowsUserSid(), remoteCwd, readable: true, writable }
  } finally { k.CloseHandle(opened) }
}
