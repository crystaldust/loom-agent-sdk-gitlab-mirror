/**
 * ACP socket 上的 JSON-RPC 端点机械（acp_ade 协议面 SSOT，spec docs/specs/2026-07-21-acp-socket-rpc-core-design.md）。
 *
 * 收敛 tunnelClient（LLM 隧道，长连接池化）与 acpClient（子会话，一次性会话）此前平行实现的
 * 帧级协议面：pending 分发、heartbeat/heartbeat_ack 识别、服务端→客户端 request 一律 -32601、
 * initialize 帧形状、出站帧构造、batch 数组帧展开。协议演进（-32602 分码 / ack 带 payload /
 * initialize 形状）只改本文件。
 *
 * 刻意不承载的（per-client 策略，勿上收）：idle / absolute / 半开判死等活性策略、心跳定时器、
 * socket 生命周期（代际隔离、孤儿回收）、错误类目（经 mapRpcError hook 注入）。
 * 帧**发送**也留在调用点——tunnelClient 握手期在未发布的局部 socket 上发帧，core 持有
 * 「当前 socket」会破坏代际隔离；唯一例外是 -32601 回复走 sendToLive（两端现状都是
 * 「尽力发当前连接、断了静默」）。
 */

/** 心跳帧（服务端以 {type:'heartbeat_ack'} 应答；帧形状变更只改此处） */
export const HEARTBEAT_FRAME = '{"type":"heartbeat"}'

/** initialize params 形状 SSOT：serviceMode 区分同端点的两种连接（Agent=子会话 / LLM=隧道），
 *  ade 服务端必填（缺失 -32602 "Service mode not specified"）。 */
export type InitializeContext = {
  sessionId?: string
  modelRoutingRevision?: string
}

function initializeContextMeta(context?: InitializeContext): Record<string, string> {
  const sessionId = context?.sessionId
  const modelRoutingRevision = context?.modelRoutingRevision?.trim()
  return {
    ...(sessionId?.trim() ? { sessionId } : {}),
    ...(modelRoutingRevision ? { modelRoutingRevision } : {}),
  }
}

export function initializeParams(
  serviceMode: 'Agent' | 'LLM',
  clientName: string,
  context?: InitializeContext,
): Record<string, unknown> {
  return {
    protocolVersion: 2,
    info: { name: clientName, version: '0' },
    capabilities: {},
    _meta: { serviceMode, ...initializeContextMeta(context) },
  }
}

export interface AcpRpcRequestStartInfo {
  id: string | number
  method: string
  traceId?: string
}

export interface AcpRpcRequestEndInfo {
  id: string | number
  method?: string
  traceId?: string
  durationMs?: number
  status: 'ok' | 'error' | 'rejected' | 'failed_all'
  rpcCode?: number
  error?: unknown
}

export interface AcpRpcHooks {
  /** -32601 回复出口：尽力发到当前活跃 socket（连接已断/未发布时抛错被吞，静默）。 */
  sendToLive: (data: string) => void
  /** 每个解析成功的入站帧（含 heartbeat_ack / 外来帧）——tunnel 半开判死的「任何入站即活」口径。 */
  onFrame?: (msg: Record<string, unknown>) => void
  /** 协议合法进度帧（我方响应 / 服务端 request / heartbeat_ack）——subsession idle 的「有进度才
   *  续命」口径（畸形帧 / 外来会话帧不算进度，review #2）。 */
  onActivity?: () => void
  /** 非 ack、非响应、非服务端 request 的其余帧（method 通知：session/update、_aicoda.tech/llm/stream）。 */
  onNotification?: (msg: Record<string, unknown>) => void
  /** 响应 error 对象 → 各端错误类目（LlmTunnelRpcError / JsonRpcError）。 */
  mapRpcError: (error: { code?: number; message?: string; data?: unknown }) => Error
  /** 出站 request/notify params 统一变换（acpClient 的 traceId 注入唯一入口）；缺省恒等。 */
  mapOutboundParams?: (params: unknown) => unknown
  /** 可观测性钩子：出站 request 构造完成时触发（不得抛错影响主流程）。 */
  onRequestStart?: (info: AcpRpcRequestStartInfo) => void
  /** 可观测性钩子：pending request 收到响应或被拒绝时触发（不得抛错影响主流程）。 */
  onRequestEnd?: (info: AcpRpcRequestEndInfo) => void
}

interface PendingEntry {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  method?: string
  traceId?: string
  startedAt: number
}

function extractTraceIdFromParams(params: unknown): string | undefined {
  if (!params || typeof params !== 'object') return undefined
  const meta = (params as { _meta?: unknown })._meta
  if (!meta || typeof meta !== 'object') return undefined
  const traceId = (meta as { traceId?: unknown }).traceId
  return typeof traceId === 'string' && traceId.length > 0 ? traceId : undefined
}

export class AcpRpcCore {
  private idSeq = 1
  private readonly pending = new Map<string | number, PendingEntry>()

  constructor(private readonly hooks: AcpRpcHooks) {}

  nextId(): number {
    return this.idSeq++
  }

  /** 登记 id 的待响应 promise（由 handleFrame 按 msg.id resolve/reject；failPending 断连兜底）。 */
  register(id: string | number, meta?: { method?: string; traceId?: string }): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) =>
      this.pending.set(id, {
        resolve,
        reject,
        method: meta?.method,
        traceId: meta?.traceId,
        startedAt: Date.now(),
      }),
    )
  }

  has(id: string | number): boolean {
    return this.pending.has(id)
  }

  /** send 同步抛（socket 已断）时的回滚：出队并把错误经已注册的 promise 交给持有方。 */
  rejectPending(id: string | number, e: Error): void {
    const entry = this.pending.get(id)
    this.pending.delete(id)
    if (entry) {
      this.emitRequestEnd({
        id,
        method: entry.method,
        traceId: entry.traceId,
        durationMs: Date.now() - entry.startedAt,
        status: 'rejected',
        error: e,
      })
      entry.reject(e)
    }
  }

  /** 出队但不 reject（teardown 帧未发出时的静默丢弃口径：ack promise 已由调用方另行兜底）。 */
  discard(id: string | number): void {
    this.pending.delete(id)
  }

  /** 断连/取消：reject 全部在等响应的 pending（不空等满段超时），清空 map。 */
  failPending(e: Error): void {
    const now = Date.now()
    for (const [id, p] of this.pending.entries()) {
      this.emitRequestEnd({
        id,
        method: p.method,
        traceId: p.traceId,
        durationMs: now - p.startedAt,
        status: 'failed_all',
        error: e,
      })
      p.reject(e)
    }
    this.pending.clear()
  }

  requestFrame(id: string | number, method: string, params: unknown): string {
    const mapped = this.mapParams(params)
    const traceId = extractTraceIdFromParams(mapped)
    const entry = this.pending.get(id)
    if (entry) {
      entry.method = method
      if (traceId) entry.traceId = traceId
      entry.startedAt = Date.now()
    }
    try {
      this.hooks.onRequestStart?.({ id, method, traceId })
    } catch {
      /* 观测钩子异常不上控制流 */
    }
    return JSON.stringify({ jsonrpc: '2.0', id, method, params: mapped })
  }

  notifyFrame(method: string, params: unknown): string {
    return JSON.stringify({ jsonrpc: '2.0', method, params: this.mapParams(params) })
  }

  /**
   * 入站帧统一分派：JSON parse（失败静默丢弃，不算活性）→ batch 数组展开（契约
   * acp-v2-interface.md §头部「也接受 batch 数组」）→ 逐帧：
   * heartbeat_ack 吞掉；{id, result|error} 按 pending 分发（error 经 mapRpcError）；
   * {id, method} 服务端 request 一律 -32601（本端不提供 client 方法，防对端悬挂）；
   * 其余交 onNotification。
   */
  handleFrame(data: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    const frames: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
    for (const frame of frames) {
      if (frame !== null && typeof frame === 'object') this.handleOne(frame as Record<string, unknown>)
    }
  }

  private handleOne(msg: Record<string, unknown>): void {
    this.hooks.onFrame?.(msg)
    if (msg.type === 'heartbeat_ack') {
      this.hooks.onActivity?.()
      return
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      // 活性先于 pending 查找：未知 id 的响应也是服务端在处理的证据（与 acpClient 现状同口径）
      this.hooks.onActivity?.()
      const id = msg.id as string | number
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      const durationMs = Date.now() - p.startedAt
      if (msg.error) {
        const rawErr = msg.error as { code?: number; message?: string; data?: unknown }
        const mappedErr = this.hooks.mapRpcError(rawErr)
        this.emitRequestEnd({
          id,
          method: p.method,
          traceId: p.traceId,
          durationMs,
          status: 'error',
          rpcCode: rawErr.code,
          error: mappedErr,
        })
        p.reject(mappedErr)
      } else {
        this.emitRequestEnd({
          id,
          method: p.method,
          traceId: p.traceId,
          durationMs,
          status: 'ok',
        })
        p.resolve(msg.result)
      }
      return
    }
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this.hooks.onActivity?.()
      try {
        this.hooks.sendToLive(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } }))
      } catch {
        /* 连接已断/未发布，静默 */
      }
      return
    }
    this.hooks.onNotification?.(msg)
  }

  private emitRequestEnd(info: AcpRpcRequestEndInfo): void {
    try {
      this.hooks.onRequestEnd?.(info)
    } catch {
      /* 观测钩子异常不上控制流 */
    }
  }

  private mapParams(params: unknown): unknown {
    return this.hooks.mapOutboundParams ? this.hooks.mapOutboundParams(params) : params
  }
}
