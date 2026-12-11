import { EventEmitter, once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { SDK_ATTACHMENT_CAPABILITY } from '../../src/attachmentProtocol.js'
import { AttachmentStore } from '../../src/attachmentStore.js'
import { HostLlmProxy } from '../../src/container/hostLlmProxy.js'
import {
  canonicalizeHostWorkspaceIdentity,
  doHostMountSourcesMatch,
  getContainerMountSpecs as buildContainerMountSpecs,
  resolveDeepestMount,
} from '../../src/container/mountUtils.js'
import { PriorityNdjsonWriter } from '../../src/container/priorityWriter.js'
import { DockerCliAdapter, type ContainerExecSpawnOptions, type ContainerRuntimeAdapter, type InspectedContainerInfo, type InspectedImageInfo } from '../../src/container/runtimeAdapter.js'
import { verifyAndMapContainerArtifactOnHost, verifyDockerExecutionTarget } from '../../src/container/targetVerifier.js'
import { verifyOrPersistWorkspaceBinding } from '../../src/container/workspaceBinding.js'
import { ContainerBridgeServer } from '../../src/container/bridgeServer.js'
import {
  checkDockerWorkspaceOnTarget,
  ContainerSessionProxy,
  deleteContainerPersistedSession,
  getContainerOrHostSessionMessages,
  hasContainerOrHostPersistedSession,
  listContainerOrHostSessions,
  listContainerSkills,
} from '../../src/container/containerSessionProxy.js'
import { AgentSdkError } from '../../src/errors.js'
import { computeProjectKey, deriveSdkStoragePathsFromLoomRoot, getSessionJournalPath, realpathCanonical } from '../../src/internalDeps.js'
import { JOURNAL_FORMAT, JOURNAL_VERSION } from '../../src/journalSchema.js'
import { deletePersistedSessionState } from '../../src/sessionOwner.js'
import type { SessionOptions } from '../../src/types.js'
import { SDK_VERSION } from '../../src/version.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathCanonical(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

const LOCKED_HEX_ID = 'a'.repeat(64)

function createMockBundleDir(parent: string): string {
  const bundleDir = join(parent, 'bundle')
  mkdirSync(bundleDir, { recursive: true })
  for (const name of ['loom-bridge', 'loom-runtime', 'rg']) {
    const p = join(bundleDir, name)
    writeFileSync(p, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(p, 0o755)
  }
  return realpathCanonical(bundleDir)
}

function makeFakeAdapter(options: {
  container?: Partial<InspectedContainerInfo>
  image?: Partial<InspectedImageInfo>
  onSpawn?: (opts: ContainerExecSpawnOptions) => ChildProcess
}): ContainerRuntimeAdapter {
  return {
    async inspectContainer() {
      return {
        id: LOCKED_HEX_ID,
        imageId: 'sha256:' + 'b'.repeat(64),
        platform: 'linux',
        running: true,
        paused: false,
        restarting: false,
        mounts: [],
        ...options.container,
      }
    },
    async inspectImage() {
      return {
        id: 'sha256:' + 'b'.repeat(64),
        os: 'linux',
        architecture: 'amd64',
        ...options.image,
      }
    },
    async spawnExec(spawnOpts) {
      if (!options.onSpawn) throw new Error('spawnExec not implemented in mock')
      return options.onSpawn(spawnOpts)
    },
  }
}

class FakeChildProcess extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killedSignals: Array<NodeJS.Signals | number | undefined> = []
  stdio = [this.stdin, this.stdout, this.stderr]

  kill(sig?: NodeJS.Signals | number): boolean {
    this.killedSignals.push(sig)
    this.signalCode = typeof sig === 'string' ? sig : 'SIGKILL'
    this.emit('exit', null, this.signalCode)
    this.emit('close', null, this.signalCode)
    return true
  }

  fail(): void {
    this.exitCode = 1
    this.emit('exit', 1, null)
    this.emit('close', 1, null)
  }
}

describe('Docker CLI adapter', () => {
  it.skipIf(process.platform === 'win32')('launches the bridge from / for non-root Docker exec users', async () => {
    const docker = join(makeTempDir('loom-docker-cli-'), 'docker')
    writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })

    const child = await new DockerCliAdapter(docker).spawnExec({
      containerId: LOCKED_HEX_ID,
      user: '1000:1000',
      env: {},
      command: '/opt/loom/loom-bridge',
    })
    const closed = once(child, 'close')
    child.stdin?.end()
    let output = ''
    for await (const chunk of child.stdout!) output += chunk.toString()

    expect(await closed).toEqual([0, null])
    expect(output.trim().split('\n')).toEqual([
      'exec', '-i', '--workdir', '/', '-u', '1000:1000', '--', LOCKED_HEX_ID, '/opt/loom/loom-bridge',
    ])
  })
})

describe('Container mount planning and cross-platform matching', () => {
  it('plans read-only sdk-bundle and read-write sdk-state mounts and resolves asar unpacked bundles', () => {
    const root = makeTempDir('loom-mount-plan-')
    const unpackedPkg = join(root, 'app.asar.unpacked', 'node_modules', '@loom', 'agent-sdk')
    const bundleDir = join(unpackedPkg, 'bin', 'linux-x64')
    mkdirSync(bundleDir, { recursive: true })
    for (const file of ['loom-bridge', 'loom-runtime', 'rg']) {
      writeFileSync(join(bundleDir, file), '#!/bin/sh\n', { mode: 0o755 })
      chmodSync(join(bundleDir, file), 0o755)
    }
    const hostStateDir = join(root, 'state-loom')
    mkdirSync(hostStateDir, { recursive: true })

    const asarPkg = join(root, 'app.asar', 'node_modules', '@loom', 'agent-sdk')
    const specs = buildContainerMountSpecs(
      { targetArch: 'x64', hostStateDir },
      { packageRoot: asarPkg },
    )
    expect(specs).toEqual([
      {
        source: bundleDir,
        target: '/opt/loom',
        readOnly: true,
        purpose: 'sdk-bundle',
      },
      {
        source: hostStateDir,
        target: '/var/loom-home/.loom',
        readOnly: false,
        purpose: 'sdk-state',
      },
    ])
  })

  it('matches Windows Docker Desktop WSL2 mount paths and macOS /private symlinks', () => {
    expect(doHostMountSourcesMatch('D:\\Projects\\tb3_ws', '/run/desktop/mnt/host/d/Projects/tb3_ws', 'win32')).toBe(true)
    expect(doHostMountSourcesMatch('D:\\Projects\\tb3_ws', '/mnt/d/Projects/tb3_ws', 'win32')).toBe(true)
    expect(doHostMountSourcesMatch('D:\\Projects\\other', '/run/desktop/mnt/host/d/Projects/tb3_ws', 'win32')).toBe(false)

    expect(doHostMountSourcesMatch('/var/folders/ws', '/private/var/folders/ws', 'darwin')).toBe(true)
  })
})

describe('TargetVerifier two-step inspect, deepest mount, and bundle protection', () => {
  it('locks immutable 64-char container ID, verifies image architecture, and enforces read-only bundle mount', async () => {
    const root = makeTempDir('loom-verify-')
    const hostWs = join(root, 'ros2_ws')
    mkdirSync(hostWs, { recursive: true })
    const bundleDir = createMockBundleDir(root)

    // Writable /opt/loom must be rejected!
    await expect(verifyDockerExecutionTarget({
      target: {
        kind: 'docker',
        containerId: 'my-container',
        mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
      },
      workspaceRoot: '/ros2_ws',
      explicitBundleDir: bundleDir,
      adapter: makeFakeAdapter({
        container: {
          mounts: [
            { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: true },
            { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
          ],
        },
      }),
    })).rejects.toMatchObject({ code: 'runtime_unavailable' })

    // Wrong image architecture (e.g. arm64 when container is x64? Wait: image architecture '386' unsupported)
    await expect(verifyDockerExecutionTarget({
      target: {
        kind: 'docker',
        containerId: 'my-container',
        mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
      },
      workspaceRoot: '/ros2_ws',
      explicitBundleDir: bundleDir,
      adapter: makeFakeAdapter({
        image: { architecture: '386' },
        container: {
          mounts: [
            { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
            { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
          ],
        },
      }),
    })).rejects.toMatchObject({ code: 'runtime_unavailable' })

    // Valid configuration locks 64-char ID
    const verified = await verifyDockerExecutionTarget({
      target: {
        kind: 'docker',
        containerId: 'friendly-name',
        mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
        workingDirectory: '/ros2_ws/src/pkg',
      },
      workspaceRoot: '/ros2_ws',
      explicitBundleDir: bundleDir,
      adapter: makeFakeAdapter({
        container: {
          mounts: [
            { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
            { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
          ],
        },
      }),
    })
    expect(verified.lockedContainerId).toBe(LOCKED_HEX_ID)
    expect(verified.targetArch).toBe('x64')
    expect(verified.normalizedWorkingDirectory).toBe('/ros2_ws/src/pkg')
  })

  it('rejects workingDirectory outside workspaceRoot and reserved container env keys', async () => {
    const root = makeTempDir('loom-verify-env-')
    const hostWs = join(root, 'ws')
    mkdirSync(hostWs, { recursive: true })
    const bundleDir = createMockBundleDir(root)

    await expect(verifyDockerExecutionTarget({
      target: {
        kind: 'docker',
        containerId: LOCKED_HEX_ID,
        mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
        workingDirectory: '/opt/outside',
      },
      workspaceRoot: '/ros2_ws',
      explicitBundleDir: bundleDir,
      adapter: makeFakeAdapter({}),
    })).rejects.toMatchObject({ code: 'invalid_config' })

    for (const forbiddenKey of ['HOME', 'IS_SANDBOX', 'LOOM_CONFIG_DIR', 'HTTPS_PROXY']) {
      await expect(verifyDockerExecutionTarget({
        target: {
          kind: 'docker',
          containerId: LOCKED_HEX_ID,
          mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
          env: { [forbiddenKey]: 'bad' },
        },
        workspaceRoot: '/ros2_ws',
        explicitBundleDir: bundleDir,
        adapter: makeFakeAdapter({}),
      })).rejects.toMatchObject({ code: 'invalid_config' })
    }
  })

  it('uses deepest mount resolution to block artifacts shadowed by an inner Docker volume', async () => {
    const root = makeTempDir('loom-deepest-artifact-')
    const hostWs = join(root, 'ros2_ws')
    const staleHostInstall = join(hostWs, 'install')
    const validHostOut = join(hostWs, 'out')
    mkdirSync(staleHostInstall, { recursive: true })
    mkdirSync(validHostOut, { recursive: true })

    // Even though a stale file with identical size exists on host under /ros2_ws/install/libfoo.so,
    // /ros2_ws/install inside the container is shadowed by a Docker volume!
    const staleHostFile = join(staleHostInstall, 'libfoo.so')
    const validHostFile = join(validHostOut, 'report.txt')
    writeFileSync(staleHostFile, 'stale-so-content')
    writeFileSync(validHostFile, 'fresh-report')

    const bundleDir = createMockBundleDir(root)
    const verified = await verifyDockerExecutionTarget({
      target: {
        kind: 'docker',
        containerId: LOCKED_HEX_ID,
        mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
      },
      workspaceRoot: '/ros2_ws',
      explicitBundleDir: bundleDir,
      adapter: makeFakeAdapter({
        container: {
          mounts: [
            { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
            { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
            { type: 'volume', source: '/var/lib/docker/volumes/shadow/_data', destination: '/ros2_ws/install', rw: true },
          ],
        },
      }),
    })

    const deepest = resolveDeepestMount(verified.allContainerMounts, '/ros2_ws/install/libfoo.so')
    expect(deepest?.destination).toBe('/ros2_ws/install')
    expect(deepest?.type).toBe('volume')

    const shadowedCheck = verifyAndMapContainerArtifactOnHost({
      verifiedTarget: verified,
      realContainerPath: '/ros2_ws/install/libfoo.so',
      expectedSize: Buffer.byteLength('stale-so-content'),
    })
    expect(shadowedCheck.ok).toBe(false)

    // Symlink escape on host must also fail
    const hostLink = join(validHostOut, 'link.txt')
    const outsideFile = join(root, 'secret.txt')
    writeFileSync(outsideFile, 'secret')
    symlinkSync(outsideFile, hostLink)
    const symlinkCheck = verifyAndMapContainerArtifactOnHost({
      verifiedTarget: verified,
      realContainerPath: '/ros2_ws/out/link.txt',
      expectedSize: Buffer.byteLength('secret'),
    })
    expect(symlinkCheck.ok).toBe(false)

    // Valid exported bind file succeeds and maps to host path
    const validCheck = verifyAndMapContainerArtifactOnHost({
      verifiedTarget: verified,
      realContainerPath: '/ros2_ws/out/report.txt',
      expectedSize: Buffer.byteLength('fresh-report'),
    })
    expect(validCheck).toEqual({
      ok: true,
      hostPath: validHostFile,
      containerPath: '/ros2_ws/out/report.txt',
    })
  })
})

describe('Docker workspace preflight', () => {
  function fixture(onSpawn?: (child: FakeChildProcess) => void) {
    const root = makeTempDir('loom-workspace-check-')
    const bundleDir = createMockBundleDir(root)
    const hostWs = join(root, 'workspace')
    const workDir = join(hostWs, 'src')
    const outputDir = join(hostWs, 'build', 'output')
    const setupMarker = join(root, 'setup-ran')
    const setupScript = join(root, 'setup.sh')
    mkdirSync(workDir, { recursive: true })
    writeFileSync(setupScript, `touch "${setupMarker}"\n`)
    const child = new FakeChildProcess()
    const adapter = makeFakeAdapter({
      container: {
        mounts: [
          { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
          { type: 'bind', source: hostWs, destination: hostWs, rw: true },
        ],
      },
      onSpawn: (opts) => {
        expect(opts.containerId).toBe(LOCKED_HEX_ID)
        expect(opts.user).toBe('1000:1000')
        if (onSpawn) {
          onSpawn(child)
        } else {
          const server = new ContainerBridgeServer({
            input: child.stdin,
            output: child.stdout,
            bundleDir,
            homeDir: join(root, 'state'),
            onShutdownComplete: () => {
              child.exitCode = 0
              child.emit('exit', 0, null)
              child.emit('close', 0, null)
            },
          })
          server.start()
        }
        return child as unknown as ChildProcess
      },
    })
    return {
      root, hostWs, child, setupMarker,
      input: {
        outputDir,
        executionTarget: {
          kind: 'docker' as const,
          containerId: 'target-name',
          user: '1000:1000',
          mounts: [{ hostPath: hostWs, containerPath: hostWs }],
          workingDirectory: workDir,
          setupScript,
          networkMode: 'host-proxy' as const,
        },
      },
      deps: { adapter, explicitBundleDir: bundleDir },
    }
  }

  it('checks the pinned container and accessible paths without running setup or creating output', async () => {
    const f = fixture()
    await expect(checkDockerWorkspaceOnTarget(f.input, f.deps)).resolves.toEqual({
      containerId: LOCKED_HEX_ID,
      sdkVersion: SDK_VERSION,
    })
    expect(existsSync(f.setupMarker)).toBe(false)
    expect(existsSync(join(f.hostWs, 'build'))).toBe(false)
    expect(f.child.exitCode).toBe(0)
  })

  it('allows projects without an output directory', async () => {
    const f = fixture()
    await expect(checkDockerWorkspaceOnTarget({
      executionTarget: f.input.executionTarget,
      workspaceRoot: f.hostWs,
    }, f.deps)).resolves.toMatchObject({ containerId: LOCKED_HEX_ID })
    expect(f.child.exitCode).toBe(0)
  })

  it('rejects inaccessible working and redirected output paths and still closes the Bridge', async () => {
    const missing = fixture()
    await expect(checkDockerWorkspaceOnTarget({
      ...missing.input,
      executionTarget: { ...missing.input.executionTarget, workingDirectory: join(missing.hostWs, 'missing') },
    }, missing.deps)).rejects.toMatchObject({ code: 'runtime_unavailable', message: expect.stringContaining('workingDirectory') })
    expect(missing.child.exitCode).toBe(0)

    const redirected = fixture()
    symlinkSync(redirected.root, join(redirected.hostWs, 'build'))
    await expect(checkDockerWorkspaceOnTarget(redirected.input, redirected.deps))
      .rejects.toMatchObject({ code: 'runtime_unavailable', message: expect.stringContaining('outputDir') })
    expect(redirected.child.exitCode).toBe(0)
  })

  it('enforces the same working directory checks when starting a session', async () => {
    const f = fixture()
    const workingDirectory = join(f.hostWs, 'missing')
    await expect(ContainerSessionProxy.create({
      ...f.input,
      workspaceRoot: f.hostWs,
      executionTarget: { ...f.input.executionTarget, workingDirectory },
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'http://127.0.0.1:1',
        model: 'fixture',
        apiKey: 'fixture',
        maxContextTokens: 1000,
        maxOutputTokens: 100,
      },
      onEvent: () => {},
    }, f.deps)).rejects.toMatchObject({
      code: 'runtime_unavailable',
      message: expect.stringContaining('cannot access workingDirectory'),
    })
    expect(f.child.exitCode).toBe(0)
  })

  it('rejects a mismatched Bridge version before checking workspace paths', async () => {
    const methods: string[] = []
    const f = fixture((child) => {
      child.stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          const { id, method } = JSON.parse(line)
          methods.push(method)
          child.stdout.write(JSON.stringify({
            kind: 'res', id, ok: true,
            result: { protocolVersion: 'v1', sdkVersion: '0.0.0', capabilities: [], platform: 'linux', arch: 'x64' },
          }) + '\n')
        }
      })
      child.stdin.on('end', () => {
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
    })
    await expect(checkDockerWorkspaceOnTarget(f.input, f.deps)).rejects.toMatchObject({ code: 'protocol_mismatch' })
    expect(methods).toEqual(['bridge/initialize'])
    expect(f.child.exitCode).toBe(0)
  })

  it('closes a spawned Bridge when cancellation occurs during the exec handshake', async () => {
    const controller = new AbortController()
    const f = fixture((child) => {
      child.stdin.on('end', () => {
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
      child.stdin.resume()
      controller.abort()
    })
    await expect(checkDockerWorkspaceOnTarget({ ...f.input, signal: controller.signal }, f.deps))
      .rejects.toMatchObject({ code: 'session_closed' })
    expect(f.child.exitCode).toBe(0)
  })

  describe('Docker session startup deadlines', () => {
    type Request = { id: number; method: string; params: { sessionId: string } }

    function simulateStartup(
      onOpen: (req: Request, child: FakeChildProcess) => void,
      onInitialize?: (req: Request, child: FakeChildProcess) => void,
    ) {
      const f = fixture((child) => {
        child.stdin.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
            const req: Request = JSON.parse(line)
            if (req.method === 'bridge/initialize') {
              if (onInitialize) onInitialize(req, child)
              else replyInitialized(child, req)
            } else {
              onOpen(req, child)
            }
          }
        })
        child.stdin.on('end', () => {
          if (child.exitCode !== null || child.signalCode !== null) return
          child.exitCode = 0
          child.emit('exit', 0, null)
          child.emit('close', 0, null)
        })
      })
      const options: SessionOptions = {
        ...f.input,
        workspaceRoot: f.hostWs,
        model: {
          protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1:1', model: 'fixture',
          apiKey: 'fixture', maxContextTokens: 1000, maxOutputTokens: 100,
        },
        onEvent: () => {},
      }
      return { ...f, options }
    }

    function reply(child: FakeChildProcess, id: number, result: unknown): void {
      child.stdout.write(JSON.stringify({ kind: 'res', id, ok: true, result }) + '\n')
    }

    function replyInitialized(child: FakeChildProcess, req: Request): void {
      reply(child, req.id, { protocolVersion: 'v1', sdkVersion: SDK_VERSION, capabilities: [], platform: 'linux', arch: 'x64' })
    }

    function replyReady(child: FakeChildProcess, req: Request): void {
      reply(child, req.id, {
        sessionId: req.params.sessionId,
        initialState: {
          sessionId: req.params.sessionId, sessionInstanceId: 'fixture-instance', sequence: 1,
          lifecycle: 'ready', permissionMode: 'default', activeRun: null,
          persistence: { mode: 'disabled', restored: false, restoredMessageCount: 0, locked: false },
        },
      })
    }

    beforeEach(() => vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())

    it('lets a configured Runtime initialize finish beyond the old outer deadline', async () => {
      const f = simulateStartup((req, child) => {
        if (req.method === 'session/create') setTimeout(() => replyReady(child, req), 45_000)
        if (req.method === 'session/dispose') reply(child, req.id, {})
      })
      const opening = ContainerSessionProxy.create({
        ...f.options, persistence: 'disabled', runtimeTimeouts: { initializeMs: 60_000, threadStartMs: 1_000 },
      }, f.deps)
      void opening.catch(() => {})
      await vi.advanceTimersByTimeAsync(45_000)
      const session = await opening
      expect(session.sessionId).toEqual(expect.any(String))
      await session.dispose()
      expect(f.child.exitCode).toBe(0)
    })

    it.each([
      ['new session', 'create_or_resume', undefined, 7_000, 'thread_start', 'session/create'],
      ['ambiguous startup with a saved ID', 'create_or_resume', 'saved_ambiguous', 14_000, 'thread_start', 'session/create'],
      ['explicit resume-only creation', 'resume_only', 'saved_create', 14_000, 'restore', 'session/create'],
      ['explicit resume RPC', 'resume_only', 'saved_resume', 14_000, 'restore', 'session/resume'],
    ] as const)('applies the complete outer budget for %s', async (_label, persistence, sessionId, budgetMs, phase, method) => {
      const onOpen = vi.fn()
      const f = simulateStartup(onOpen)
      const options = { ...f.options, persistence, runtimeTimeouts: { initializeMs: 1_000, threadStartMs: 1_000, resumeMs: 8_000 } }
      const opening = method === 'session/resume'
        ? ContainerSessionProxy.resume({ ...options, sessionId: sessionId! }, f.deps)
        : ContainerSessionProxy.create({ ...options, sessionId }, f.deps)
      void opening.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ method }), f.child)
      await vi.advanceTimersByTimeAsync(budgetMs - 1)
      expect(f.child.exitCode).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(f.child.exitCode).toBe(0)
      await expect(opening).rejects.toMatchObject({
        code: 'model_timeout', message: expect.stringContaining(`Container RPC ${method} timed out after ${budgetMs}ms`),
        timeout: { phase, budgetMs, elapsedMs: budgetMs },
      })
    })

    it('preserves the full bound when the budget exceeds the maximum Node timer interval', async () => {
      const maxTimerMs = 2_147_483_647
      const budgetMs = 2 * maxTimerMs + 5_000
      const f = simulateStartup(() => {})
      const opening = ContainerSessionProxy.create({
        ...f.options, runtimeTimeouts: { initializeMs: maxTimerMs, threadStartMs: maxTimerMs },
      }, f.deps)
      void opening.catch(() => {})
      await vi.advanceTimersByTimeAsync(budgetMs - 1)
      expect(f.child.exitCode).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(f.child.exitCode).toBe(0)
      await expect(opening).rejects.toMatchObject({
        code: 'model_timeout', timeout: { phase: 'thread_start', budgetMs, elapsedMs: budgetMs },
      })
    })

    it('stops forwarding late startup frames when startup is aborted', async () => {
      const controller = new AbortController()
      const onStartupProgress = vi.fn()
      const f = simulateStartup((req, child) => {
        child.stdin.on('end', () => {
          replyReady(child, req)
          child.stdout.write(JSON.stringify({
            kind: 'evt', channel: 'startup.progress', payload: { phase: 'ready', status: 'completed', elapsedMs: 0 },
          }) + '\n')
        })
      })
      const opening = ContainerSessionProxy.create({
        ...f.options, onStartupProgress, signal: controller.signal,
      }, f.deps)
      const result = expect(opening).rejects.toMatchObject({ code: 'session_closed' })
      await vi.advanceTimersByTimeAsync(0)
      expect(f.child.exitCode).toBeNull()
      controller.abort()
      await result
      expect(f.child.exitCode).toBe(0)
      expect(onStartupProgress).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'ready' }))
      expect(vi.getTimerCount()).toBe(0)
    })

    it('retains the Runtime phase details when the inner deadline expires first', async () => {
      const timeout = { phase: 'initialize', elapsedMs: 61_000, budgetMs: 60_000 }
      const f = simulateStartup((req, child) => {
        child.stdout.write(JSON.stringify({
          kind: 'res', id: req.id, ok: false,
          error: { code: 'model_timeout', message: 'Runtime initialize timed out', timeout },
        }) + '\n')
      })
      await expect(ContainerSessionProxy.create({
        ...f.options, runtimeTimeouts: { initializeMs: timeout.budgetMs },
      }, f.deps)).rejects.toMatchObject({ code: 'model_timeout', timeout })
      expect(f.child.exitCode).toBe(0)
    })

    it.each(['session/create', 'session/resume'])('releases the workspace lease when %s replies and the Bridge exits before publication', async (method) => {
      const sessionId = method === 'session/create' ? 'exit_create' : 'exit_resume'
      const failed = simulateStartup((req, child) => {
        replyReady(child, req)
        child.fail()
      })
      const options = { ...failed.options, sessionId }
      const opening = method === 'session/create'
        ? ContainerSessionProxy.create(options, failed.deps)
        : ContainerSessionProxy.resume(options, failed.deps)
      await expect(opening).rejects.toMatchObject({
        code: 'runtime_unavailable', message: expect.stringContaining('Container bridge exited during startup (code=1'),
      })
      expect(failed.child.exitCode).toBe(1)

      // A failed publication must release the same container session ID for retry.
      const retry = simulateStartup((req, child) => {
        if (req.method === 'session/dispose') reply(child, req.id, {})
        else replyReady(child, req)
      })
      const session = await ContainerSessionProxy.create({ ...retry.options, sessionId }, retry.deps)
      expect(session.getState().lifecycle).toBe('ready')
      await session.dispose()
      expect(retry.child.exitCode).toBe(0)
    })

    it.each([true, false])('rejects an initialize reply (ok=%s) past the deadline before the timer callback runs', async (ok) => {
      let monotonicMs = 0
      const f = simulateStartup((req, child) => replyReady(child, req), (req, child) => {
        monotonicMs += 15
        if (ok) replyInitialized(child, req)
        else child.stdout.write(JSON.stringify({
          kind: 'res', id: req.id, ok: false, error: { code: 'runtime_unavailable', message: 'late failure' },
        }) + '\n')
      })
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => monotonicMs)
      try {
        await expect(ContainerSessionProxy.create({
          ...f.options, persistence: 'disabled', runtimeTimeouts: { initializeMs: 2 },
        }, f.deps)).rejects.toMatchObject({
          code: 'model_timeout', timeout: { phase: 'initialize', budgetMs: 2, elapsedMs: 15 },
        })
        expect(f.child.exitCode).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        clock.mockRestore()
      }
    })
  })
})

describe('Workspace binding persistence and cross-project protection', () => {
  it('allows same-project container rebuild, blocks cross-project collision, and allows explicit rebind', () => {
    const root = makeTempDir('loom-binding-')
    const loomRoot = join(root, 'loom-state')
    const projectA = join(root, 'project-a')
    const projectB = join(root, 'project-b')
    mkdirSync(loomRoot, { recursive: true })
    mkdirSync(projectA, { recursive: true })
    mkdirSync(projectB, { recursive: true })

    const sdkPaths = deriveSdkStoragePathsFromLoomRoot(loomRoot)
    const hashA = canonicalizeHostWorkspaceIdentity(projectA).sourceHash
    const hashB = canonicalizeHostWorkspaceIdentity(projectB).sourceHash

    // First create under project A
    verifyOrPersistWorkspaceBinding({
      sdkPaths,
      sessionId: 'sess_1',
      existingJournal: false,
      binding: {
        containerWorkspaceRoot: '/ros2_ws',
        hostWorkspaceSourceHash: hashA,
        workspaceId: 'proj_a',
      },
    })

    // Rebuild container with same project A passes
    expect(() =>
      verifyOrPersistWorkspaceBinding({
        sdkPaths,
        sessionId: 'sess_1',
        existingJournal: true,
        binding: {
          containerWorkspaceRoot: '/ros2_ws',
          hostWorkspaceSourceHash: hashA,
          workspaceId: 'proj_a',
        },
      }),
    ).not.toThrow()

    // Resuming same sessionId from project B (mounted at same /ros2_ws) is rejected by default
    expect(() =>
      verifyOrPersistWorkspaceBinding({
        sdkPaths,
        sessionId: 'sess_1',
        existingJournal: true,
        binding: {
          containerWorkspaceRoot: '/ros2_ws',
          hostWorkspaceSourceHash: hashB,
          workspaceId: 'proj_a',
        },
      }),
    ).toThrow(/belongs to a different workspace/)

    // Explicit allowWorkspaceRebind: true migrates safely
    expect(() =>
      verifyOrPersistWorkspaceBinding({
        sdkPaths,
        sessionId: 'sess_1',
        existingJournal: true,
        binding: {
          containerWorkspaceRoot: '/ros2_ws',
          hostWorkspaceSourceHash: hashB,
          workspaceId: 'proj_b',
          allowWorkspaceRebind: true,
        },
      }),
    ).not.toThrow()
  })
})

describe('HostLlmProxy and priority framing', () => {
  it('injects real credentials on host side, streams chunks, and aborts upstream on llm.abort', async () => {
    const streamOut = new PassThrough()
    const frames: any[] = []
    streamOut.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        frames.push(JSON.parse(line))
      }
    })
    const writer = new PriorityNdjsonWriter(streamOut)
    let capturedHeaders: Record<string, string> = {}
    let capturedUrl = ''
    let abortObserved = false

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      init?.signal?.addEventListener('abort', () => { abortObserved = true })
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('event: ping\n\n'))
          controller.close()
        },
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }

    const proxy = new HostLlmProxy(
      {
        protocol: 'anthropic-messages',
        baseUrl: 'https://model.example.internal/anthropic',
        model: 'test-model',
        apiKey: 'sk-real-secret-key',
        maxContextTokens: 64_000,
        maxOutputTokens: 4096,
      },
      writer,
      fakeFetch,
    )

    proxy.handleRequest({
      kind: 'llm.req',
      reqId: 'r1',
      method: 'POST',
      path: '/v1/messages',
      headers: { 'content-type': 'application/json', 'x-api-key': 'fake-container-token' },
      body: '{"hello":"world"}',
    })

    await new Promise((r) => setTimeout(r, 30))
    expect(capturedUrl).toBe('https://model.example.internal/anthropic/v1/messages')
    expect(capturedHeaders['x-api-key']).toBe('sk-real-secret-key')
    expect(frames.map((f) => f.kind)).toEqual(['llm.res.head', 'llm.res.chunk', 'llm.res.end'])

    // Verify llm.abort triggers AbortController
    const hangingProxy = new HostLlmProxy(
      {
        protocol: 'anthropic-messages',
        baseUrl: 'https://model.example.internal/anthropic',
        model: 'test-model',
        apiKey: 'sk-real-secret-key',
        maxContextTokens: 64_000,
        maxOutputTokens: 4096,
      },
      writer,
      async (_input, init) => {
        init?.signal?.addEventListener('abort', () => { abortObserved = true })
        return await new Promise<Response>(() => {})
      },
    )
    hangingProxy.handleRequest({
      kind: 'llm.req',
      reqId: 'r2',
      method: 'POST',
      path: '/v1/messages',
      headers: {},
      body: '{}',
    })
    await new Promise((r) => setTimeout(r, 10))
    hangingProxy.handleAbort({ kind: 'llm.abort', reqId: 'r2' })
    expect(abortObserved).toBe(true)
    proxy.dispose()
    hangingProxy.dispose()
  })
})

describe('Offline read-only history, container-locked delete, and three-state disconnect reconciliation', () => {
  it('never sweeps another journal root’s pending attachment deletion', async () => {
    const root = makeTempDir('loom-delete-attachment-')
    const workspace = join(root, 'ws')
    const stateA = join(root, 'state-a')
    const stateB = join(root, 'state-b')
    for (const path of [workspace, stateA, stateB]) mkdirSync(path)
    const bundleDir = createMockBundleDir(root)
    const sessionId = 'delete-attachment'
    const logId = 'log-a'
    const store = new AttachmentStore({ homeDir: root, sessionId, logId })
    const [attachment] = await store.prepare('run-a', [{ kind: 'bytes', name: 'sample.pdf', bytes: Buffer.from('%PDF-1.4\n') }])
    await store.complete('run-a')
    const attempts = async (stateDir: string, currentLogId: string | null, failDelete = false) => {
      const child = new FakeChildProcess()
      child.stdin.on('end', () => child.fail())
      child.stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          const frame = JSON.parse(line)
          const respond = (result: unknown) => child.stdout.write(JSON.stringify({ kind: 'res', id: frame.id, ok: true, result }) + '\n')
          if (frame.method === 'bridge/initialize') respond({ protocolVersion: 'v1', sdkVersion: SDK_VERSION,
            capabilities: ['history-v1', SDK_ATTACHMENT_CAPABILITY], platform: 'linux', arch: 'x64' })
          if (frame.method === 'history/attachmentIdentity') respond({ logId: currentLogId, inScope: true })
          if (frame.method === 'history/delete') {
            if (!failDelete) respond({ deleted: false })
            else child.stdout.write(JSON.stringify({ kind: 'res', id: frame.id, ok: false,
              error: { code: 'session_busy', message: 'Journal is still active' } }) + '\n')
          }
        }
      })
      return deleteContainerPersistedSession({ sessionId, workspaceRoot: '/ws', executionTarget: {
        kind: 'docker', containerId: LOCKED_HEX_ID, hostStateDir: stateDir,
        mounts: [{ hostPath: workspace, containerPath: '/ws' }],
      } }, { explicitBundleDir: bundleDir, adapter: makeFakeAdapter({
        container: { mounts: [
          { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
          { type: 'bind', source: stateDir, destination: '/var/loom-home/.loom', rw: true },
          { type: 'bind', source: workspace, destination: '/ws', rw: true },
        ] }, onSpawn: () => child as unknown as ChildProcess,
      }) })
    }
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root)
    try {
      await expect(attempts(stateA, logId, true)).rejects.toMatchObject({ code: 'session_busy' })
      await expect(attempts(stateB, null)).resolves.toBe(false)
      await expect(deletePersistedSessionState({ sessionId }, { homeDir: root })).resolves.toBe(false)
      expect(await store.resolve(attachment!.id)).toBeDefined()
      await expect(attempts(stateA, null)).resolves.toBe(true)
      expect(await store.resolve(attachment!.id)).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reads history offline from hostStateDir and refuses delete when container is stopped', async () => {
    const root = makeTempDir('loom-offline-history-')
    const loomRoot = join(root, 'host-loom')
    const hostWs = join(root, 'ws')
    mkdirSync(hostWs, { recursive: true })
    const sdkPaths = deriveSdkStoragePathsFromLoomRoot(loomRoot)
    const projectKey = computeProjectKey('/ros2_ws')
    const journalPath = getSessionJournalPath(sdkPaths, projectKey, 'sess_hist')
    mkdirSync(join(sdkPaths.sdkProjectsDir, projectKey), { recursive: true })
    writeFileSync(
      journalPath,
      JSON.stringify({
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: JOURNAL_VERSION,
        sessionId: 'sess_hist',
        threadId: 'sess_hist',
        logId: 'log_1',
        projectKey,
        workspaceRoot: '/ros2_ws',
        seq: 1,
        ts: 1000,
      }) + '\n',
    )

    // Container offline: read-only listSessions succeeds directly via hostStateDir
    const listed = await listContainerOrHostSessions({ hostStateDir: loomRoot })
    expect(listed.sessions.map((s) => s.sessionId)).toEqual(['sess_hist'])

    verifyOrPersistWorkspaceBinding({
      sdkPaths,
      sessionId: 'sess_hist',
      existingJournal: false,
      binding: {
        containerWorkspaceRoot: '/ros2_ws',
        hostWorkspaceSourceHash: canonicalizeHostWorkspaceIdentity(hostWs).sourceHash,
        workspaceId: 'workspace-a',
      },
    })
    const ownerTarget = {
      kind: 'docker' as const,
      containerId: LOCKED_HEX_ID,
      hostStateDir: loomRoot,
      mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
      workspaceId: 'workspace-a',
    }
    const foreignWs = join(root, 'other-ws')
    mkdirSync(foreignWs)
    const foreignTarget = { ...ownerTarget, mounts: [{ hostPath: foreignWs, containerPath: '/ros2_ws' }] }
    await expect(listContainerOrHostSessions({ executionTarget: ownerTarget })).resolves.toMatchObject({
      sessions: [{ sessionId: 'sess_hist' }],
    })
    await expect(listContainerOrHostSessions({ executionTarget: foreignTarget })).resolves.toMatchObject({ sessions: [] })
    await expect(hasContainerOrHostPersistedSession({
      executionTarget: foreignTarget,
      workspaceRoot: '/ros2_ws',
      sessionId: 'sess_hist',
    })).resolves.toBe(false)
    await expect(getContainerOrHostSessionMessages({
      executionTarget: foreignTarget,
      workspaceRoot: '/ros2_ws',
      sessionId: 'sess_hist',
    })).rejects.toMatchObject({ code: 'session_not_found' })
    await expect(getContainerOrHostSessionMessages({
      executionTarget: ownerTarget,
      workspaceRoot: '/ros2_ws',
      sessionId: 'sess_hist',
    })).resolves.toEqual({ turns: [], nextCursor: null })

    // Delete with stopped container is refused (fail-closed)
    await expect(
      deleteContainerPersistedSession(
        {
          sessionId: 'sess_hist',
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_HEX_ID,
            mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
            hostStateDir: loomRoot,
          },
        },
        {
          adapter: makeFakeAdapter({ container: { running: false } }),
          skipBundleHostSourceCheck: true,
        },
      ),
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
  })

  it('reconciles unexpected disconnect across pre-admission, in-flight interrupted, and committed completed states', async () => {
    const root = makeTempDir('loom-disconnect-reconcile-')
    const loomRoot = join(root, 'host-loom')
    const hostWs = join(root, 'ws')
    mkdirSync(hostWs, { recursive: true })
    const bundleDir = createMockBundleDir(root)

    const sdkPaths = deriveSdkStoragePathsFromLoomRoot(loomRoot)
    const projectKey = computeProjectKey('/ros2_ws')
    const journalPath = getSessionJournalPath(sdkPaths, projectKey, 'sess_disc')
    mkdirSync(join(sdkPaths.sdkProjectsDir, projectKey), { recursive: true })
    writeFileSync(
      journalPath,
      JSON.stringify({
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: JOURNAL_VERSION,
        sessionId: 'sess_disc',
        threadId: 'sess_disc',
        logId: 'log_disc',
        projectKey,
        workspaceRoot: '/ros2_ws',
        seq: 1,
        ts: 1000,
      }) + '\n',
    )

    async function openWithFakeExec(onSend: (req: any, proc: FakeChildProcess) => void) {
      const fakeProc = new FakeChildProcess()
      fakeProc.stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          const frame = JSON.parse(line)
          if (frame.kind !== 'req') continue
          if (frame.method === 'bridge/initialize') {
            fakeProc.stdout.write(JSON.stringify({
              kind: 'res',
              id: frame.id,
              ok: true,
              result: { protocolVersion: 'v1', sdkVersion: SDK_VERSION, capabilities: ['session-v1', SDK_ATTACHMENT_CAPABILITY], platform: 'linux', arch: 'x64' },
            }) + '\n')
          } else if (frame.method === 'session/create') {
            fakeProc.stdout.write(JSON.stringify({
              kind: 'res',
              id: frame.id,
              ok: true,
              result: {
                sessionId: 'sess_disc',
                logId: 'log_disc',
                initialState: {
                  sessionId: 'sess_disc',
                  sessionInstanceId: 'inst_1',
                  sequence: 1,
                  lifecycle: 'ready',
                  permissionMode: 'bypassPermissions',
                  activeRun: null,
                  persistence: { mode: 'create_or_resume', restored: false, restoredMessageCount: 0, locked: false },
                },
              },
            }) + '\n')
          } else if (frame.method === 'session/attachmentStatus') {
            fakeProc.stdout.write(JSON.stringify({ kind: 'res', id: frame.id, ok: true, result: { present: false } }) + '\n')
          } else if (frame.method === 'session/send') {
            onSend(frame, fakeProc)
          }
        }
      })

      const events: any[] = []
      const session = await ContainerSessionProxy.create(
        {
          workspaceRoot: '/ros2_ws',
          sessionId: 'sess_disc',
          persistence: 'create_or_resume',
          model: {
            protocol: 'anthropic-messages',
            baseUrl: 'https://model.example.internal/anthropic',
            model: 'test-model',
            apiKey: 'sk-test-1234',
            maxContextTokens: 64000,
            maxOutputTokens: 4096,
          },
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_HEX_ID,
            mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
            hostStateDir: loomRoot,
          },
          onEvent: (ev) => events.push(ev),
        },
        {
          explicitBundleDir: bundleDir,
          skipBundleHostSourceCheck: true,
          adapter: makeFakeAdapter({
            container: {
              mounts: [
                { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
                { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
                { type: 'bind', source: loomRoot, destination: '/var/loom-home/.loom', rw: true },
              ],
            },
            onSpawn: () => fakeProc as unknown as ChildProcess,
          }),
        },
      )
      return { session, fakeProc, events }
    }

    // Case 1: Disconnect BEFORE turn admission -> rejects send() without fake run.completed
    const c1 = await openWithFakeExec((_req, proc) => {
      setTimeout(() => proc.fail(), 10)
    })
    await expect(c1.session.send({ text: 'hello' })).rejects.toMatchObject({ code: 'runtime_crashed' })
    expect(c1.events.some((e) => e.type === 'run.completed')).toBe(false)
    await c1.session.dispose().catch(() => {})

    const bytes = readFileSync(join(process.cwd(), 'examples/electron/tests/fixtures/文字 样本.pdf'))
    const attachmentInput = { text: 'read attachment', attachments: [{ kind: 'bytes' as const, name: 'fixture.pdf', bytes }] }
    const hostHome = makeTempDir('loom-attachment-disconnect-home-')
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', hostHome)
    try {
      const beforeAdmission = await openWithFakeExec((_req, proc) => setImmediate(() => proc.fail()))
      try {
        let outcome: unknown
        void beforeAdmission.session.run(attachmentInput).catch(error => { outcome = error })
        await vi.waitFor(() => expect(outcome).toMatchObject({ code: 'runtime_crashed' }), { timeout: 1_000 })
        expect(beforeAdmission.events.some(event => event.type === 'run.completed')).toBe(false)
      } finally {
        await beforeAdmission.session.dispose()
      }

      const rejected = await openWithFakeExec((req, proc) => {
        proc.stdout.write(JSON.stringify({ kind: 'res', id: req.id, ok: false,
          error: { code: 'invalid_config', message: 'Invalid skill' } }) + '\n')
      })
      try {
        await expect(rejected.session.send({ ...attachmentInput, skill: 'invalid skill' }))
          .rejects.toMatchObject({ code: 'invalid_config' })
        await expect(new AttachmentStore({ homeDir: hostHome, sessionId: 'sess_disc', logId: 'log_disc' }).listPendingRunIds())
          .resolves.toEqual([])
      } finally {
        rejected.fakeProc.fail()
        await rejected.session.dispose()
      }
    } finally {
      vi.unstubAllEnvs()
    }

    // Case 2: Disconnect AFTER admission, before turn.finished -> emits interrupted
    const c2 = await openWithFakeExec((req, proc) => {
      proc.stdout.write(JSON.stringify({
        kind: 'evt',
        channel: 'agent.event',
        payload: {
          type: 'run.state',
          sessionId: 'sess_disc',
          sessionInstanceId: 'inst_1',
          sequence: 2,
          runId: 'run_2',
          timestamp: Date.now(),
          status: 'started',
        },
      }) + '\n')
      proc.stdout.write(JSON.stringify({ kind: 'res', id: req.id, ok: true, result: { runId: 'run_2' } }) + '\n')
      setTimeout(() => proc.fail(), 15)
    })
    const res2 = await c2.session.run({ text: 'hello' })
    expect(res2.status).toBe('interrupted')
    await c2.session.dispose().catch(() => {})

    // A completed journal admits the prepared attachment run even when neither the reply nor events arrive.
    const c3 = await openWithFakeExec((req, proc) => {
      const runId = req.params.runId
      writeFileSync(
        journalPath,
        [
          JSON.stringify({
            type: 'session.created',
            format: JOURNAL_FORMAT,
            version: JOURNAL_VERSION,
            sessionId: 'sess_disc',
            threadId: 'sess_disc',
            logId: 'log_disc',
            projectKey,
            workspaceRoot: '/ros2_ws',
            seq: 1,
            ts: 1000,
          }),
          JSON.stringify({ type: 'turn.started', runId, messageId: runId, text: 'hi', seq: 2, ts: 1001, attachments: req.params.attachments }),
          JSON.stringify({ type: 'turn.finished', runId, status: 'completed', contextOffset: 10, seq: 3, ts: 1002 }),
        ].join('\n') + '\n',
      )
      setTimeout(() => proc.fail(), 15)
    })
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', hostHome)
    try {
      await expect(c3.session.run(attachmentInput)).resolves.toMatchObject({ status: 'completed' })
    } finally {
      vi.unstubAllEnvs()
      await c3.session.dispose()
    }

    // The started event confirms admission even if the following RPC reply is lost.
    const c4 = await openWithFakeExec((_req, proc) => {
      proc.stdout.write(JSON.stringify({
        kind: 'evt',
        channel: 'agent.event',
        payload: {
          type: 'run.state',
          sessionId: 'sess_disc',
          sessionInstanceId: 'inst_1',
          sequence: 2,
          runId: 'run_4',
          timestamp: Date.now(),
          status: 'started',
        },
      }) + '\n')
      setImmediate(() => proc.fail())
    })
    try {
      await expect(c4.session.run({ text: 'hello' })).resolves.toMatchObject({
        runId: 'run_4',
        status: 'interrupted',
      })
      expect(c4.events.filter((e) => e.type === 'run.completed')).toHaveLength(1)
    } finally {
      await c4.session.dispose()
    }

    const c5 = await openWithFakeExec(() => {})
    const pendingRun = c5.session.run({ text: 'hello' })
    const runSettled = expect(pendingRun).rejects.toMatchObject({ code: 'session_closed' })
    const disposal = c5.session.dispose()
    c5.fakeProc.kill('SIGTERM')
    await Promise.all([runSettled, disposal])
    expect(c5.session.getState().lifecycle).toBe('closed')
  })
})

describe('Loopback proxy auth/whitelist and listSkills cancellation', () => {
  it('rejects unauthorized proxy requests (401) and non-whitelisted endpoints (403)', async () => {
    const root = makeTempDir('loom-bridge-http-')
    const bundleDir = createMockBundleDir(root)
    const homeDir = join(root, 'home')
    mkdirSync(homeDir, { recursive: true })

    const input = new PassThrough()
    const output = new PassThrough()
    const server = new ContainerBridgeServer({
      input,
      output,
      bundleDir,
      homeDir,
    })
    server.start()

    const responses: any[] = []
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        responses.push(JSON.parse(line))
      }
    })

    input.write(JSON.stringify({
      kind: 'req',
      id: 1,
      method: 'bridge/initialize',
      params: { protocolVersion: 'v1', sdkVersion: SDK_VERSION, networkMode: 'host-proxy' },
    }) + '\n')

    await new Promise((r) => setTimeout(r, 30))
    expect(responses[0]?.ok).toBe(true)

    const port = (server as unknown as { proxyPort: number }).proxyPort
    const token = (server as unknown as { proxyToken: string }).proxyToken
    expect(typeof port).toBe('number')

    const badTokenRes = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'wrong-token', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(badTokenRes.status).toBe(401)

    const badPathRes = await fetch(`http://127.0.0.1:${port}/etc/passwd`, {
      method: 'POST',
      headers: { 'x-api-key': token, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(badPathRes.status).toBe(403)

    await server.shutdown()
  })

  it('cancels container listSkills immediately on AbortSignal and terminates spawned process', async () => {
    const root = makeTempDir('loom-skills-abort-')
    const bundleDir = createMockBundleDir(root)
    const hostWs = join(root, 'ws')
    mkdirSync(hostWs, { recursive: true })
    const fakeProc = new FakeChildProcess()
    fakeProc.stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        const frame = JSON.parse(line)
        if (frame.method === 'bridge/initialize') {
          fakeProc.stdout.write(JSON.stringify({
            kind: 'res',
            id: frame.id,
            ok: true,
            result: { protocolVersion: 'v1', sdkVersion: SDK_VERSION, capabilities: ['skills-v1'], platform: 'linux', arch: 'x64' },
          }) + '\n')
        }
        // Intentionally hang on skills/list to test AbortSignal termination
      }
    })

    const controller = new AbortController()
    const promise = listContainerSkills(
      {
        skillsDirs: ['/ros2_ws/skills'],
        signal: controller.signal,
        executionTarget: {
          kind: 'docker',
          containerId: LOCKED_HEX_ID,
          mounts: [{ hostPath: hostWs, containerPath: '/ros2_ws' }],
        },
      },
      {
        explicitBundleDir: bundleDir,
        skipBundleHostSourceCheck: true,
        adapter: makeFakeAdapter({
          container: {
            mounts: [
              { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
              { type: 'bind', source: hostWs, destination: '/ros2_ws', rw: true },
            ],
          },
          onSpawn: () => fakeProc as unknown as ChildProcess,
        }),
      },
    )

    setTimeout(() => controller.abort(), 30)
    await expect(promise).rejects.toMatchObject({ code: 'skills_unavailable' })
    expect(fakeProc.killedSignals).toContain('SIGKILL')
  })
})
