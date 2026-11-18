import { extractRawError } from "@loom/host-protocol";
import { resolveHostSessionId } from "../../bootstrap/threadContext.js";
import { acpLog } from "../acp/acpLog.js";
import {
  AcpRpcCore,
  HEARTBEAT_FRAME,
  initializeParams,
} from "../acp/socketRpc.js";
import { LOOM_PRODUCT_NAME } from "../../constants/product.js";
import { LOOM_SESSION_TYPE_A2A } from "../loomSessionType.js";
import {
  buildConnectUrl,
  type AcpSocket,
  type AcpSocketFactory,
} from "../../tools/AdeSubsessionTool/acpClient.js";
import { prodSocketFactory } from "../../tools/AdeSubsessionTool/socketFactory.js";
import type { SubsessionIdentity } from "../../tools/AdeSubsessionTool/types.js";
import { parseAdeIntegrationCapabilities } from "./protocol.js";
import type { IntegrationCapability } from "./types.js";

const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 10_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const CLOSE_ACK_TIMEOUT_MS = 2_000;
const MAX_SOCKET_CLOSE_ATTEMPTS = 2;
const SESSION_TITLE = `${LOOM_PRODUCT_NAME} Integration Gateway`;

type SessionState =
  | "idle"
  | "connecting"
  | "ready"
  | "disposing"
  | "closed";

type DisconnectSource = "close" | "error";
type SocketCloseRecord = {
  state: "closing" | "failed" | "closed";
  attempts: number;
};
type ConnectionAttempt = {
  promise?: Promise<AcpSocket>;
  disconnectSource?: DisconnectSource;
  socket?: AcpSocket;
  cleanupRequested?: boolean;
  cleanupAttempted?: boolean;
};

class BootstrapTimeoutError extends Error {
  constructor() {
    super("integration gateway bootstrap timeout");
  }
}

class InvocationAbortError extends Error {
  constructor() {
    super("integration gateway invocation aborted");
  }
}

class SessionDisposedError extends Error {
  constructor() {
    super("integration gateway disposed");
  }
}

class RpcError extends Error {
  readonly rpcCode: number | undefined;
  readonly rpcData: unknown;

  constructor(
    public readonly code: number | undefined,
    message: string,
    data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
    this.rpcCode = code;
    this.rpcData = data;
  }
}

type SessionOptions = {
  endpoint: string;
  identity: SubsessionIdentity;
  headers?: Record<string, string>;
  socketFactory?: AcpSocketFactory;
  bootstrapTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  onDisconnected?: () => void;
};

/**
 * 本地主 Agent session 独占的 adeworker 目录控制面长连接。它只维护远端能力快照，
 * 不承载业务 prompt，也不替换宿主主会话。
 */
export class IntegrationGatewaySession {
  private state: SessionState = "idle";
  private socket: AcpSocket | undefined;
  private connectingAttempt: ConnectionAttempt | undefined;
  private startPromise: Promise<readonly IntegrationCapability[]> | undefined;
  private disposePromise: Promise<void> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private capabilities: readonly IntegrationCapability[] = [];
  private sessionIdValue: string | undefined;
  /** 固定宿主日志归属，socket 回调可能没有 ALS，且 thread 映射可能已在拆除时删除。 */
  private hostSessionId: string | undefined;
  private generationValue = 0;
  private disconnectedNotified = false;
  private readonly socketCloseStates = new WeakMap<
    AcpSocket,
    SocketCloseRecord
  >();
  private readonly socketAttempts = new WeakMap<AcpSocket, ConnectionAttempt>();
  private readonly pendingSocketReclaims = new Set<AcpSocket>();

  private readonly rpc = new AcpRpcCore({
    sendToLive: (data) => {
      if (!this.socket)
        throw new Error("integration gateway socket unavailable");
      this.socket.send(data);
    },
    mapRpcError: (error) =>
      new RpcError(
        error.code,
        String(error.message ?? "jsonrpc error"),
        error.data,
      ),
    onRequestEnd: (info) => {
      if (info.status === "error" || info.status === "rejected") {
        acpLog(
          "acp_rpc_request_end",
          {
            channel: "integration_gateway",
            host: this.hostForLog(),
            sessionId: this.sessionIdValue ?? null,
            generation: this.generationValue,
            rpcId: info.id,
            method: info.method ?? null,
            durationMs: info.durationMs ?? null,
            status: info.status,
            ...(info.rpcCode !== undefined ? { rpcCode: info.rpcCode } : {}),
            ...(info.error !== undefined ? { rawError: extractRawError(info.error) } : {}),
          },
          { level: "warn", sessionId: this.hostSessionId },
        );
      }
    },
  });

  constructor(private readonly options: SessionOptions) {}

  private hostForLog(): string {
    try {
      return new URL(this.options.endpoint).host;
    } catch {
      return "unknown";
    }
  }

  get sessionId(): string | undefined {
    return this.sessionIdValue;
  }

  get generation(): number {
    return this.generationValue;
  }

  start(signal?: AbortSignal): Promise<readonly IntegrationCapability[]> {
    if (this.startPromise) return this.startPromise;
    if (this.state === "ready") return Promise.resolve(this.capabilities);
    if (this.state !== "idle")
      return Promise.reject(
        new Error("integration gateway cannot start after close"),
      );

    this.hostSessionId = resolveHostSessionId();
    this.state = "connecting";
    this.startPromise = this.startInternal(signal);
    return this.startPromise;
  }

  dispose(): Promise<void> {
    if (this.state === "closed") this.retryOwnedSocketReclaims();
    if (this.disposePromise) return this.disposePromise;
    this.disposePromise = this.disposeInternal();
    return this.disposePromise;
  }

  private async startInternal(
    signal?: AbortSignal,
  ): Promise<readonly IntegrationCapability[]> {
    const deadline =
      Date.now() +
      (this.options.bootstrapTimeoutMs ?? DEFAULT_BOOTSTRAP_TIMEOUT_MS);
    const factory = this.options.socketFactory ?? prodSocketFactory;
    if (signal?.aborted) {
      this.state = "closed";
      throw new InvocationAbortError();
    }

    const attempt: ConnectionAttempt = {};
    this.connectingAttempt = attempt;
    const startedAt = Date.now();
    acpLog(
      "integration_gateway_connect_start",
      { host: this.hostForLog(), generation: this.generationValue },
      { sessionId: this.hostSessionId },
    );
    try {
      const socketPromise = factory(
        buildConnectUrl(
          this.options.endpoint,
          "",
          this.options.identity.user_id,
        ),
        {
          onMessage: (data) => this.rpc.handleFrame(data),
          onClose: (code) =>
            this.handleDisconnected(
              new Error(
                `integration gateway socket closed: ${code ?? "unknown"}`,
              ),
              "close",
              attempt,
            ),
          onError: (error) => this.handleDisconnected(error, "error", attempt),
        },
        this.options.headers ? { headers: this.options.headers } : undefined,
      );
      attempt.promise = socketPromise;
      this.observeConnectionAttempt(attempt);
      const socket = await this.withBootstrapBudget(
        socketPromise,
        deadline,
        signal,
      );
      if (this.state !== "connecting") {
        this.requestConnectionAttemptReclaim(
          attempt,
          attempt.disconnectSource ?? "error",
        );
        throw new SessionDisposedError();
      }
      this.socket = socket;
      this.releaseConnectionAttemptSocket(attempt, socket);

      const sessionNew = await this.bootstrapRequest(
        "session/new",
        {
          workspace_id: this.options.identity.workspace_id,
          ...(this.options.identity.user_id
            ? { user_id: this.options.identity.user_id }
            : {}),
          ade_id: this.options.identity.ade_id,
          ade_role: this.options.identity.ade_role,
          project_id: this.options.identity.project_id,
          client_type: "app",
          process_mode: "default",
          session_type: LOOM_SESSION_TYPE_A2A,
          title: SESSION_TITLE,
        },
        deadline,
        signal,
      );
      const sessionId = asRecord(sessionNew)?.sessionId;
      if (typeof sessionId !== "string" || sessionId.length === 0) {
        throw new Error("integration gateway session/new missing sessionId");
      }
      this.sessionIdValue = sessionId;

      const initialize = await this.bootstrapRequest(
        "initialize",
        initializeParams("Agent", "loom-icode-integration-gateway", {
          sessionId,
        }),
        deadline,
        signal,
      );
      const initializeRecord = asRecord(initialize);
      const protocolVersion = initializeRecord?.protocolVersion;
      const agentCapabilities = asRecord(initializeRecord?.agentCapabilities);
      if (
        (protocolVersion !== 1 && protocolVersion !== 2) ||
        !agentCapabilities
      ) {
        throw new Error(
          "integration gateway initialize response failed validation",
        );
      }

      const parsed = parseAdeIntegrationCapabilities(agentCapabilities);
      this.capabilities = Object.freeze(
        parsed.capabilities.map((capability) =>
          Object.freeze({ ...capability }),
        ),
      );
      this.state = "ready";
      this.generationValue += 1;
      acpLog(
        "integration_gateway_ready",
        {
          host: this.hostForLog(),
          sessionId,
          generation: this.generationValue,
          capabilityCount: this.capabilities.length,
          durationMs: Date.now() - startedAt,
        },
        { sessionId: this.hostSessionId },
      );
      this.startHeartbeat();
      return this.capabilities;
    } catch (error) {
      const failure = toError(error);
      acpLog(
        "integration_gateway_failed",
        {
          host: this.hostForLog(),
          sessionId: this.sessionIdValue ?? null,
          generation: this.generationValue,
          durationMs: Date.now() - startedAt,
          rawError: extractRawError(error),
        },
        { level: "warn", sessionId: this.hostSessionId },
      );
      this.rpc.failPending(failure);
      this.clearHeartbeat();
      this.clearSnapshot();
      const socket = this.socket;
      this.state = "closed";
      if (this.closeSocketFailSafe(socket) && this.socket === socket) {
        this.socket = undefined;
      }
      if (!socket) this.requestConnectionAttemptReclaim(attempt, "error");
      throw failure;
    } finally {
      if (this.connectingAttempt === attempt) {
        this.connectingAttempt = undefined;
      }
    }
  }

  private handleDisconnected(
    error: Error,
    source: DisconnectSource,
    attempt?: ConnectionAttempt,
  ): void {
    const socket = this.socket;
    if (attempt) this.requestConnectionAttemptReclaim(attempt, source);
    if (this.state === "disposing") {
      this.rpc.failPending(error);
      if (!socket && source === "error") this.retryOwnedSocketReclaims();
      else this.reclaimDisconnectedSocket(socket, source);
      return;
    }
    if (this.state === "closed") {
      if (!socket && source === "error") this.retryOwnedSocketReclaims();
      else this.reclaimDisconnectedSocket(socket, source);
      return;
    }

    this.rpc.failPending(error);
    this.clearHeartbeat();
    const prevSessionId = this.sessionIdValue;
    // close()/onError 可能同步回调 onClose；先标记 session closed
    // 让重入断连只更新 transport 回收状态，不重复推进 generation。
    this.state = "closed";
    this.reclaimDisconnectedSocket(socket, source);
    if (!socket && !attempt && this.connectingAttempt) {
      this.requestConnectionAttemptReclaim(this.connectingAttempt, source);
    }
    this.clearSnapshot();
    this.generationValue += 1;
    acpLog(
      "integration_gateway_disconnected",
      {
        host: this.hostForLog(),
        sessionId: prevSessionId ?? null,
        generation: this.generationValue,
        source,
        rawError: extractRawError(error),
      },
      { level: "warn", sessionId: this.hostSessionId },
    );
    if (!this.disconnectedNotified) {
      this.disconnectedNotified = true;
      try {
        this.options.onDisconnected?.();
      } catch {
        /* 生命周期回调异常不坏连接清理 */
      }
    }
  }

  private async disposeInternal(): Promise<void> {
    if (this.state === "closed") return;
    this.state = "disposing";
    this.clearHeartbeat();

    const socket = this.socket;
    const sessionId = this.sessionIdValue;
    this.rpc.failPending(new SessionDisposedError());
    const hadSnapshot =
      this.sessionIdValue !== undefined || this.capabilities.length > 0;
    this.clearSnapshot();
    if (hadSnapshot) this.generationValue += 1;

    if (socket && sessionId) {
      const closeId = this.rpc.nextId();
      const closeAck = this.rpc.register(closeId);
      let sent = false;
      try {
        socket.send(
          this.rpc.requestFrame(closeId, "session/close", { sessionId }),
        );
        sent = true;
      } catch {
        this.rpc.discard(closeId);
      }
      if (sent) await settleWithin(closeAck, CLOSE_ACK_TIMEOUT_MS);
    }

    this.rpc.failPending(new SessionDisposedError());
    this.state = "closed";
    acpLog(
      "integration_gateway_disposed",
      {
        host: this.hostForLog(),
        sessionId: sessionId ?? null,
        generation: this.generationValue,
      },
      { sessionId: this.hostSessionId },
    );
    if ((await this.closeSocketForDispose(socket)) && this.socket === socket) {
      this.socket = undefined;
    }
    if (!socket && this.connectingAttempt) {
      this.requestConnectionAttemptReclaim(this.connectingAttempt, "error");
    }
  }

  private bootstrapRequest(
    method: string,
    params: unknown,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.socket)
      return Promise.reject(
        new Error("integration gateway socket unavailable"),
      );
    const id = this.rpc.nextId();
    const response = this.rpc.register(id);
    try {
      this.socket.send(this.rpc.requestFrame(id, method, params));
    } catch (error) {
      this.rpc.rejectPending(id, toError(error));
    }
    return this.withBootstrapBudget(response, deadline, signal);
  }

  private withBootstrapBudget<T>(
    promise: Promise<T>,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      // request 已登记后 signal 可能在 socket.send 同步回调里切换；消费原 promise，
      // 后续 catch 的 failPending 才不会产生无人持有的 rejection。
      void promise.catch(() => {});
      return Promise.reject(new InvocationAbortError());
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      void promise.catch(() => {});
      return Promise.reject(new BootstrapTimeoutError());
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        action();
      };
      const onAbort = () => finish(() => reject(new InvocationAbortError()));
      const timer = setTimeout(
        () => finish(() => reject(new BootstrapTimeoutError())),
        remaining,
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      );
    });
  }

  private startHeartbeat(): void {
    const interval =
      this.options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    if (interval <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.state !== "ready") return;
      try {
        this.socket?.send(HEARTBEAT_FRAME);
      } catch (error) {
        this.handleDisconnected(toError(error), "error");
      }
    }, interval);
  }

  private clearHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private clearSnapshot(): void {
    this.sessionIdValue = undefined;
    this.capabilities = [];
  }

  private markSocketClosed(socket: AcpSocket | undefined): void {
    if (!socket) return;
    const closeRecord = this.socketCloseStates.get(socket);
    if (closeRecord) closeRecord.state = "closed";
    else
      this.socketCloseStates.set(socket, {
        state: "closed",
        attempts: 0,
      });
    this.pendingSocketReclaims.delete(socket);
    this.releaseConnectionAttemptSocket(
      this.socketAttempts.get(socket),
      socket,
    );
  }

  private reclaimDisconnectedSocket(
    socket: AcpSocket | undefined,
    source: DisconnectSource,
  ): void {
    if (source === "close") this.markSocketClosed(socket);
    else if (!this.closeSocketFailSafe(socket)) return;
    if (this.socket === socket) this.socket = undefined;
  }

  private closeSocketFailSafe(socket: AcpSocket | undefined): boolean {
    if (!socket) return true;
    let closeRecord = this.socketCloseStates.get(socket);
    if (closeRecord?.state === "closed") {
      this.pendingSocketReclaims.delete(socket);
      return true;
    }
    if (closeRecord?.state === "closing") return false;
    if ((closeRecord?.attempts ?? 0) >= MAX_SOCKET_CLOSE_ATTEMPTS) return false;
    if (!closeRecord) {
      closeRecord = { state: "failed", attempts: 0 };
      this.socketCloseStates.set(socket, closeRecord);
    }
    closeRecord.attempts += 1;
    closeRecord.state = "closing";
    try {
      socket.close();
      this.markSocketClosed(socket);
      return true;
    } catch {
      if (closeRecord.state === "closed") return true;
      closeRecord.state = "failed";
      this.pendingSocketReclaims.add(socket);
      return false;
    }
  }

  private async closeSocketForDispose(
    socket: AcpSocket | undefined,
  ): Promise<boolean> {
    if (!socket) return true;
    if (this.closeSocketFailSafe(socket)) return true;

    // close() 抛错可能与已排入 microtask 的 onClose 竞速；先让
    // “已关闭”确认胜出；否则由 socket 共享预算仲裁本次重试。
    await Promise.resolve();
    if (this.socketCloseStates.get(socket)?.state === "closed") return true;
    return this.closeSocketFailSafe(socket);
  }

  private retryOwnedSocketReclaims(): void {
    const candidates = new Set(this.pendingSocketReclaims);
    if (this.socket) candidates.add(this.socket);
    for (const socket of candidates) {
      if (this.closeSocketFailSafe(socket) && this.socket === socket) {
        this.socket = undefined;
      }
    }
  }

  private observeConnectionAttempt(attempt: ConnectionAttempt): void {
    const socketPromise = attempt.promise;
    if (!socketPromise) return;
    void socketPromise.then(
      (socket) => {
        attempt.promise = undefined;
        attempt.socket = socket;
        this.socketAttempts.set(socket, attempt);
        if (attempt.cleanupRequested)
          this.reclaimConnectionAttemptSocket(attempt);
      },
      () => {
        attempt.promise = undefined;
        attempt.socket = undefined;
      },
    );
  }

  private requestConnectionAttemptReclaim(
    attempt: ConnectionAttempt,
    source: DisconnectSource,
  ): void {
    if (source === "close" || !attempt.disconnectSource) {
      attempt.disconnectSource = source;
    }
    attempt.cleanupRequested = true;
    if (source === "close" && attempt.socket) {
      this.markSocketClosed(attempt.socket);
      return;
    }
    this.reclaimConnectionAttemptSocket(attempt);
  }

  private reclaimConnectionAttemptSocket(attempt: ConnectionAttempt): void {
    const socket = attempt.socket;
    if (!socket || attempt.cleanupAttempted) return;
    attempt.cleanupAttempted = true;
    if (attempt.disconnectSource === "close") this.markSocketClosed(socket);
    else this.closeSocketFailSafe(socket);
  }

  private releaseConnectionAttemptSocket(
    attempt: ConnectionAttempt | undefined,
    socket: AcpSocket,
  ): void {
    if (!attempt || attempt.socket !== socket) return;
    attempt.socket = undefined;
    this.socketAttempts.delete(socket);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

async function settleWithin(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(finish, finish);
  });
}
