import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Data } from '@loom/host-protocol'
import { z } from 'zod'

const identitySchema = z.object({
  pid: z.number().int().positive().max(0xffffffff),
  creationTime: z.string().regex(/^[1-9][0-9]{0,19}$/).refine(value => BigInt(value) <= 0xffffffffffffffffn),
  sid: z.string().refine(value => Data.WindowsSidSchema.safeParse(value).success, 'Expected a Windows SID'),
}).strict()
const recordSchema = identitySchema.extend({ schemaVersion: z.literal(1) }).strict()
export type WindowsProcessIdentity = z.infer<typeof identitySchema>
export type InspectWindowsProcess = (pid: number) => Promise<WindowsProcessIdentity | null>
export type WindowsRunnerOwner =
  | { kind: 'missing' | 'stale' }
  | { kind: 'alive'; identity: WindowsProcessIdentity }
  | { kind: 'publishing' }
  | { kind: 'unknown'; reason: string }

export const windowsRunnerIdentityPath = (accountDir: string) => join(accountDir, 'runner.identity.json')
function optionalText(path: string): string | undefined {
  try { return readFileSync(path, 'utf8') }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** A PID alone is never evidence that a living process belongs to this account. */
export async function readWindowsRunnerOwner(accountDir: string, userSid: string, inspect: InspectWindowsProcess,
  readText: (path: string) => string | undefined = optionalText): Promise<WindowsRunnerOwner> {
  try {
    const recordText = readText(windowsRunnerIdentityPath(accountDir))
    const pidText = readText(join(accountDir, 'runner.pid'))?.trim()
    // Writers publish identity first. Reading it on both sides of the PID
    // prevents an old/missing identity plus a newly published PID being
    // mistaken for stable legacy or corrupt state.
    if (recordText !== readText(windowsRunnerIdentityPath(accountDir))) return { kind: 'publishing' }
    if (recordText === undefined && pidText === undefined) return { kind: 'missing' }
    if (pidText !== undefined && (!/^[1-9][0-9]*$/.test(pidText) || !Number.isSafeInteger(Number(pidText)))) {
      throw new Error('Invalid existing Runner PID')
    }
    if (recordText === undefined) {
      if (pidText === undefined) return { kind: 'missing' }
      if (await inspect(Number(pidText)) === null) return { kind: 'stale' }
      throw new Error('Existing live Runner PID has no creation identity; refusing automatic replacement')
    }
    const record = recordSchema.parse(JSON.parse(recordText))
    if (record.sid !== userSid) throw new Error('Runner process identity belongs to a different Windows user')
    const actual = await inspect(record.pid)
    if (actual && actual.creationTime === record.creationTime && (actual.pid !== record.pid || actual.sid !== record.sid)) {
      throw new Error('Live Runner creation identity has an unexpected PID or Windows user')
    }
    const matches = actual !== null && actual.pid === record.pid
      && actual.creationTime === record.creationTime && actual.sid === record.sid
    // The identity is atomically published before the compatibility PID file.
    // Other launchers may observe this short interval, but must not spawn then.
    if (pidText === undefined) return matches ? { kind: 'publishing' } : { kind: 'stale' }
    if (Number(pidText) !== record.pid) {
      if (matches) return { kind: 'publishing' }
      throw new Error('Runner PID and creation identity disagree; refusing automatic replacement')
    }
    return matches ? { kind: 'alive', identity: record } : { kind: 'stale' }
  } catch (error) {
    return { kind: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Called only while holding the account lease, before journal recovery writes. */
export async function requireWindowsRunnerVacant(options: {
  accountDir: string; userSid: string; inspect: InspectWindowsProcess
  assertEndpointAbsent(): Promise<void>
}): Promise<void> {
  const owner = await readWindowsRunnerOwner(options.accountDir, options.userSid, options.inspect)
  if (owner.kind === 'alive') throw new Error(`Runner PID ${owner.identity.pid} is still alive; refusing to replace its endpoint`)
  if (owner.kind === 'unknown') throw new Error(owner.reason)
  if (owner.kind === 'publishing') throw new Error('Runner creation identity is being published; retry after startup completes')
  await options.assertEndpointAbsent()
}

/** The lease holder publishes FILETIME losslessly; old clients retain their plain PID file. */
export function writeWindowsRunnerOwner(accountDir: string, identity: WindowsProcessIdentity,
  writeText: (path: string, text: string, options: { flag?: 'wx'; mode: number }) => void = writeFileSync): void {
  const record = recordSchema.parse({ ...identity, schemaVersion: 1 })
  const target = windowsRunnerIdentityPath(accountDir)
  const temporary = `${target}.${randomUUID()}.tmp`
  const pidTarget = join(accountDir, 'runner.pid')
  const pidTemporary = `${pidTarget}.${randomUUID()}.tmp`
  try {
    writeText(temporary, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(temporary, target)
    writeText(pidTemporary, `${record.pid}\n`, { flag: 'wx', mode: 0o600 })
    renameSync(pidTemporary, pidTarget)
  } finally {
    rmSync(temporary, { force: true })
    rmSync(pidTemporary, { force: true })
  }
}
