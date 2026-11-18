import { realpathSync } from 'node:fs'
import { SessionChangesBudget, type ReviewResult } from '@loom/host-protocol'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { TurnReviewControl } from './turnReviewControl.js'

const MAX_REQUEST_BYTES = SessionChangesBudget.MAX_SUMMARY_METADATA_BYTES + 4096

/** Hidden archive-only protocol. No model runtime, settings bootstrap, or writer entrypoint is loaded. */
export async function runTurnReviewReader(): Promise<void> {
  const control = new TurnReviewControl({ cwd: realpathSync(process.cwd()), configDir: getClaudeConfigHomeDir(), emit: () => {}, readOnly: true })
  let pending = Buffer.alloc(0)
  try {
    for await (const raw of process.stdin) {
      pending = Buffer.concat([pending, Buffer.isBuffer(raw) ? raw : Buffer.from(raw)])
      if (pending.length > MAX_REQUEST_BYTES && !pending.includes(10)) throw new Error('turn review archive request exceeds budget')
      let newline: number
      while ((newline = pending.indexOf(10)) !== -1) {
        const line = pending.subarray(0, newline)
        pending = pending.subarray(newline + 1)
        if (line.length > MAX_REQUEST_BYTES) throw new Error('turn review archive request exceeds budget')
        let id: string | undefined
        let result: ReviewResult<unknown>
        try {
          const frame = JSON.parse(line.toString('utf8')) as { id?: unknown; request?: unknown }
          if (typeof frame.id !== 'string' || frame.id.length === 0 || frame.id.length > 128 || !frame.request || typeof frame.request !== 'object' || Array.isArray(frame.request)) throw new Error('invalid archive request frame')
          id = frame.id
          result = await control.handle(frame.request as Record<string, unknown>)
        } catch {
          result = { ok: false, error: { code: 'DENIED', message: 'invalid archive request frame' } }
        }
        if (id) await new Promise<void>((resolve, reject) => {
          process.stdout.write(JSON.stringify({ id, result }) + '\n', error => error ? reject(error) : resolve())
        })
      }
      if (pending.length > MAX_REQUEST_BYTES) throw new Error('turn review archive request exceeds budget')
    }
  } finally { await control.dispose() }
}
