import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionManager, type SessionOptions } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const options: SessionOptions = {
  workspaceRoot: process.cwd(),
  persistence: 'disabled',
  model: {
    protocol: 'anthropic-messages',
    baseUrl: 'http://127.0.0.1/anthropic',
    model: 'fixture',
    apiKey: 'fixture-key',
    maxContextTokens: 1000,
    maxOutputTokens: 100,
  },
  onEvent: () => {},
}

function fixture(activeRun: object | null = null) {
  const dispose = vi.fn(async () => {})
  const session = { getState: () => ({ activeRun, lifecycle: 'ready' }), dispose } as unknown as SessionOwner
  return { session, dispose }
}

afterEach(() => vi.restoreAllMocks())

describe('single-session lifecycle management', () => {
  it('keeps the current session for invalid options or an in-flight run', async () => {
    const { session, dispose } = fixture({ runId: 'run' })
    const create = vi.spyOn(SessionOwner, 'create').mockResolvedValue(session)
    const manager = createSessionManager()
    await manager.replaceSession(options)
    await expect(manager.replaceSession({ ...options, model: { ...options.model, baseUrl: 'bad-url' } }))
      .rejects.toMatchObject({ code: 'invalid_config' })
    await expect(manager.replaceSession({ ...options, outputDir: process.execPath }))
      .rejects.toMatchObject({ code: 'invalid_config' })
    await expect(manager.replaceSession(options)).rejects.toMatchObject({ code: 'session_busy' })
    expect(manager.getSession()).toBe(session)
    expect(create).toHaveBeenCalledTimes(1)
    expect(dispose).not.toHaveBeenCalled()
    await manager.closeSession()
    expect(manager.getSession()).toBeUndefined()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('waits for confirmed closure before replacing and stays usable after a startup failure', async () => {
    const first = fixture()
    const next = fixture()
    const create = vi.spyOn(SessionOwner, 'create')
      .mockResolvedValueOnce(first.session)
      .mockImplementationOnce(async () => {
        expect(first.dispose).toHaveBeenCalledOnce()
        throw new Error('startup failed')
      })
      .mockResolvedValueOnce(next.session)
    const manager = createSessionManager()
    await manager.replaceSession(options)
    await expect(manager.replaceSession(options)).rejects.toThrow('startup failed')
    expect(manager.getSession()).toBeUndefined()
    await expect(manager.replaceSession(options)).resolves.toBe(next.session)
    await manager.dispose()
    expect(create).toHaveBeenCalledTimes(3)
    expect(next.dispose).toHaveBeenCalledOnce()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves the current session open if a new output directory cannot be created',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'loom-manager-output-'))
      const parent = join(root, 'read-only')
      const danglingParent = join(root, 'dangling')
      const { session, dispose } = fixture()
      const create = vi.spyOn(SessionOwner, 'create').mockResolvedValue(session)
      const manager = createSessionManager()
      mkdirSync(parent, { mode: 0o555 })
      symlinkSync(join(root, 'unavailable'), danglingParent, 'dir')
      try {
        await manager.replaceSession(options)
        const outputDir = join(parent, 'missing', 'artifacts')
        await expect(manager.replaceSession({ ...options, outputDir })).rejects.toMatchObject({ code: 'invalid_config' })
        await expect(manager.replaceSession({ ...options, outputDir: join(danglingParent, 'artifacts') }))
          .rejects.toMatchObject({ code: 'invalid_config' })
        expect(create).toHaveBeenCalledOnce()
        expect(dispose).not.toHaveBeenCalled()
        expect(manager.getSession()).toBe(session)
      } finally {
        await manager.dispose()
        chmodSync(parent, 0o755)
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  it('reaps a late startup during shutdown and shares the shutdown promise', async () => {
    const late = fixture()
    let finishStartup!: (session: SessionOwner) => void
    const startup = new Promise<SessionOwner>((resolve) => { finishStartup = resolve })
    const create = vi.spyOn(SessionOwner, 'create').mockReturnValue(startup)
    const manager = createSessionManager()
    const starting = manager.replaceSession(options)
    const rejected = expect(starting).rejects.toMatchObject({ code: 'session_closed' })
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await expect(manager.replaceSession(options)).rejects.toMatchObject({ code: 'session_busy' })
    const closing = manager.dispose()
    expect(manager.dispose()).toBe(closing)
    expect(manager.getSession()).toBeUndefined()
    await expect(manager.replaceSession(options)).rejects.toMatchObject({ code: 'session_closed' })
    finishStartup(late.session)
    await rejected
    await closing
    expect(late.dispose).toHaveBeenCalledOnce()
  })

  it('reports a failed shutdown and retries disposal of the same instance', async () => {
    const { session, dispose } = fixture()
    dispose.mockRejectedValueOnce(new Error('Runtime still alive'))
    vi.spyOn(SessionOwner, 'create').mockResolvedValue(session)
    const manager = createSessionManager()
    await manager.replaceSession(options)
    await expect(manager.dispose()).rejects.toThrow('Runtime still alive')
    expect(manager.getSession()).toBeUndefined()
    await expect(manager.dispose()).resolves.toBeUndefined()
    expect(dispose).toHaveBeenCalledTimes(2)
  })
})
