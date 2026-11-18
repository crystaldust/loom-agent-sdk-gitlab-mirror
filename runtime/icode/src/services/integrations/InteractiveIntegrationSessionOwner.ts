import { switchSession } from '../../bootstrap/state.js'
import type { Tools } from '../../Tool.js'
import type { SessionId } from '../../types/ids.js'
import { isMcpTool } from '../../services/mcp/utils.js'
import {
  IntegrationGatewayRuntime,
  type StartedIntegrationGatewayRuntime,
} from './IntegrationGatewayRuntime.js'

type InteractiveIntegrationRuntime = Pick<
  IntegrationGatewayRuntime,
  'dispose' | 'getIntegrationTools'
>

export type InteractiveIntegrationRuntimeFactory = (options: {
  integrationSubsessionDelegation?: boolean
}) => {
  runtime: InteractiveIntegrationRuntime
  ready: Promise<void>
}

export type InteractiveSessionChanged = (
  localSessionId: string,
) => Promise<void>

export type InteractiveIntegrationLaunchMode = {
  isNonInteractiveSession: boolean
  remoteMode?: boolean
  directConnectMode?: boolean
  sshMode?: boolean
}

type Transition = {
  localSessionId: string
  cancelled: Promise<void>
  cancel: () => void
  promise: Promise<void>
}

const EMPTY_TOOLS: Tools = Object.freeze([])

function defaultRuntimeFactory(options: { integrationSubsessionDelegation?: boolean }): StartedIntegrationGatewayRuntime {
  return IntegrationGatewayRuntime.start(options)
}

/**
 * Interactive TUI 的 IntegrationGatewayRuntime 生命周期所有者。
 *
 * REPL mount 可以承载多次本地主 Agent session；owner 以 local session id
 * 为 key，确保 mount 生命周期不会被误当成 session 生命周期。切换时先同步撤下旧
 * runtime，再异步释放；新 bootstrap 与旧 close 并行，但旧 close 完成前不会发布新快照。
 */
export class InteractiveIntegrationSessionOwner {
  private activeLocalSessionId: string | undefined
  private activeRuntime: InteractiveIntegrationRuntime | undefined
  private bootstrappingRuntime: InteractiveIntegrationRuntime | undefined
  private transition: Transition | undefined
  private pendingDisposals = new Set<Promise<void>>()
  private runtimeDisposals = new WeakMap<object, Promise<void>>()
  private disposePromise: Promise<void> | undefined
  private disposed = false

  constructor(
    private readonly options: {
      runtimeFactory?: InteractiveIntegrationRuntimeFactory
      integrationSubsessionDelegation?: boolean
    } = {},
  ) {}

  ensureSession(localSessionId: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.transition?.localSessionId === localSessionId) {
      return this.transition.promise
    }
    if (
      this.activeLocalSessionId === localSessionId &&
      this.activeRuntime !== undefined
    ) {
      return Promise.resolve()
    }

    const previousTransition = this.transition
    previousTransition?.cancel()

    // 新 key 一到就让旧 runtime 对后续调用不可见；dispose 与新 bootstrap
    // 可以重叠，但 publish 会等待这些旧 owner 完成释放。
    const retiredDisposals: Promise<void>[] = []
    if (this.activeRuntime) {
      retiredDisposals.push(this.scheduleDispose(this.activeRuntime))
    }
    if (this.bootstrappingRuntime) {
      retiredDisposals.push(this.scheduleDispose(this.bootstrappingRuntime))
    }
    this.activeRuntime = undefined
    this.activeLocalSessionId = undefined
    this.bootstrappingRuntime = undefined

    let cancelTransition!: () => void
    const cancelled = new Promise<void>(resolve => {
      cancelTransition = resolve
    })
    const transition = {
      localSessionId,
      cancelled,
      cancel: cancelTransition,
      promise: Promise.resolve(),
    } satisfies Transition
    transition.promise = (async () => {
      await previousTransition?.promise.catch(() => {})
      if (!this.isCurrent(transition)) return

      let started: ReturnType<InteractiveIntegrationRuntimeFactory>
      try {
        started = (this.options.runtimeFactory ?? defaultRuntimeFactory)({
          integrationSubsessionDelegation: this.options.integrationSubsessionDelegation,
        })
      } catch {
        return
      }
      const candidate = started.runtime
      this.bootstrappingRuntime = candidate

      const readyOutcome = await Promise.race([
        started.ready.then(
          () => 'ready' as const,
          () => 'failed' as const,
        ),
        transition.cancelled.then(() => 'cancelled' as const),
      ])
      if (readyOutcome !== 'ready' || !this.isCurrent(transition)) {
        if (this.bootstrappingRuntime === candidate) {
          this.bootstrappingRuntime = undefined
        }
        this.scheduleDispose(candidate)
        return
      }

      // 旧 socket close 与新 bootstrap 并行；发布前汇合，保证新的 turn
      // 不会在旧 runtime 尚未释放时看到新 owner。
      await Promise.all(retiredDisposals)
      if (!this.isCurrent(transition)) {
        if (this.bootstrappingRuntime === candidate) {
          this.bootstrappingRuntime = undefined
        }
        this.scheduleDispose(candidate)
        return
      }

      this.bootstrappingRuntime = undefined
      this.activeLocalSessionId = localSessionId
      this.activeRuntime = candidate
    })()
    this.transition = transition
    return transition.promise
  }

  getIntegrationTools(coreTools: Tools): Tools {
    // REPL startup 会把已连接 MCP 作为 initialTools 传入；SDK no-prefix MCP
    // 的裸 name 不能触发 runtime 的核心工具 fail-closed 路径。真正的 built-in
    // 与额外非 MCP 工具仍完整传递，保留其 name/alias 冲突保护。
    const protectedCoreTools = coreTools.filter(tool => !isMcpTool(tool))
    return this.activeRuntime?.getIntegrationTools(protectedCoreTools) ?? EMPTY_TOOLS
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.transition?.cancel()
    if (this.activeRuntime) this.scheduleDispose(this.activeRuntime)
    if (this.bootstrappingRuntime) {
      this.scheduleDispose(this.bootstrappingRuntime)
    }
    this.activeRuntime = undefined
    this.activeLocalSessionId = undefined
    this.bootstrappingRuntime = undefined

    this.disposePromise = (async () => {
      await this.transition?.promise.catch(() => {})
      while (this.pendingDisposals.size > 0) {
        await Promise.all([...this.pendingDisposals])
      }
    })()
    return this.disposePromise
  }

  private isCurrent(transition: Transition): boolean {
    return !this.disposed && this.transition === transition
  }

  private scheduleDispose(runtime: InteractiveIntegrationRuntime): Promise<void> {
    const existing = this.runtimeDisposals.get(runtime)
    if (existing) return existing
    const disposing = runtime.dispose().catch(() => {})
    this.runtimeDisposals.set(runtime, disposing)
    this.pendingDisposals.add(disposing)
    void disposing.then(() => this.pendingDisposals.delete(disposing))
    return disposing
  }
}

export function shouldStartInteractiveIntegrationSessionOwner(
  mode: InteractiveIntegrationLaunchMode,
): boolean {
  return !(
    mode.isNonInteractiveSession ||
    mode.remoteMode ||
    mode.directConnectMode ||
    mode.sshMode
  )
}

/**
 * 只为本地 interactive main REPL/chooser 建立 owner。
 * cleanup 必须先注册再等待 bootstrap，进程在启动期退出时才能取消并回收 late runtime。
 */
export async function startInteractiveIntegrationSessionOwner({
  mode,
  localSessionId,
  registerCleanup,
  ownerFactory = () => new InteractiveIntegrationSessionOwner(),
}: {
  mode: InteractiveIntegrationLaunchMode
  localSessionId: string
  registerCleanup: (cleanup: () => Promise<void>) => unknown
  ownerFactory?: () => InteractiveIntegrationSessionOwner
}): Promise<InteractiveIntegrationSessionOwner | undefined> {
  if (!shouldStartInteractiveIntegrationSessionOwner(mode)) return undefined
  const owner = ownerFactory()
  registerCleanup(() => owner.dispose())
  await owner.ensureSession(localSessionId)
  return owner
}

/**
 * REPL 内 `/resume` 与 `/branch` 共用的真实 local-session 切换边界。
 * local id/project dir 先原子切换，随后等待对应 integration runtime bootstrap。
 */
export async function switchInteractiveSession({
  sessionId,
  projectDir,
  onSessionChanged,
}: {
  sessionId: SessionId
  projectDir: string | null
  onSessionChanged?: InteractiveSessionChanged
}): Promise<void> {
  switchSession(sessionId, projectDir)
  await onSessionChanged?.(sessionId)
}
