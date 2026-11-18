import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { RunnerV1 } from '@loom/host-protocol'
import { DirectoryRunnerError, runnerErrorMessage } from './directoryErrors.js'

type RequestRecord = RunnerV1.RunnerRequestRecord

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]))
  }
  return value
}

/** An accepted request left on disk after restart is never executed automatically. */
export class DirectoryRequests {
  private readonly inflight = new Map<string, Promise<unknown>>()

  constructor(private readonly tasksDir: string) {}

  async settleAll(): Promise<void> {
    await Promise.allSettled(this.inflight.values())
  }

  async settleTask(taskId: string): Promise<void> {
    const prefix = join(this.tasksDir, taskId) + sep
    await Promise.allSettled([...this.inflight].filter(([file]) => file.startsWith(prefix)).map(([, request]) => request))
  }

  private file(taskId: string, method: string, requestId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(taskId)) throw new DirectoryRunnerError('invalid_task_id', 'Invalid task identifier')
    const name = createHash('sha256').update(`${method}\0${requestId}`).digest('hex')
    return join(this.tasksDir, taskId, 'requests', `${name}.json`)
  }

  private save(file: string, record: RequestRecord): void {
    const tmp = `${file}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(record) + '\n', { mode: 0o600 })
    renameSync(tmp, file)
  }

  async execute(
    taskId: string,
    method: string,
    requestId: string,
    semantics: unknown,
    operation: () => Promise<unknown>,
  ): Promise<unknown> {
    const file = this.file(taskId, method, requestId)
    const fingerprint = createHash('sha256').update(JSON.stringify(canonical(semantics))).digest('hex')
    if (existsSync(file)) {
      const record = RunnerV1.RunnerRequestRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
      if (record.semanticHash !== fingerprint || record.requestId !== requestId || record.method !== method) throw new DirectoryRunnerError('request_conflict', 'Request identifier was already used with different parameters')
      const pending = this.inflight.get(file)
      if (pending) return pending
      if (record.state === 'completed') return record.result
      if (record.state === 'failed') throw new DirectoryRunnerError('request_failed', record.error ?? 'Previous request failed')
      if (record.state === 'accepted') this.save(file, { ...record, state: 'interrupted', updatedAt: Date.now() })
      throw new DirectoryRunnerError('request_interrupted', 'Request was interrupted; inspect its effects before sending a new message')
    }
    mkdirSync(join(this.tasksDir, taskId, 'requests'), { recursive: true, mode: 0o700 })
    const identity = { requestId, method, semanticHash: fingerprint, createdAt: Date.now() }
    this.save(file, { ...identity, state: 'accepted', updatedAt: Date.now() })
    // Schedule after registration so concurrent identical calls join the same operation.
    const promise = Promise.resolve().then(operation).then((result) => {
      this.save(file, { ...identity, state: 'completed', result, updatedAt: Date.now() })
      return result
    }, (error: unknown) => {
      this.save(file, { ...identity, state: 'failed', error: runnerErrorMessage(error), updatedAt: Date.now() })
      throw error
    }).finally(() => { this.inflight.delete(file) })
    this.inflight.set(file, promise)
    return promise
  }
}
