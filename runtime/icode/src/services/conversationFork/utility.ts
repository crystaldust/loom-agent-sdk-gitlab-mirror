import { realpathSync } from 'node:fs'
import type { ConversationForkFailure, ConversationForkResult } from '@loom/host-protocol'
import { forkConversationSnapshot, ConversationSnapshotError } from './snapshot.js'
import { ConversationResourceError } from './resources.js'

/** Archive-only command: stdin is a single bounded request, stdout a single result. */
export async function runConversationFork(): Promise<void> {
  let reply: { ok: true; value: ConversationForkResult } | { ok: false; error: ConversationForkFailure }
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > 8192) throw new ConversationSnapshotError('INVALID', 'Fork request exceeds its size limit')
      chunks.push(bytes)
    }
    const result = await forkConversationSnapshot(realpathSync(process.cwd()).normalize('NFC'), JSON.parse(Buffer.concat(chunks).toString('utf8')))
    reply = { ok: true, value: result }
  } catch (error) {
    reply = { ok: false, error: { code: error instanceof ConversationSnapshotError || error instanceof ConversationResourceError ? error.code : 'IO', message: error instanceof Error ? error.message : 'Fork failed' } }
  }
  // The entrypoint exits immediately afterward; a pipe may still have buffered bytes.
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(JSON.stringify(reply) + '\n', error => error ? reject(error) : resolve())
  })
}
