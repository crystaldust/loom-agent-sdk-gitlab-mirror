import { createReadStream } from 'fs'
import type { Readable } from 'stream'

export const HOST_LIVENESS_ENV = 'LOOM_INTERNAL_HOST_LIVENESS_FD'

export function watchHostLivenessReader(
  reader: Readable,
  onLost: () => void,
): () => void {
  let active = true
  const lost = (): void => {
    if (!active) return
    active = false
    reader.removeListener('end', lost)
    reader.removeListener('close', lost)
    onLost()
  }
  const removeListeners = (): void => {
    reader.removeListener('end', lost)
    reader.removeListener('close', lost)
    reader.removeListener('error', lost)
  }
  reader.once('end', lost)
  reader.once('close', lost)
  // Keep the error listener after the first terminal event: some stream
  // implementations emit close followed by error, and an unhandled error
  // would crash while shutdown is already in progress.
  reader.on('error', lost)
  return () => {
    active = false
    removeListeners()
  }
}

export function watchHostLiveness({
  fd,
  onLost,
}: {
  fd: number
  onLost: () => void
}): () => void {
  const reader = createReadStream('/dev/null', { fd, autoClose: false })
  reader.resume()
  return watchHostLivenessReader(reader, onLost)
}
