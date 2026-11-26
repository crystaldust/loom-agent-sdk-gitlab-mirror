import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSdkError, createAgentSession, createSessionManager, resumeAgentSession, type SessionOptions } from '../../src/index.js'
import { ContainerSessionProxy } from '../../src/container/containerSessionProxy.js'
import * as targetVerifier from '../../src/container/targetVerifier.js'
import { normalizePathKey } from '../../src/internalDeps.js'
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
  const publishStagedEvents = vi.fn()
  const session = { getState: () => ({ activeRun, lifecycle: 'ready' }), dispose, publishStagedEvents } as unknown as SessionOwner
  return { session, dispose, publishStagedEvents }
}

afterEach(() => vi.restoreAllMocks())

describe('single-session lifecycle management', () => {
  it.each([
    { rawTarget: null },
    { rawTarget: 'docker' },
    { rawTarget: [] },
    { rawTarget: {} },
    { rawTarget: { kind: 'dokcer' } },
  ])(
    'rejects invalid execution target $rawTarget before replacing or resuming a session',
    async ({ rawTarget }) => {
      const current = fixture()
      const create = vi.spyOn(SessionOwner, 'create').mockResolvedValue(current.session)
      const resume = vi.spyOn(SessionOwner, 'resume').mockResolvedValue({ session: current.session, turns: [], nextCursor: null })
      const manager = createSessionManager()
      await manager.replaceSession(options)
      try {
        const invalid = { ...options, executionTarget: rawTarget as SessionOptions['executionTarget'] }
        const resumeOptions = { ...invalid, sessionId: 'other' }
        const error = { code: 'invalid_config', message: expect.stringContaining('executionTarget') }
        await expect(createAgentSession(invalid)).rejects.toMatchObject(error)
        await expect(resumeAgentSession(resumeOptions)).rejects.toMatchObject(error)
        await expect(manager.replaceSession(invalid)).rejects.toMatchObject(error)
        await expect(manager.resumeSession(resumeOptions)).rejects.toMatchObject(error)
        expect(create).toHaveBeenCalledOnce()
        expect(resume).not.toHaveBeenCalled()
        expect(current.dispose).not.toHaveBeenCalled()
        expect(manager.getSession()).toBe(current.session)
      } finally {
        await manager.dispose()
      }
    },
  )

  it('keeps the current session when a replacement startup was already aborted', async () => {
    const current = fixture()
    const create = vi.spyOn(SessionOwner, 'create').mockResolvedValue(current.session)
    const manager = createSessionManager()
    await manager.replaceSession(options)
    try {
      const controller = new AbortController()
      controller.abort()
      await expect(manager.replaceSession({ ...options, signal: controller.signal }))
        .rejects.toMatchObject({ code: 'session_closed' })
      expect(manager.getSession()).toBe(current.session)
      expect(current.dispose).not.toHaveBeenCalled()
      expect(create).toHaveBeenCalledOnce()
    } finally {
      await manager.dispose()
    }
  })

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

  it.each(['session_not_found', 'session_recovery_failed', 'session_busy'] as const)(
    'keeps the current session when a different resume target fails with %s',
    async (code) => {
      const current = fixture()
      vi.spyOn(SessionOwner, 'create').mockResolvedValue(current.session)
      vi.spyOn(SessionOwner, 'resume').mockRejectedValue(new AgentSdkError(code, 'Resume target unavailable'))
      const manager = createSessionManager()
      await manager.replaceSession(options)
      try {
        await expect(manager.resumeSession({ ...options, sessionId: 'different' })).rejects.toMatchObject({ code })
        expect(current.dispose).not.toHaveBeenCalled()
        expect(manager.getSession()).toBe(current.session)
      } finally {
        await manager.dispose()
      }
    },
  )

  it.each([
    { sameState: false, expected: 'session_not_found' },
    { sameState: true, expected: 'session_recovery_failed' },
  ] as const)('keeps a Docker session open when a same-ID target fails (shared state: $sameState)', async ({ sameState, expected }) => {
    const stateDir = join(tmpdir(), 'loom-manager-current-state')
    const sessionId = 'shared-name'
    const dispose = vi.fn(async () => {})
    const currentTarget = {
      lockedContainerId: 'a'.repeat(64),
      realHostStateDir: stateDir,
      normalizedWorkspaceRoot: '/work',
      hostWorkspaceSourceHash: 'b'.repeat(64),
    }
    const current: ContainerSessionProxy = Object.assign(Object.create(ContainerSessionProxy.prototype), {
      sessionId,
      inFlightRun: null,
      leaseKey: `hostState:${normalizePathKey(stateDir)}\0\0${sessionId}`,
      verifiedTarget: currentTarget,
      getState: () => ({ lifecycle: 'ready', activeRun: null }),
      readResumeHistoryPage: () => undefined,
      dispose,
    })
    vi.spyOn(ContainerSessionProxy, 'create').mockResolvedValue(current)
    const resume = vi.spyOn(ContainerSessionProxy, 'resume')
      .mockRejectedValue(new AgentSdkError(expected, 'Resume target unavailable'))
    vi.spyOn(targetVerifier, 'verifyDockerExecutionTarget').mockResolvedValue({
      ...currentTarget,
      realHostStateDir: sameState ? stateDir : `${stateDir}-other`,
      hostWorkspaceSourceHash: 'c'.repeat(64),
    } as targetVerifier.VerifiedDockerTarget)
    const manager = createSessionManager()
    const dockerOptions: SessionOptions = {
      ...options,
      workspaceRoot: '/work',
      executionTarget: { kind: 'docker', containerId: 'current', mounts: [] },
    }
    await manager.replaceSession(dockerOptions)
    try {
      await expect(manager.resumeSession({
        ...dockerOptions,
        sessionId,
        executionTarget: { kind: 'docker', containerId: 'candidate', mounts: [] },
      })).rejects.toMatchObject({ code: expected })
      if (sameState) expect(resume).not.toHaveBeenCalled()
      else expect(resume.mock.calls[0]?.[1]).toMatchObject({ stageEvents: true })
      expect(dispose).not.toHaveBeenCalled()
      expect(manager.getSession()).toBe(current)
    } finally {
      await manager.dispose()
    }
  })

  it('publishes staged resume events only after the old session is retired', async () => {
    const current = fixture()
    const next = fixture()
    next.publishStagedEvents.mockImplementation(() => {
      expect(current.dispose).toHaveBeenCalledOnce()
    })
    vi.spyOn(SessionOwner, 'create').mockResolvedValue(current.session)
    vi.spyOn(SessionOwner, 'resume').mockImplementation(async (_args, deps) => {
      expect(deps?.stageEvents).toBe(true)
      expect(current.dispose).not.toHaveBeenCalled()
      return { session: next.session, turns: [], nextCursor: null }
    })
    const manager = createSessionManager()
    await manager.replaceSession(options)
    try {
      expect((await manager.resumeSession({ ...options, sessionId: 'different' })).session).toBe(next.session)
      expect(next.publishStagedEvents).toHaveBeenCalledOnce()
      expect(manager.getSession()).toBe(next.session)
    } finally {
      await manager.dispose()
    }
  })

  it('keeps the old session if a run starts while the other journal is opening', async () => {
    const current = fixture()
    const next = fixture()
    const onEvent = vi.fn()
    vi.spyOn(SessionOwner, 'create').mockResolvedValue(current.session)
    vi.spyOn(SessionOwner, 'resume').mockImplementation(async () => {
      vi.spyOn(current.session, 'getState').mockReturnValue({ lifecycle: 'ready', activeRun: { runId: 'new-run' } } as never)
      return { session: next.session, turns: [], nextCursor: null }
    })
    const manager = createSessionManager()
    await manager.replaceSession(options)
    try {
      await expect(manager.resumeSession({ ...options, onEvent, sessionId: 'different' })).rejects.toMatchObject({ code: 'session_busy' })
      expect(manager.getSession()).toBe(current.session)
      expect(current.dispose).not.toHaveBeenCalled()
      expect(next.dispose).toHaveBeenCalledOnce()
      expect(next.publishStagedEvents).not.toHaveBeenCalled()
      expect(onEvent).not.toHaveBeenCalled()
    } finally {
      await manager.dispose()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'rejects a workspace without directory search permission before launching the Runtime',
    async () => {
      const workspaceRoot = mkdtempSync(join(tmpdir(), 'loom-manager-no-search-'))
      chmodSync(workspaceRoot, 0o400)
      const manager = createSessionManager()
      try {
        await expect(manager.replaceSession({ ...options, workspaceRoot })).rejects.toMatchObject({
          code: 'invalid_config', message: expect.stringContaining('workspaceRoot'),
        })
      } finally {
        await manager.dispose()
        chmodSync(workspaceRoot, 0o700)
        rmSync(workspaceRoot, { recursive: true, force: true })
      }
    },
  )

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
