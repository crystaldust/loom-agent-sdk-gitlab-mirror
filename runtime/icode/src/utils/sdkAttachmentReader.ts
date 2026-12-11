import { isAbsolute } from 'node:path'
import { AttachmentReadReplySchema, AttachmentSelectionSchema } from '../../../../src/attachmentProtocol.js'
import { readSdkAttachment } from './sdkAttachmentRead.js'

export async function runSdkAttachmentReader(snapshot: string): Promise<void> {
  const cancellation = new AbortController()
  const stop = () => cancellation.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    if (!isAbsolute(snapshot)) throw new Error('Expected a local attachment snapshot')
    let input = ''
    for await (const chunk of process.stdin) {
      input += chunk.toString()
      if (Buffer.byteLength(input) > 4096) throw new Error('Attachment selection exceeds the control limit')
    }
    const selection = AttachmentSelectionSchema.parse(JSON.parse(input))
    const content = await readSdkAttachment(snapshot, selection, cancellation.signal)
    const reply = AttachmentReadReplySchema.parse({ ok: true, content })
    process.stdout.write(JSON.stringify(reply))
  } catch (error) {
    const reason = error instanceof Error ? error.message.split(snapshot).join('attachment').slice(0, 2048) : 'Attachment read failed'
    process.stdout.write(JSON.stringify({ ok: false, error: reason || 'Attachment read failed' }))
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}
