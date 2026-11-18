import { afterEach, describe, expect, test } from 'bun:test'
import { lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireSessionLock } from './sessionLock.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-lock-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('sessionLock', () => {
  test('enforces exclusive non-blocking contention and keeps lock file on release', async () => {
    const dir = makeTempDir()
    const lockFile = join(dir, 'locks', 'sess-1.lock')

    const lock1 = await acquireSessionLock(lockFile)
    expect(lock1).not.toBeNull()

    const lock2 = await acquireSessionLock(lockFile)
    expect(lock2).toBeNull()

    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import { acquireSessionLock } from ${JSON.stringify(join(import.meta.dir, 'sessionLock.ts'))};
const got = await acquireSessionLock(${JSON.stringify(lockFile)});
console.log(got === null ? 'BUSY' : 'ACQUIRED');`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    expect(out.trim()).toBe('BUSY')

    lock1!.release()
    expect(lstatSync(lockFile).isFile()).toBe(true)

    const lock3 = await acquireSessionLock(lockFile)
    expect(lock3).not.toBeNull()
    lock3!.release()
  })

  test('releases OS lock automatically if holder process crashes/exits', async () => {
    const dir = makeTempDir()
    const lockFile = join(dir, 'locks', 'sess-crash.lock')

    const holder = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import { acquireSessionLock } from ${JSON.stringify(join(import.meta.dir, 'sessionLock.ts'))};
const h = await acquireSessionLock(${JSON.stringify(lockFile)});
if (!h) process.exit(2);
console.log('LOCKED');
await new Promise(() => {});`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )

    const reader = holder.stdout.getReader()
    const first = await reader.read()
    expect(Buffer.from(first.value ?? []).toString('utf8').trim()).toBe('LOCKED')

    expect(await acquireSessionLock(lockFile)).toBeNull()

    holder.kill(9)
    await holder.exited

    const reacquired = await acquireSessionLock(lockFile)
    expect(reacquired).not.toBeNull()
    reacquired!.release()
  })

  test('rejects symlink lock paths', async () => {
    const dir = makeTempDir()
    const realFile = join(dir, 'real.txt')
    const symlinkLock = join(dir, 'sess.lock')
    writeFileSync(realFile, 'x')
    symlinkSync(realFile, symlinkLock)

    await expect(acquireSessionLock(symlinkLock)).rejects.toThrow(/symbolic link/i)
  })
})
