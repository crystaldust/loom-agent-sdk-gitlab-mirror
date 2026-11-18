import type { Tools } from '../../Tool.js'
import type { AcpSocketFactory } from '../../tools/AdeSubsessionTool/acpClient.js'
import { readSubsessionEnv } from '../../tools/AdeSubsessionTool/env.js'
import { deleteToolSearchDescriptionCache } from '../../tools/ToolSearchTool/ToolSearchTool.js'
import { deleteToolSchemaCache } from '../../utils/toolSchemaCache.js'
import {
  createToolDefinitionCacheLease,
  revokeToolDefinitionCacheLease,
  type ToolDefinitionCacheLease,
} from '../../utils/toolDefinitionCacheLease.js'
import { IntegrationGatewaySession } from './IntegrationGatewaySession.js'
import { IntegrationSubsessionInvoker } from './IntegrationSubsessionInvoker.js'
import {
  emptyLocalIntegrationCapabilityProvider,
  type LocalIntegrationCapabilityProvider,
  type LocalIntegrationRegistration,
} from './localRegistry.js'
import { resolveIntegrationTools } from './resolveIntegrationTools.js'
import type { IntegrationCapability } from './types.js'

export type IntegrationGatewayRuntimeOptions = {
  integrationSubsessionDelegation?: boolean
  localProvider?: LocalIntegrationCapabilityProvider
  socketFactory?: AcpSocketFactory
  bootstrapTimeoutMs?: number
}

export type StartedIntegrationGatewayRuntime = {
  runtime: IntegrationGatewayRuntime
  ready: Promise<void>
}

/**
 * IntegrationTool 的 definition cache 是进程级共享，而 runtime 是 session/thread 级。
 * 相同定义会得到相同 key；用引用计数保证释放一个 runtime 不会删掉另一个 runtime 仍持有的条目。
 */
const definitionOwners = new Map<string, number>()

function retainDefinitions(keys: ReadonlySet<string>): void {
  for (const key of keys) {
    definitionOwners.set(key, (definitionOwners.get(key) ?? 0) + 1)
  }
}

function releaseDefinitions(keys: ReadonlySet<string>): void {
  const deletable: string[] = []
  for (const key of keys) {
    const remaining = (definitionOwners.get(key) ?? 1) - 1
    if (remaining <= 0) {
      definitionOwners.delete(key)
      deletable.push(key)
    } else {
      definitionOwners.set(key, remaining)
    }
  }
  if (deletable.length === 0) return
  deleteToolSearchDescriptionCache(deletable)
  deleteToolSchemaCache(deletable)
}

function coreDefinitionSignature(coreTools: Tools): string {
  return coreTools
    .flatMap(tool => [tool.name, ...(tool.aliases ?? [])])
    .map(name => name.toLowerCase())
    .sort()
    .join('\0')
}

function freezeLocalSnapshot(
  registrations: readonly LocalIntegrationRegistration[],
): readonly LocalIntegrationRegistration[] {
  return Object.freeze(
    registrations.map(registration => ({ ...registration })),
  )
}

function freezeRemoteSnapshot(
  capabilities: readonly IntegrationCapability[],
): readonly IntegrationCapability[] {
  return Object.freeze(
    capabilities.map(capability => Object.freeze({ ...capability })),
  )
}

/**
 * 一个主会话或 app-server thread 独占的集成能力运行时。
 * 快照和 tools 数组只做整引用替换，已进入当前 turn 的数组不会被断连/释放路径原地修改。
 */
export class IntegrationGatewayRuntime {
  private local: readonly LocalIntegrationRegistration[] = Object.freeze([])
  private remote: readonly IntegrationCapability[] = Object.freeze([])
  private tools: Tools = Object.freeze([])
  private generationValue = 0
  private resolvedGeneration = -1
  private resolvedCoreSignature = ''
  private ownedDefinitionKeys = new Set<string>()
  private activeCacheLease: ToolDefinitionCacheLease | undefined
  private remoteSession: IntegrationGatewaySession | undefined
  private remoteInvoker: IntegrationSubsessionInvoker | undefined
  private retiredInvokers = new Set<IntegrationSubsessionInvoker>()
  private retirementPromises = new Map<IntegrationSubsessionInvoker, Promise<void>>()
  private backgroundCloses = new Set<Promise<void>>()
  private disposePromise: Promise<void> | undefined
  private disposed = false

  private constructor(private readonly options: IntegrationGatewayRuntimeOptions) {}

  static start(
    options: IntegrationGatewayRuntimeOptions = {},
  ): StartedIntegrationGatewayRuntime {
    const runtime = new IntegrationGatewayRuntime(options)
    return { runtime, ready: runtime.initialize() }
  }

  static async create(
    options: IntegrationGatewayRuntimeOptions = {},
  ): Promise<IntegrationGatewayRuntime> {
    const started = IntegrationGatewayRuntime.start(options)
    await started.ready
    return started.runtime
  }

  get generation(): number {
    return this.generationValue
  }

  getIntegrationTools(coreTools: Tools): Tools {
    if (this.disposed) return Object.freeze([])
    const signature = coreDefinitionSignature(coreTools)
    if (
      this.resolvedGeneration === this.generationValue &&
      this.resolvedCoreSignature === signature
    ) {
      return this.tools
    }

    try {
      return this.resolveAndInstallTools(coreTools, signature)
    } catch {
      // 远端 catalog 虽通过 wire parser，仍可能与本次主 Agent 的 core name/alias
      // 冲突。动态集成不得击穿主工具池：先原子撤掉远端快照并停 heartbeat/并发 close，
      // 再只用本地定义重算。这里是定义解析失败，不是 invoke 失败回退。
      if (this.remote.length > 0 || this.remoteSession !== undefined) {
        const session = this.remoteSession
        const invoker = this.remoteInvoker
        this.remoteSession = undefined
        this.remoteInvoker = undefined
        if (invoker) this.retireInvoker(invoker)
        this.remote = Object.freeze([])
        this.snapshotChanged()
        if (session) this.closeSessionInBackground(session)
      }

      try {
        return this.resolveAndInstallTools(coreTools, signature)
      } catch {
        // 本地 provider 同样属于动态扩展边界；无效定义降级为空分区，主会话继续。
        if (this.local.length > 0) {
          this.local = Object.freeze([])
          this.snapshotChanged()
        }
        return this.installTools(Object.freeze([]), signature)
      }
    }
  }

  private resolveAndInstallTools(
    coreTools: Tools,
    signature: string,
  ): Tools {
    const cacheLease = createToolDefinitionCacheLease()
    let nextTools: Tools
    try {
      nextTools = Object.freeze(
        resolveIntegrationTools({
          coreTools,
          local: this.local,
          remote: this.remote,
          remoteInvoker: this.remoteInvoker ?? CLOSED_REMOTE_INVOKER,
          generation: this.generationValue,
          cacheLease,
        }),
      )
    } catch (error) {
      revokeToolDefinitionCacheLease(cacheLease)
      throw error
    }
    return this.installTools(nextTools, signature, cacheLease)
  }

  private installTools(
    nextTools: Tools,
    signature: string,
    cacheLease?: ToolDefinitionCacheLease,
  ): Tools {
    revokeToolDefinitionCacheLease(this.activeCacheLease)
    this.activeCacheLease = cacheLease
    this.tools = nextTools
    this.resolvedGeneration = this.generationValue
    this.resolvedCoreSignature = signature
    this.replaceOwnedDefinitions(
      new Set(
        nextTools.flatMap(tool =>
          tool.definitionCacheKey === undefined
            ? []
            : [tool.definitionCacheKey],
        ),
      ),
    )
    return this.tools
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposePromise = this.disposeInternal()
    return this.disposePromise
  }

  private async initialize(): Promise<void> {
    const localProvider =
      this.options.localProvider ?? emptyLocalIntegrationCapabilityProvider
    try {
      const local = await localProvider.listCapabilities()
      if (!this.disposed && local.length > 0) {
        this.local = freezeLocalSnapshot(local)
        this.snapshotChanged()
      }
    } catch {
      // 本地 provider 是可选扩展点；单个 provider 启动失败不阻断主会话。
    }
    if (this.disposed) return

    const envResult = readSubsessionEnv()
    if (!envResult.ok) return
    const environment = envResult.env
    const invoker = new IntegrationSubsessionInvoker({
      environment,
      integrationSubsessionDelegation: this.options.integrationSubsessionDelegation,
      ...(this.options.socketFactory
        ? { socketFactory: this.options.socketFactory }
        : {}),
    })
    let session!: IntegrationGatewaySession
    session = new IntegrationGatewaySession({
      endpoint: environment.endpoint,
      identity: environment.identity,
      ...(environment.bearer
        ? { headers: { Authorization: `Bearer ${environment.bearer}` } }
        : {}),
      ...(this.options.socketFactory
        ? { socketFactory: this.options.socketFactory }
        : {}),
      ...(this.options.bootstrapTimeoutMs !== undefined
        ? { bootstrapTimeoutMs: this.options.bootstrapTimeoutMs }
        : {}),
      onDisconnected: () => this.handleDisconnected(session, invoker),
    })
    this.remoteSession = session
    this.remoteInvoker = invoker

    try {
      const capabilities = await session.start()
      if (
        this.disposed ||
        this.remoteSession !== session ||
        this.remoteInvoker !== invoker
      ) {
        invoker.disable()
        await Promise.all([
          session.dispose().catch(() => {}),
          invoker.dispose().catch(() => {}),
        ])
        this.retiredInvokers.delete(invoker)
        this.retirementPromises.delete(invoker)
        return
      }
      if (capabilities.length === 0) {
        this.remoteSession = undefined
        this.remoteInvoker = undefined
        invoker.disable()
        // dispose() 在首个 await 前同步停 heartbeat 并发 session/close；ACK 等待留在后台，
        // 不把额外 2s 叠加到 bootstrap 总预算。显式 runtime.dispose 的正常路径仍 await。
        this.closeRemotePairInBackground(session, invoker)
        return
      }
      this.remote = freezeRemoteSnapshot(capabilities)
      this.snapshotChanged()
    } catch {
      if (this.remoteSession === session) this.remoteSession = undefined
      if (this.remoteInvoker === invoker) this.remoteInvoker = undefined
      invoker.disable()
      await Promise.all([
        session.dispose().catch(() => {}),
        invoker.dispose().catch(() => {}),
      ])
      this.retiredInvokers.delete(invoker)
      this.retirementPromises.delete(invoker)
    }
  }

  private handleDisconnected(
    session: IntegrationGatewaySession,
    invoker: IntegrationSubsessionInvoker,
  ): void {
    if (
      this.disposed ||
      this.remoteSession !== session ||
      this.remoteInvoker !== invoker
    ) return
    this.remoteSession = undefined
    this.remoteInvoker = undefined
    this.retireInvoker(invoker)
    this.closeSessionInBackground(session)
    this.remote = Object.freeze([])
    this.snapshotChanged()
  }

  private snapshotChanged(): void {
    this.generationValue += 1
    revokeToolDefinitionCacheLease(this.activeCacheLease)
    this.activeCacheLease = undefined
    this.releaseOwnedDefinitions()
    this.tools = Object.freeze([])
    this.resolvedGeneration = -1
    this.resolvedCoreSignature = ''
  }

  private releaseOwnedDefinitions(): void {
    if (this.ownedDefinitionKeys.size === 0) return
    releaseDefinitions(this.ownedDefinitionKeys)
    this.ownedDefinitionKeys = new Set()
  }

  private replaceOwnedDefinitions(nextKeys: Set<string>): void {
    const removed = new Set(
      [...this.ownedDefinitionKeys].filter(key => !nextKeys.has(key)),
    )
    const added = new Set(
      [...nextKeys].filter(key => !this.ownedDefinitionKeys.has(key)),
    )
    releaseDefinitions(removed)
    retainDefinitions(added)
    this.ownedDefinitionKeys = nextKeys
  }

  private closeSessionInBackground(session: IntegrationGatewaySession): void {
    const closing = session.dispose().catch(() => {})
    this.backgroundCloses.add(closing)
    void closing.then(() => this.backgroundCloses.delete(closing))
  }

  private closeRemotePairInBackground(
    session: IntegrationGatewaySession,
    invoker: IntegrationSubsessionInvoker,
  ): void {
    invoker.disable()
    const closing = Promise.all([
      session.dispose().catch(() => {}),
      invoker.dispose().catch(() => {}),
    ]).then(() => {})
    this.backgroundCloses.add(closing)
    void closing.then(() => this.backgroundCloses.delete(closing))
  }

  private retireInvoker(invoker: IntegrationSubsessionInvoker): void {
    invoker.disable()
    if (this.retiredInvokers.has(invoker)) return
    this.retiredInvokers.add(invoker)
    const draining = invoker.waitForIdle()
      .then(() => invoker.dispose())
      .catch(() => {})
    const retirement = draining.then(() => {
      this.retiredInvokers.delete(invoker)
      this.retirementPromises.delete(invoker)
    })
    this.retirementPromises.set(invoker, retirement)
  }

  private async disposeInternal(): Promise<void> {
    this.disposed = true
    const session = this.remoteSession
    const invoker = this.remoteInvoker
    invoker?.disable()
    for (const retired of this.retiredInvokers) retired.disable()
    this.remoteSession = undefined
    this.remoteInvoker = undefined
    const hadSnapshot = this.local.length > 0 || this.remote.length > 0
    this.local = Object.freeze([])
    this.remote = Object.freeze([])
    revokeToolDefinitionCacheLease(this.activeCacheLease)
    this.activeCacheLease = undefined
    this.releaseOwnedDefinitions()
    this.tools = Object.freeze([])
    this.resolvedGeneration = -1
    this.resolvedCoreSignature = ''
    if (hadSnapshot) this.generationValue += 1
    const invokers = new Set(this.retiredInvokers)
    const retirements = [...this.retirementPromises.values()]
    this.retiredInvokers.clear()
    this.retirementPromises.clear()
    if (invoker) invokers.add(invoker)
    const closes = [
      ...this.backgroundCloses,
      ...[...invokers].map(owner => owner.dispose()),
      ...retirements,
    ]
    if (session) closes.push(session.dispose())
    await Promise.all(closes.map(close => close.catch(() => {})))
  }
}

const CLOSED_REMOTE_INVOKER = {
  async invoke(): Promise<never> {
    throw new Error('integration gateway is not ready')
  },
}
