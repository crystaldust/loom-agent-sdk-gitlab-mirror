import { spawn } from 'node:child_process'
import { dirname } from 'node:path'
import { AttachmentReadReplySchema, MAX_ATTACHMENT_RESPONSE_BYTES, type AttachmentReadReply, type AttachmentSelection } from './attachmentProtocol.js'
import { isNeutralizedRuntimeEnvKey } from './env.js'
import { DETACH_FOR_PROCESS_GROUP, terminateProcessTree } from './processTree.js'
import { resolveRuntimePath } from './runtimeResolver.js'

export async function readAttachmentSnapshot(
  path: string, selection: AttachmentSelection, signal: AbortSignal, runtimePath?: string,
): Promise<AttachmentReadReply> {
  signal.throwIfAborted()
  const executable = resolveRuntimePath(runtimePath)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !isNeutralizedRuntimeEnvKey(key)))
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--sdk-read-attachment', path], {
      cwd: dirname(executable),
      env: { ...env, LOOM_SDK_ATTACHMENT_READER: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      detached: DETACH_FOR_PROCESS_GROUP,
    })
    const buffers: Buffer[] = []
    let bytes = 0
    let failure: Error | undefined
    let termination: Promise<void> | undefined
    const stop = (error: Error) => {
      if (failure) return
      failure = error
      termination = terminateProcessTree(child, { termGraceMs: 1_500 }).catch(() => {
        child.kill('SIGKILL')
      })
    }
    const abort = () => stop(new Error('Attachment read was cancelled or timed out'))
    bounded.addEventListener('abort', abort, { once: true })
    if (bounded.aborted) abort()
    child.stdin.on('error', () => {})
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_ATTACHMENT_RESPONSE_BYTES) stop(new Error('Attachment output exceeds the response budget'))
      if (!failure) buffers.push(chunk)
    })
    child.on('error', () => { failure ??= new Error('Could not start the SDK attachment reader') })
    child.once('close', async code => {
      bounded.removeEventListener('abort', abort)
      await termination
      if (failure || code !== 0) {
        reject(failure ?? new Error('SDK attachment reader exited unexpectedly'))
        return
      }
      try {
        resolve(AttachmentReadReplySchema.parse(JSON.parse(Buffer.concat(buffers).toString('utf8'))))
      } catch {
        reject(new Error('SDK attachment reader returned an invalid result'))
      }
    })
    child.stdin.end(JSON.stringify(selection))
  })
}
