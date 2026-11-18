import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomUUID } from 'crypto'
import {
  getSessionId,
  regenerateSessionId,
  switchSession,
} from '../../../bootstrap/state.js'
import { call as callClearCommand } from '../../../commands/clear/clear.js'
import { clearConversation } from '../../../commands/clear/conversation.js'
import { clearInteractiveConversation } from '../../../commands/clear/interactive.js'
import { applyResumeConversationSessionBoundary } from '../../../screens/resumeConversationSessionBoundary.js'
import type { Tool, Tools, ToolUseContext } from '../../../Tool.js'
import { assembleToolPool } from '../../../tools.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../../../utils/shell/shellCapabilities.js'
import type {
  AcpSocketEvents,
  AcpSocketFactory,
} from '../../../tools/AdeSubsessionTool/acpClient.js'
import { asSessionId, type SessionId } from '../../../types/ids.js'
import {
  InteractiveIntegrationSessionOwner,
  startInteractiveIntegrationSessionOwner,
  switchInteractiveSession,
} from '../InteractiveIntegrationSessionOwner.js'
import { IntegrationGatewayRuntime } from '../IntegrationGatewayRuntime.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../protocol.js'

const ENV_KEYS = [
  'LOOM_ACP_SUBSESSION_ENDPOINT',
  'LOOM_WORKSPACE_ID',
  'ICODE_USER_ID',
  'ICODE_ADE_ID',
  'LOOM_ADE_ROLE',
  'LOOM_PROJECT_ID',
  'LOOM_SUBSESSION_CREATE_MODE',
  'LOOM_API_CUSTOM_HEADERS',
  'LOOM_SIMPLE',
] as const

const originalEnv = new Map<string, string | undefined>()
let originalSessionId: SessionId

type Frame = Record<string, unknown>

class FakeGatewayServer {
  readonly sent: Frame[] = []
  readonly methodsBySession = new Map<string, string[]>()
  activeSockets = 0
  closeCalls = 0
  private nextChildId = 1
  private pendingPrompts: Array<() => void> = []

  constructor(
    readonly remoteSessionId: string,
    readonly description: string,
    readonly capabilities?: Array<{ name: string; summary: string; description: string }>,
    private readonly keepChildPromptOpen = false,
  ) {}

  readonly factory: AcpSocketFactory = async (_url, events) => {
    this.activeSockets += 1
    let sessionId = ''
    return {
      send: data => {
        const frame = JSON.parse(data) as Frame
        this.sent.push(frame)
        if (frame.method === 'session/new') {
          sessionId = this.methodsBySession.size === 0
            ? this.remoteSessionId
            : `${this.remoteSessionId}-child-${this.nextChildId++}`
          this.methodsBySession.set(sessionId, ['session/new'])
          this.reply(events, frame, { sessionId })
        } else if (frame.method === 'initialize') {
          this.methodsBySession.get(sessionId)?.push(frame.method)
          this.reply(events, frame, {
            protocolVersion: 2,
            agentCapabilities: {
              [ADE_INTEGRATION_CAPABILITIES_KEY]: this.capabilities ?? [
                {
                  name: 'gitlab-subagent',
                  summary: '操作 GitLab Issue/MR',
                  description: this.description,
                },
              ],
            },
          })
        } else if (frame.method === 'session/prompt') {
          this.methodsBySession.get(sessionId)?.push(frame.method)
          const complete = () => this.reply(events, frame, { stopReason: 'end_turn' })
          if (this.keepChildPromptOpen && sessionId !== this.remoteSessionId) {
            this.pendingPrompts.push(complete)
          } else {
            complete()
          }
        } else if (frame.method === 'session/close') {
          this.methodsBySession.get(sessionId)?.push(frame.method)
          this.reply(events, frame, {})
        } else if (frame.method === 'session/delete' || frame.method === 'session/cancel') {
          this.methodsBySession.get(sessionId)?.push(frame.method)
          this.reply(events, frame, {})
        }
      },
      close: () => {
        this.closeCalls += 1
        this.activeSockets -= 1
        queueMicrotask(() => events.onClose(1000))
      },
    }
  }

  private reply(events: AcpSocketEvents, frame: Frame, result: unknown): void {
    queueMicrotask(() =>
      events.onMessage(
        JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
      ),
    )
  }
}

const schemaOptions = {
  getToolPermissionContext: async () => ({
    mode: 'default' as const,
    additionalWorkingDirectories: new Map(),
    alwaysAllowRules: {},
    alwaysDenyRules: {},
    alwaysAskRules: {},
    isBypassPermissionsModeAvailable: false,
  }),
  tools: [] as Tool[],
  agents: [],
}

function configureRemoteEnv(): void {
  process.env.LOOM_ACP_SUBSESSION_ENDPOINT =
    'wss://gateway.example/acp/connect'
  process.env.LOOM_WORKSPACE_ID = 'workspace-1'
  process.env.ICODE_USER_ID = 'user-1'
  process.env.ICODE_ADE_ID = 'ade-1'
  process.env.LOOM_ADE_ROLE = 'Operator'
  process.env.LOOM_PROJECT_ID = 'project-1'
  process.env.LOOM_SUBSESSION_CREATE_MODE = 'acp'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer test-token'
  process.env.LOOM_SIMPLE = '1'
}

function createRuntimeFarm() {
  const servers: FakeGatewayServer[] = []
  return {
    servers,
    runtimeFactory() {
      const index = servers.length + 1
      const server = new FakeGatewayServer(
        `remote-session-${index}`,
        `remote-description-${index}`,
      )
      servers.push(server)
      return IntegrationGatewayRuntime.start({
        socketFactory: server.factory,
        bootstrapTimeoutMs: 200,
      })
    },
  }
}

async function toolDescription(
  tools: Tools,
): Promise<string | undefined> {
  return tools[0]?.prompt(schemaOptions as never)
}

function clearWithBoundary(
  onSessionChanged: (localSessionId: string) => Promise<void>,
): Promise<void> {
  return clearConversation({
    setMessages: () => {},
    readFileState: { clear() {} } as never,
    onSessionChanged,
  } as Parameters<typeof clearConversation>[0] & {
    onSessionChanged: (localSessionId: string) => Promise<void>
  })
}

beforeEach(() => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key])
  configureRemoteEnv()
  originalSessionId = getSessionId()
})

afterEach(() => {
  resetShellCapabilitiesForTests()
  switchSession(originalSessionId)
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
})

describe('REPL startup MCP 与 IntegrationTool', () => {
  it('passes its session restriction to every new runtime without mutating shared configuration', async () => {
    const requested: Array<boolean | undefined> = []
    const owner = new InteractiveIntegrationSessionOwner({
      integrationSubsessionDelegation: false,
      runtimeFactory: options => {
        requested.push(options.integrationSubsessionDelegation)
        return { runtime: { dispose: async () => {}, getIntegrationTools: () => [] }, ready: Promise.resolve() }
      },
    })
    try {
      await owner.ensureSession('policy-session-a')
      await owner.ensureSession('policy-session-b')
      expect(requested).toEqual([false, false])
    } finally { await owner.dispose() }
  })

  it('无前缀 startup MCP 不撤销远端 snapshot，effective pool 仍由 MCP 获胜', async () => {
    setShellCapabilitiesForTests({
      platform: 'darwin',
      primary: 'bash',
      inputDefault: { available: true, shell: 'bash', source: 'auto' },
      gitBashOverride: 'unset',
      powershell: { available: false, toolEnabled: false },
      bash: { available: true, path: '/bin/bash', source: 'posix-default' },
    })
    const server = new FakeGatewayServer('remote-startup', '远端冲突说明', [
      {
        name: 'gitlab-subagent',
        summary: '远端 GitLab',
        description: '远端冲突说明',
      },
      {
        name: 'other-task',
        summary: '远端其他能力',
        description: '远端其他说明',
      },
    ])
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () =>
        IntegrationGatewayRuntime.start({
          socketFactory: server.factory,
          bootstrapTimeoutMs: 200,
        }),
    })
    const startupMcp = { name: 'gitlab-subagent', isMcp: true } as Tool

    try {
      await owner.ensureSession(getSessionId())
      const integrations = owner.getIntegrationTools([startupMcp])
      const effective = assembleToolPool(
        await schemaOptions.getToolPermissionContext(),
        [startupMcp],
        integrations,
      )

      expect(server.sent.filter(frame => frame.method === 'session/close')).toEqual([])
      expect(effective.find(tool => tool.name === 'gitlab-subagent')).toBe(startupMcp)
      expect(effective.some(tool => tool.name === 'other-task')).toBe(true)
    } finally {
      await owner.dispose()
    }
  })

  it('真正的非 MCP core alias 仍撤销冲突的远端 snapshot', async () => {
    const server = new FakeGatewayServer('remote-core-conflict', '远端说明')
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () =>
        IntegrationGatewayRuntime.start({
          socketFactory: server.factory,
          bootstrapTimeoutMs: 200,
        }),
    })

    try {
      await owner.ensureSession(getSessionId())
      expect(
        owner.getIntegrationTools([
          { name: 'extra-core', aliases: ['GITLAB-SUBAGENT'] } as Tool,
        ]),
      ).toEqual([])
      expect(server.sent.filter(frame => frame.method === 'session/close')).toHaveLength(1)
    } finally {
      await owner.dispose()
    }
  })
})

describe('interactive integration runtime 当前缺陷复现', () => {
  it('local session id 变化后，mount-scoped runtime 仍复用原 remote socket/session/description', async () => {
    const farm = createRuntimeFarm()
    const started = farm.runtimeFactory()
    await started.ready
    const before = getSessionId()
    const beforeDescription = await toolDescription(
      started.runtime.getIntegrationTools([]),
    )

    regenerateSessionId()

    expect(getSessionId()).not.toBe(before)
    expect(await toolDescription(started.runtime.getIntegrationTools([]))).toBe(
      beforeDescription,
    )
    expect(farm.servers).toHaveLength(1)
    expect(farm.servers[0]!.remoteSessionId).toBe('remote-session-1')
    await started.runtime.dispose()
  })
})

describe('1. /clear 同时轮换 local id 与 remote runtime', () => {
  it('关闭旧 socket，下一轮工具读取新 session 的 description', async () => {
    const farm = createRuntimeFarm()
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: farm.runtimeFactory,
    })
    await owner.ensureSession(getSessionId())
    const oldLocalSessionId = getSessionId()

    await clearWithBoundary((sessionId: string) =>
      owner.ensureSession(sessionId),
    )

    expect(getSessionId()).not.toBe(oldLocalSessionId)
    expect(farm.servers.map(server => server.remoteSessionId)).toEqual([
      'remote-session-1',
      'remote-session-2',
    ])
    expect(farm.servers[0]!.closeCalls).toBe(1)
    expect(await toolDescription(owner.getIntegrationTools([]))).toBe(
      'remote-description-2',
    )
    await owner.dispose()
  })
})

describe('2. resume/fork 共用真实 session switch boundary', () => {
  it('session boundary 后下一次 IntegrationTool 调用进入新 runtime 的远端 session', async () => {
    const farm = createRuntimeFarm()
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: farm.runtimeFactory,
    })
    await owner.ensureSession(getSessionId())

    const firstTool = owner.getIntegrationTools([])[0]!
    await firstTool.call(
      { task: 'first task' },
      { abortController: new AbortController() } as ToolUseContext,
      undefined as never,
      undefined as never,
    )
    await switchInteractiveSession({
      sessionId: asSessionId(randomUUID()),
      projectDir: null,
      onSessionChanged: id => owner.ensureSession(id),
    })
    const nextTool = owner.getIntegrationTools([])[0]!
    await nextTool.call(
      { task: 'second task' },
      { abortController: new AbortController() } as ToolUseContext,
      undefined as never,
      undefined as never,
    )

    const firstPrompt = farm.servers[0]!.sent.find(
      frame => frame.method === 'session/prompt',
    )!
    const secondPrompt = farm.servers[1]!.sent.find(
      frame => frame.method === 'session/prompt',
    )!
    expect(firstPrompt.params.sessionId).toBe('remote-session-1-child-1')
    expect(secondPrompt.params.sessionId).toBe('remote-session-2-child-1')
    expect(farm.servers[0]!.closeCalls).toBe(2)
    await owner.dispose()
  })

  it('每次 switch 都轮换 socket/session，且不复用旧工具快照', async () => {
    const farm = createRuntimeFarm()
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: farm.runtimeFactory,
    })
    await owner.ensureSession(getSessionId())
    const snapshots: Tools[] = [owner.getIntegrationTools([])]

    for (const _entrypoint of ['resume', 'fork']) {
      const sessionId = asSessionId(randomUUID())
      await switchInteractiveSession({
        sessionId,
        projectDir: null,
        onSessionChanged: (id: string) => owner.ensureSession(id),
      })
      snapshots.push(owner.getIntegrationTools([]))
    }

    expect(farm.servers.map(server => server.remoteSessionId)).toEqual([
      'remote-session-1',
      'remote-session-2',
      'remote-session-3',
    ])
    expect(farm.servers.slice(0, 2).map(server => server.closeCalls)).toEqual([
      1, 1,
    ])
    expect(await Promise.all(snapshots.map(toolDescription))).toEqual([
      'remote-description-1',
      'remote-description-2',
      'remote-description-3',
    ])
    expect(new Set(snapshots.map(tools => tools[0]!.definitionCacheKey)).size).toBe(
      3,
    )
    await owner.dispose()
  })
})

describe('3. clearConversation central boundary hook', () => {
  it('slash command 与重复 central clear 都在 regenerate 后通知新 id', async () => {
    const boundarySessionIds: string[] = []

    for (const entrypoint of ['slash-clear', 'central-repeat-1', 'central-repeat-2']) {
      const before = getSessionId()
      const onSessionChanged = async (sessionId: string) => {
        expect(sessionId).toBe(getSessionId())
        expect(sessionId).not.toBe(before)
        boundarySessionIds.push(sessionId)
      }
      if (entrypoint === 'slash-clear') {
        await callClearCommand('', {
          setMessages: () => {},
          readFileState: { clear() {} },
          onSessionChanged,
        } as never)
      } else {
        await clearWithBoundary(onSessionChanged)
      }
    }

    expect(boundarySessionIds).toHaveLength(3)
    expect(new Set(boundarySessionIds).size).toBe(3)
  })
})

describe('4. owner 并发与 teardown', () => {
  it('切换 local session 会取消并等待旧 runtime 的 child teardown', async () => {
    const serverA = new FakeGatewayServer(
      'remote-session-a',
      'remote-description-a',
      undefined,
      true,
    )
    const serverB = new FakeGatewayServer('remote-session-b', 'remote-description-b')
    const connectionServers = [serverA, serverA, serverB, serverB]
    let connectionIndex = 0
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () =>
        IntegrationGatewayRuntime.start({
          socketFactory: async (url, events, options) => {
            const server = connectionServers[connectionIndex++]
            if (!server) throw new Error('unexpected integration socket')
            return server.factory(url, events, options)
          },
          bootstrapTimeoutMs: 200,
        }),
    })
    try {
      await owner.ensureSession('local-a')
      const runningA = owner.getIntegrationTools([])[0]!.call(
        { task: 'long-running task' },
        { abortController: new AbortController() } as ToolUseContext,
        undefined as never,
        undefined as never,
      )
      await waitFor(() => serverA.methodsBySession.get('remote-session-a-child-1')?.includes('session/prompt') ?? false)

      await owner.ensureSession('local-b')

      await expect(runningA).rejects.toMatchObject({ code: 'cancelled' })
      expect(serverA.methodsBySession.get('remote-session-a')).toEqual([
        'session/new',
        'initialize',
        'session/close',
      ])
      expect(serverA.activeSockets).toBe(0)
      expect(await toolDescription(owner.getIntegrationTools([]))).toBe('remote-description-b')
    } finally {
      await owner.dispose()
    }
  })

  it('同一新 local id 的并发 ensure 只创建一个 runtime', async () => {
    let createCalls = 0
    let releaseReady!: () => void
    const ready = new Promise<void>(resolve => {
      releaseReady = resolve
    })
    const runtime = {
      getIntegrationTools: () => [],
      dispose: async () => {},
    }
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () => {
        createCalls += 1
        return { runtime, ready }
      },
    })

    const first = owner.ensureSession('local-session-new')
    const second = owner.ensureSession('local-session-new')
    await Promise.resolve()

    expect(createCalls).toBe(1)
    expect(owner.getIntegrationTools([])).toEqual([])
    releaseReady()
    await Promise.all([first, second])
    expect(createCalls).toBe(1)
    await owner.dispose()
  })

  it('bootstrap 未完成时 teardown 会关闭 late runtime，dispose 幂等', async () => {
    let releaseReady!: () => void
    const ready = new Promise<void>(resolve => {
      releaseReady = resolve
    })
    let disposeCalls = 0
    const runtime = {
      getIntegrationTools: () => [],
      dispose: async () => {
        disposeCalls += 1
      },
    }
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () => ({ runtime, ready }),
    })
    const ensuring = owner.ensureSession('late-session')
    await Promise.resolve()

    const firstDispose = owner.dispose()
    const secondDispose = owner.dispose()
    expect(secondDispose).toBe(firstDispose)
    releaseReady()
    await Promise.all([ensuring, firstDispose])

    expect(disposeCalls).toBe(1)
    expect(owner.getIntegrationTools([])).toEqual([])
  })
})

describe('5. bootstrap 失败 fail-closed', () => {
  it('边界切换立即撤下旧 runtime；失败保持空分区，下一 distinct id 可重试', async () => {
    const farm = createRuntimeFarm()
    let factoryCall = 0
    let failedRuntimeDisposeCalls = 0
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () => {
        factoryCall += 1
        if (factoryCall === 2) {
          return {
            runtime: {
              getIntegrationTools: () => [],
              dispose: async () => {
                failedRuntimeDisposeCalls += 1
              },
            },
            ready: Promise.reject(new Error('bootstrap failed')),
          }
        }
        return farm.runtimeFactory()
      },
    })
    await owner.ensureSession('local-a')
    expect(await toolDescription(owner.getIntegrationTools([]))).toBe(
      'remote-description-1',
    )

    const failedEnsure = owner.ensureSession('local-b')
    expect(owner.getIntegrationTools([])).toEqual([])
    await failedEnsure

    expect(farm.servers[0]!.closeCalls).toBe(1)
    expect(failedRuntimeDisposeCalls).toBe(1)
    expect(owner.getIntegrationTools([])).toEqual([])

    await owner.ensureSession('local-c')
    expect(await toolDescription(owner.getIntegrationTools([]))).toBe(
      'remote-description-2',
    )
    expect(factoryCall).toBe(3)
    await owner.dispose()
  })
})

async function waitFor(
  predicate: () => boolean,
  maxWaitMs = 100,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('condition not reached')
}

describe('Fix1. ResumeConversation picker boundary', () => {
  it('普通选择轮换 local/remote session 与 socket，fork 保留当前 owner 等 query backstop', async () => {
    const farm = createRuntimeFarm()
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: farm.runtimeFactory,
    })
    await owner.ensureSession(getSessionId())
    const targetSessionId = randomUUID()

    await applyResumeConversationSessionBoundary({
      sessionId: targetSessionId,
      fullPath: `/tmp/${targetSessionId}.jsonl`,
      forkSession: false,
      integrationSessionOwner: owner,
    })

    expect(getSessionId()).toBe(asSessionId(targetSessionId))
    expect(farm.servers.map(server => server.remoteSessionId)).toEqual([
      'remote-session-1',
      'remote-session-2',
    ])
    expect(farm.servers[0]!.closeCalls).toBe(1)
    expect(await toolDescription(owner.getIntegrationTools([]))).toBe(
      'remote-description-2',
    )

    const forkLocalSessionId = getSessionId()
    await applyResumeConversationSessionBoundary({
      sessionId: randomUUID(),
      fullPath: '/tmp/source-session.jsonl',
      forkSession: true,
      integrationSessionOwner: owner,
    })
    await owner.ensureSession(getSessionId())

    expect(getSessionId()).toBe(forkLocalSessionId)
    expect(farm.servers).toHaveLength(2)
    await owner.dispose()
  })
})

describe('Fix1. plan/idle 真实 interactive clear handler', () => {
  it('把 regenerate 后的新 id 交给 owner，并等待 owner transition 完成', async () => {
    let receivedSessionId: string | undefined
    let releaseEnsure!: () => void
    const ensurePending = new Promise<void>(resolve => {
      releaseEnsure = resolve
    })
    let settled = false

    const clearing = clearInteractiveConversation({
      clearOptions: {
        setMessages: () => {},
        readFileState: { clear() {} } as never,
      },
      integrationSessionOwner: {
        ensureSession(sessionId: string) {
          receivedSessionId = sessionId
          return ensurePending
        },
      },
    }).then(() => {
      settled = true
    })
    await waitFor(() => receivedSessionId !== undefined)

    expect(receivedSessionId).toBe(getSessionId())
    expect(settled).toBe(false)
    releaseEnsure()
    await clearing
    expect(settled).toBe(true)
  })
})

describe('Fix1. local interactive owner 启动门禁与 cleanup 顺序', () => {
  it('remote/direct-connect/SSH 不创建 runtime，普通 local resume chooser 仍创建', async () => {
    const farm = createRuntimeFarm()
    const cleanups: Array<() => Promise<void>> = []
    const ownerFactory = () =>
      new InteractiveIntegrationSessionOwner({
        runtimeFactory: farm.runtimeFactory,
      })
    const registerCleanup = (cleanup: () => Promise<void>) => {
      cleanups.push(cleanup)
      return () => {}
    }
    const excludedModes = [
      { isNonInteractiveSession: true },
      { isNonInteractiveSession: false, remoteMode: true },
      { isNonInteractiveSession: false, directConnectMode: true },
      { isNonInteractiveSession: false, sshMode: true },
    ]

    for (const mode of excludedModes) {
      expect(
        await startInteractiveIntegrationSessionOwner({
          mode,
          localSessionId: getSessionId(),
          ownerFactory,
          registerCleanup,
        }),
      ).toBeUndefined()
    }
    expect(farm.servers).toHaveLength(0)

    const localOwner =
      await startInteractiveIntegrationSessionOwner({
        mode: { isNonInteractiveSession: false },
        localSessionId: getSessionId(),
        ownerFactory,
        registerCleanup,
      })
    expect(localOwner).toBeDefined()
    expect(farm.servers).toHaveLength(1)
    expect(cleanups).toHaveLength(1)
    await cleanups[0]!()
  })

  it('initial bootstrap pending 前已注册 cleanup，可取消并只回收 late runtime 一次', async () => {
    let releaseReady!: () => void
    const ready = new Promise<void>(resolve => {
      releaseReady = resolve
    })
    let runtimeCreated = 0
    let runtimeDisposed = 0
    let registeredCleanup: (() => Promise<void>) | undefined
    const owner = new InteractiveIntegrationSessionOwner({
      runtimeFactory: () => {
        runtimeCreated += 1
        return {
          runtime: {
            getIntegrationTools: () => [],
            dispose: async () => {
              runtimeDisposed += 1
            },
          },
          ready,
        }
      },
    })

    const starting = startInteractiveIntegrationSessionOwner({
      mode: { isNonInteractiveSession: false },
      localSessionId: 'local-bootstrap-pending',
      ownerFactory: () => owner,
      registerCleanup(cleanup: () => Promise<void>) {
        registeredCleanup = cleanup
        return () => {}
      },
    })
    await waitFor(() => runtimeCreated === 1)

    expect(registeredCleanup).toBeFunction()
    await registeredCleanup!()
    releaseReady()
    await starting

    expect(runtimeDisposed).toBe(1)
  })
})
