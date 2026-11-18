import { dlopen, read, type Pointer } from 'bun:ffi'
import { mkdir, readdir } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { Duplex } from 'node:stream'

// Bun 1.3.11 implements Windows HANDLE adoption in Listener.zig. Its public
// declarations omit fd; the compiled Windows smoke verifies this exact API.
declare module 'bun' {
  function connect(options: { fd: number; socket: SocketHandler<undefined> }): Promise<Socket<undefined>>
}

function loadWindowsApis() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Runner named pipes require Windows x64')
  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    GetLastError: { args: [], returns: 'u32' },
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'u64' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
    LocalFree: { args: ['u64'], returns: 'u64' },
    lstrcpynW: { args: ['ptr', 'u64', 'i32'], returns: 'ptr' },
    GetFileAttributesW: { args: ['ptr'], returns: 'u32' },
    CreateDirectoryW: { args: ['ptr', 'ptr'], returns: 'i32' },
    CreateNamedPipeW: { args: ['ptr', 'u32', 'u32', 'u32', 'u32', 'u32', 'u32', 'ptr'], returns: 'u64' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    CreateEventW: { args: ['ptr', 'i32', 'i32', 'ptr'], returns: 'u64' },
    WaitForSingleObject: { args: ['u64', 'u32'], returns: 'u32' },
    ConnectNamedPipe: { args: ['u64', 'ptr'], returns: 'i32' },
    GetOverlappedResult: { args: ['u64', 'ptr', 'ptr', 'i32'], returns: 'i32' },
    CancelIoEx: { args: ['u64', 'ptr'], returns: 'i32' },
    GetNamedPipeServerProcessId: { args: ['u64', 'ptr'], returns: 'i32' },
    GetNamedPipeClientProcessId: { args: ['u64', 'ptr'], returns: 'i32' },
  })
  const advapi = dlopen('advapi32.dll', {
    OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'i32' },
    GetTokenInformation: { args: ['u64', 'i32', 'ptr', 'u32', 'ptr'], returns: 'i32' },
    ConvertSidToStringSidW: { args: ['u64', 'ptr'], returns: 'i32' },
    ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: ['ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    GetSecurityDescriptorControl: { args: ['u64', 'ptr', 'ptr'], returns: 'i32' },
    GetAclInformation: { args: ['u64', 'ptr', 'u32', 'i32'], returns: 'i32' },
    GetAce: { args: ['u64', 'u32', 'ptr'], returns: 'i32' },
    GetNamedSecurityInfoW: { args: ['ptr', 'u32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'u32' },
  })
  return { kernel, advapi, k: kernel.symbols, a: advapi.symbols }
}

let windowsApis: ReturnType<typeof loadWindowsApis> | undefined
function api() { return windowsApis ??= loadWindowsApis() }
const wide = (text: string) => Buffer.from(text + '\0', 'utf16le')
const delay = () => new Promise<void>(resolve => setTimeout(resolve, 10))
const toError = (error: unknown) => error instanceof Error ? error : new Error(String(error))

function osError(operation: string, code = api().k.GetLastError()): Error {
  return Object.assign(new Error(`${operation} failed (Win32 ${code})`), { code: `WIN32_${code}`, win32Code: code })
}
function check(result: number, operation: string): void { if (!result) throw osError(operation) }
function handle(value: bigint, operation: string): bigint {
  if (value === 0n || value === 0xffffffffffffffffn) throw osError(operation)
  return value
}
function sidString(sidPointer: bigint): string {
  const { k, a } = api()
  const output = Buffer.alloc(8)
  check(a.ConvertSidToStringSidW(sidPointer, output), 'ConvertSidToStringSidW')
  const pointer = output.readBigUInt64LE()
  try {
    const value = Buffer.alloc(512)
    k.lstrcpynW(value, pointer, 256)
    const sid = value.toString('utf16le').split('\0')[0] ?? ''
    if (!/^S-1-\d+(?:-\d+)+$/.test(sid)) throw new Error('Windows returned an invalid user SID')
    return sid
  } finally { k.LocalFree(pointer) }
}
export function windowsProcessUserSid(processHandle: bigint, tokenInformation: 1 | 4 = 1): string {
  const { k, a } = api()
  const tokenOutput = Buffer.alloc(8)
  check(a.OpenProcessToken(processHandle, 8, tokenOutput), 'OpenProcessToken')
  const token = tokenOutput.readBigUInt64LE()
  try {
    const size = Buffer.alloc(4)
    a.GetTokenInformation(token, tokenInformation, null, 0, size)
    const length = size.readUInt32LE()
    if (length < 8 || length > 65536) throw new Error('Windows returned an invalid token size')
    const user = Buffer.alloc(length)
    check(a.GetTokenInformation(token, tokenInformation, user, length, size), 'GetTokenInformation')
    return sidString(user.readBigUInt64LE())
  } finally { k.CloseHandle(token) }
}

export function currentWindowsUserSid(): string { return windowsProcessUserSid(api().k.GetCurrentProcess()) }

function requireCurrentUser(userSid: string): void {
  if (currentWindowsUserSid() !== userSid) throw new Error('Runner endpoint belongs to a different Windows user')
}
function descriptorFor(sid: string, inherited: boolean): bigint {
  const output = Buffer.alloc(8)
  const sddl = `O:${sid}D:P(A;${inherited ? 'OICI' : ''};GA;;;${sid})`
  check(api().a.ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(sddl), 1, output, null), 'ConvertSecurityDescriptor')
  return output.readBigUInt64LE()
}

/** GetAce returned a live pointer owned by the enclosing security descriptor. */
function acePointer(value: bigint): Pointer {
  const address = Number(value)
  if (!Number.isSafeInteger(address) || address <= 0) throw new Error('Windows returned an invalid ACE pointer')
  return address as Pointer
}

function inspectPrivatePath(path: string, userSid: string, allowedOwner: string, root: boolean): boolean {
  const { k, a } = api()
  const filename = wide(path)
  const attributes = k.GetFileAttributesW(filename)
  if (attributes === 0xffffffff) throw osError('GetFileAttributesW')
  if (attributes & 0x400) throw new Error('Runner account tree cannot contain Windows reparse points')
  if (root && !(attributes & 0x10)) throw new Error('Runner account path is not a directory')
  const owner = Buffer.alloc(8), dacl = Buffer.alloc(8), existing = Buffer.alloc(8)
  const error = a.GetNamedSecurityInfoW(filename, 1, 5, owner, null, dacl, null, existing)
  if (error) throw osError('GetNamedSecurityInfoW', error)
  try {
    const ownerSid = sidString(owner.readBigUInt64LE())
    if (ownerSid !== userSid && (root || ownerSid !== allowedOwner)) throw new Error('Runner account path belongs to another Windows user')
    const descriptor = existing.readBigUInt64LE()
    const control = Buffer.alloc(2), revision = Buffer.alloc(4)
    check(a.GetSecurityDescriptorControl(descriptor, control, revision), 'GetSecurityDescriptorControl')
    if (root && !(control.readUInt16LE() & 0x1000)) throw new Error('Runner account directory DACL is not protected')
    const acl = dacl.readBigUInt64LE()
    if (acl === 0n) throw new Error('Runner account path has no private DACL')
    const size = Buffer.alloc(12)
    check(a.GetAclInformation(acl, size, size.length, 2), 'GetAclInformation')
    if (size.readUInt32LE() !== 1) throw new Error('Runner account path must grant access only to the current user')
    const ace = Buffer.alloc(8)
    check(a.GetAce(acl, 0, ace), 'GetAce')
    const pointer = acePointer(ace.readBigUInt64LE())
    const accessMask = read.u32(pointer, 4)
    if (read.u8(pointer) !== 0 || (read.u8(pointer, 1) & 0x08) || read.u16(pointer, 2) < 16
      || (accessMask !== 0x10000000 && accessMask !== 0x001f01ff)
      || sidString(ace.readBigUInt64LE() + 8n) !== userSid) {
      throw new Error('Runner account path DACL is not private to the current user')
    }
    return Boolean(attributes & 0x10)
  } finally { k.LocalFree(existing.readBigUInt64LE()) }
}

/** Existing paths are read-only validated. No ACL propagation or migration. */
export async function ensurePrivateRunnerDirectory(directory: string, options?: { recursive?: boolean }): Promise<void> {
  if (!win32.isAbsolute(directory) || directory.includes('\0')) throw new Error('Runner account directory must be absolute')
  const { k } = api()
  const userSid = currentWindowsUserSid()
  const descriptor = descriptorFor(userSid, true)
  try {
    await mkdir(win32.dirname(directory), { recursive: true })
    const attributes = Buffer.alloc(24)
    attributes.writeUInt32LE(24)
    attributes.writeBigUInt64LE(descriptor, 8)
    if (!k.CreateDirectoryW(wide(directory), attributes)) {
      const error = k.GetLastError()
      if (error !== 183) throw osError('CreateDirectoryW', error)
    }
  } finally { k.LocalFree(descriptor) }
  inspectPrivatePath(directory, userSid, userSid, true)
  if (!options?.recursive) return
  const defaultOwner = windowsProcessUserSid(k.GetCurrentProcess(), 4)
  const visit = async (parent: string): Promise<void> => {
    for (const name of await readdir(parent)) {
      const child = join(parent, name)
      if (inspectPrivatePath(child, userSid, defaultOwner, false)) await visit(child)
    }
  }
  await visit(directory)
}

function validatePipeName(path: string): void {
  if (!/^\\\\\.\\pipe\\loom-runner-[a-f0-9]{64}$/.test(path)) throw new Error('Invalid Runner named pipe path')
}
function createPipe(path: string, userSid: string, first: boolean): bigint {
  const { k } = api()
  const descriptor = descriptorFor(userSid, false)
  try {
    const attributes = Buffer.alloc(24)
    attributes.writeUInt32LE(24)
    attributes.writeBigUInt64LE(descriptor, 8)
    return handle(k.CreateNamedPipeW(wide(path), 0x40000003 | (first ? 0x00080000 : 0),
      0x8, 255, 65536, 65536, 0, attributes), 'CreateNamedPipeW')
  } finally { k.LocalFree(descriptor) }
}

function verifyPeer(pipe: bigint, userSid: string, side: 'server' | 'client'): void {
  const { k } = api()
  const pid = Buffer.alloc(4)
  check(side === 'server' ? k.GetNamedPipeServerProcessId(pipe, pid) : k.GetNamedPipeClientProcessId(pipe, pid), 'GetNamedPipePeerProcessId')
  const processHandle = handle(k.OpenProcess(0x1000, 0, pid.readUInt32LE()), 'OpenProcess')
  try {
    if (windowsProcessUserSid(processHandle) !== userSid) throw new Error('Runner pipe peer belongs to another Windows user')
  } finally { k.CloseHandle(processHandle) }
}

/** Owns pipe + OVERLAPPED until accept completes, including cancelled I/O. */
function pendingAccept(pipe: bigint) {
  const { k } = api()
  let event: bigint
  try { event = handle(k.CreateEventW(null, 1, 0, null), 'CreateEventW') }
  catch (error) { k.CloseHandle(pipe); throw error }
  const overlap = Buffer.alloc(32)
  overlap.writeBigUInt64LE(event, 24)
  const started = k.ConnectNamedPipe(pipe, overlap)
  const initialError = started ? 0 : k.GetLastError()
  let cancelled = false
  let settled = false
  const result = (async (): Promise<bigint | null> => {
    let transferred = false
    try {
      if (!started && initialError !== 535 && initialError !== 997) throw osError('ConnectNamedPipe', initialError)
      if (initialError === 997) {
        // The event return value is the pending/completed signal. Reading
        // LastError on every timer tick also crosses the JS/FFI boundary.
        while (true) {
          const status = k.WaitForSingleObject(event, 0)
          if (status === 0) break
          if (status !== 258) throw osError('WaitForSingleObject', k.GetLastError())
          await delay()
        }
        // CancelIoEx is asynchronous. A signaled event confirms completion
        // even when the connection won the cancellation race; both are ours.
        if (cancelled) return null
        if (!k.GetOverlappedResult(pipe, overlap, Buffer.alloc(4), 0)) {
          const error = k.GetLastError()
          const eventStatus = k.WaitForSingleObject(event, 0)
          throw osError(`GetOverlappedResult (event=${eventStatus}, internal=0x${overlap.readBigUInt64LE().toString(16)})`, error)
        }
      }
      if (cancelled) return null
      transferred = true
      return pipe
    } finally {
      settled = true
      k.CloseHandle(event)
      if (!transferred) k.CloseHandle(pipe)
    }
  })()
  return {
    result,
    cancel() {
      if (settled || cancelled) return
      cancelled = true
      if (!k.CancelIoEx(pipe, overlap)) {
        const error = k.GetLastError()
        if (error !== 1168) throw osError('CancelIoEx', error)
      }
    },
  }
}

class WindowsPipeDuplex extends Duplex {
  private socket: Bun.Socket | undefined
  private nativeClosed = false
  private pendingWrite: { bytes: Buffer; callback: (error?: Error | null) => void } | undefined
  private destroyCallback: ((error?: Error | null) => void) | undefined
  private destroyError: Error | null = null

  static async adopt(pipe: bigint): Promise<WindowsPipeDuplex> {
    const stream = new WindowsPipeDuplex({ allowHalfOpen: false })
    let opening = true
    let earlyError: Error | undefined
    let resolveNativeClose = () => {}
    const nativeClose = new Promise<void>(resolve => { resolveNativeClose = resolve })
    try {
      // Bun owns the HANDLE from this call, including failed connection cleanup.
      stream.socket = await Bun.connect({ fd: Number(pipe), socket: {
        open(socket) { stream.socket = socket },
        data(socket, bytes) { if (!stream.push(Buffer.from(bytes))) socket.pause() },
        drain() { stream.flushWrite() },
        end() { stream.push(null) },
        error(socket, error) {
          if (opening) { earlyError = error; socket.terminate() }
          else stream.destroy(error)
        },
        connectError(socket, error) { earlyError = error; socket.terminate() },
        close() {
          stream.nativeClosed = true
          stream.socket = undefined
          resolveNativeClose()
          if (opening) return
          const pendingWrite = stream.pendingWrite
          stream.pendingWrite = undefined
          pendingWrite?.callback(new Error('Runner pipe closed during write'))
          if (stream.destroyCallback) {
            const done = stream.destroyCallback
            stream.destroyCallback = undefined
            done(stream.destroyError)
          } else stream.destroy()
        },
      } })
      opening = false
      if (earlyError || stream.destroyed || stream.nativeClosed) {
        stream.socket.terminate()
        throw earlyError ?? new Error('Runner pipe closed while opening')
      }
      return stream
    } catch (error) {
      opening = false
      if (!stream.nativeClosed) {
        stream.socket?.terminate()
        await nativeClose
      }
      stream.destroy()
      throw error
    }
  }

  override _read(): void { this.socket?.resume() }
  override _write(bytes: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.pendingWrite = { bytes, callback }
    this.flushWrite()
  }
  private flushWrite(): void {
    const pending = this.pendingWrite
    if (!pending) return
    if (!this.socket) { this.pendingWrite = undefined; pending.callback(new Error('Runner pipe is closed')); return }
    try {
      const written = this.socket.write(pending.bytes)
      if (written < 0 || written > pending.bytes.length) throw new Error('Runner pipe returned an invalid write length')
      if (written < pending.bytes.length) { pending.bytes = pending.bytes.subarray(written); return }
      this.pendingWrite = undefined
      pending.callback()
    } catch (error) { this.pendingWrite = undefined; pending.callback(toError(error)) }
  }
  override _final(callback: (error?: Error | null) => void): void { this.socket?.end(); callback() }
  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (this.nativeClosed || !this.socket) { callback(error); return }
    this.destroyError = error
    this.destroyCallback = callback
    this.socket.terminate()
  }
}

async function closeUnclaimedStream(stream: Duplex): Promise<void> {
  if (stream.closed) return
  await new Promise<void>(resolve => {
    stream.once('close', resolve)
    stream.destroy()
  })
}

export async function listenWindowsNamedPipe(options: {
  path: string; userSid: string
  onConnection(stream: Duplex): void
  onError(error: Error): void
}): Promise<{ close(): Promise<void> }> {
  validatePipeName(options.path)
  requireCurrentUser(options.userSid)
  let pending: ReturnType<typeof pendingAccept> | undefined = pendingAccept(createPipe(options.path, options.userSid, true))
  let closing = false
  const accepting = (async () => {
    try {
      while (!closing) {
        if (!pending) break
        const current = pending
        const accepted = await current.result
        if (pending === current) pending = undefined
        if (accepted === null) break
        let owned = true
        try {
          if (closing) break
          // Keep a listening instance alive before passing the old one to Bun.
          pending = pendingAccept(createPipe(options.path, options.userSid, false))
          try { verifyPeer(accepted, options.userSid, 'client') }
          catch (error) {
            process.stderr.write(`[runner] Rejected pipe connection: ${toError(error).message}\n`)
            continue
          }
          owned = false
          let stream: WindowsPipeDuplex
          try { stream = await WindowsPipeDuplex.adopt(accepted) }
          catch (error) {
            process.stderr.write(`[runner] Pipe connection ended while opening: ${toError(error).message}\n`)
            continue
          }
          if (closing) await closeUnclaimedStream(stream)
          else {
            try { options.onConnection(stream) }
            catch (error) { await closeUnclaimedStream(stream); throw error }
          }
        } finally { if (owned) api().k.CloseHandle(accepted) }
      }
    } catch (error) {
      closing = true
      options.onError(toError(error))
    } finally {
      if (pending) {
        pending.cancel()
        const remaining = await pending.result
        if (remaining !== null) api().k.CloseHandle(remaining)
        pending = undefined
      }
    }
  })()
  // A later close still observes cleanup failure; the callback reports it now.
  void accepting.catch(error => options.onError(toError(error)))
  let closePromise: Promise<void> | undefined
  return {
    close() {
      closing = true
      return closePromise ??= (async () => { pending?.cancel(); await accepting })()
    },
  }
}

export async function connectWindowsNamedPipe(endpoint: { path: string; userSid: string }): Promise<Duplex> {
  validatePipeName(endpoint.path)
  requireCurrentUser(endpoint.userSid)
  const { k } = api()
  const filename = wide(endpoint.path)
  let pipe: bigint
  const deadline = Date.now() + 5000
  while (true) {
    pipe = k.CreateFileW(filename, 0xc0000000, 0, null, 3, 0x40110000, 0n)
    if (pipe !== 0xffffffffffffffffn && pipe !== 0n) break
    const error = k.GetLastError()
    if (error !== 231 || Date.now() >= deadline) throw osError('CreateFileW', error)
    await delay()
  }
  try { verifyPeer(pipe, endpoint.userSid, 'server') }
  catch (error) { k.CloseHandle(pipe); throw error }
  return WindowsPipeDuplex.adopt(pipe)
}
