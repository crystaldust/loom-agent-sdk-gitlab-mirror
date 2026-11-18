import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DirectoryRequests } from '../directoryRequests.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('durable directory request identities', () => {
  it('reuses completed responses and rejects changed request semantics', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loom-dir-requests-')); roots.push(root)
    const store = new DirectoryRequests(root)
    let calls = 0
    const run = () => store.execute('task1', 'turn.send', 'r1', { text: 'one' }, async () => ({ calls: ++calls }))
    expect(await run()).toEqual({ calls: 1 })
    expect(await run()).toEqual({ calls: 1 })
    await expect(store.execute('task1', 'turn.send', 'r1', { text: 'different' }, async () => ({}))).rejects.toThrow('different')
    expect(calls).toBe(1)
  })

  it('deduplicates an in-flight request and never repeats a request interrupted by restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loom-dir-requests-')); roots.push(root)
    const store = new DirectoryRequests(root)
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    let calls = 0
    const first = store.execute('task1', 'turn.send', 'r1', { text: 'one' }, async () => { calls++; await gate; return { ok: true } })
    const second = store.execute('task1', 'turn.send', 'r1', { text: 'one' }, async () => { calls++; return {} })
    const restarted = new DirectoryRequests(root)
    await expect(restarted.execute('task1', 'turn.send', 'r1', { text: 'one' }, async () => { calls++; return {} })).rejects.toThrow('interrupted')
    finish()
    await Promise.all([first, second])
    expect(calls).toBe(1)
  })
})
