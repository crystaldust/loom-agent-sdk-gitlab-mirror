import { describe, expect, it, spyOn } from "bun:test";
import type {
  AcpSocket,
  AcpSocketEvents,
  AcpSocketFactory,
  AcpSocketOpts,
} from "../../../tools/AdeSubsessionTool/acpClient.js";
import { HEARTBEAT_FRAME } from "../../acp/socketRpc.js";
import { IntegrationGatewaySession } from "../IntegrationGatewaySession.js";
import { ADE_INTEGRATION_CAPABILITIES_KEY } from "../protocol.js";

const IDENTITY = {
  user_id: "user 1",
  ade_id: "ade-1",
  workspace_id: "workspace-1",
  ade_role: "Operator",
  project_id: "project-1",
};

const CAPABILITY = {
  name: "gitlab-subagent",
  summary: "操作 GitLab Issue/MR",
  description: "管理 GitLab Issue 和 MR",
};

type Frame = Record<string, any>;
type SendHandler = (frame: Frame, server: FakeAcpServer) => void;

class FakeAcpServer {
  readonly sent: Frame[] = [];
  readonly urls: string[] = [];
  readonly socketOptions: Array<AcpSocketOpts | undefined> = [];
  closeCalls = 0;
  events: AcpSocketEvents | undefined;

  constructor(
    private readonly initializeResult: unknown = {
      protocolVersion: 2,
      agentCapabilities: { [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY] },
    },
    private readonly onSend?: SendHandler,
  ) {}

  readonly factory: AcpSocketFactory = async (url, events, options) => {
    this.urls.push(url);
    this.socketOptions.push(options);
    this.events = events;
    return {
      send: (data: string) => {
        const frame = JSON.parse(data) as Frame;
        this.sent.push(frame);
        if (this.onSend) this.onSend(frame, this);
        else this.respondToLifecycle(frame);
      },
      close: () => {
        this.closeCalls += 1;
      },
    };
  };

  respondToLifecycle(frame: Frame): void {
    if (frame.method === "session/new")
      this.reply(frame, { sessionId: "remote-session-1" });
    else if (frame.method === "initialize")
      this.reply(frame, this.initializeResult);
    else if (frame.method === "session/close") this.reply(frame, {});
  }

  reply(frame: Frame, result: unknown): void {
    queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: frame.id, result }));
  }

  emit(frame: Frame): void {
    this.events?.onMessage(JSON.stringify(frame));
  }

  disconnect(code = 1006): void {
    this.events?.onClose(code);
  }
}

function makeSession(
  server: FakeAcpServer,
  options: {
    bootstrapTimeoutMs?: number;
    heartbeatIntervalMs?: number;
    onDisconnected?: () => void;
  } = {},
): IntegrationGatewaySession {
  return new IntegrationGatewaySession({
    endpoint: "wss://gateway.example/acp/connect?deployment=test",
    identity: IDENTITY,
    headers: { Authorization: "Bearer test-token" },
    socketFactory: server.factory,
    bootstrapTimeoutMs: options.bootstrapTimeoutMs ?? 200,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? 0,
    onDisconnected: options.onDisconnected,
  });
}

describe("IntegrationGatewaySession", () => {
  it("connect 不带 session_id，并按 session/new → initialize 建立能力 snapshot", async () => {
    const server = new FakeAcpServer();
    const session = makeSession(server);

    expect(await session.start()).toEqual([CAPABILITY]);
    expect(server.urls).toEqual([
      "wss://gateway.example/acp/connect?deployment=test&user_id=user%201",
    ]);
    expect(server.socketOptions).toEqual([
      { headers: { Authorization: "Bearer test-token" } },
    ]);
    expect(
      server.sent
        .filter(
          (frame) =>
            frame.method === "session/new" || frame.method === "initialize",
        )
        .map((frame) => frame.method),
    ).toEqual(["session/new", "initialize"]);
    expect(
      server.sent.find((frame) => frame.method === "session/new")?.params,
    ).toEqual({
      workspace_id: "workspace-1",
      user_id: "user 1",
      ade_id: "ade-1",
      ade_role: "Operator",
      project_id: "project-1",
      client_type: "app",
      process_mode: "default",
      session_type: 2,
      title: "Loom Integration Gateway",
    });
    expect(
      server.sent.find((frame) => frame.method === "initialize")?.params._meta,
    ).toMatchObject({ sessionId: "remote-session-1" });
    expect(
      server.sent.filter((frame) => frame.method === "session/prompt"),
    ).toHaveLength(0);
    expect(session.sessionId).toBe("remote-session-1");
    expect(session.generation).toBe(1);

    await session.dispose();
    expect(
      server.sent.filter((frame) => frame.method === "session/close"),
    ).toHaveLength(1);
    expect(
      server.sent.filter((frame) => frame.method === "session/delete"),
    ).toHaveLength(0);
  });

  it("start 是 single-flight，只建立一条 socket", async () => {
    const server = new FakeAcpServer();
    let connectCalls = 0;
    let release: (() => void) | undefined;
    const factory: AcpSocketFactory = (url, events, options) => {
      connectCalls += 1;
      return new Promise<AcpSocket>((resolve) => {
        release = () => {
          void server.factory(url, events, options).then(resolve);
        };
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });

    const first = session.start();
    const second = session.start();
    expect(second).toBe(first);
    expect(connectCalls).toBe(1);
    release?.();
    expect(await first).toEqual([CAPABILITY]);

    await session.dispose();
  });

  it.each([
    ["缺失清单", { protocolVersion: 2, agentCapabilities: {} }],
    [
      "空清单",
      {
        protocolVersion: 2,
        agentCapabilities: { [ADE_INTEGRATION_CAPABILITIES_KEY]: [] },
      },
    ],
    [
      "parser 拒绝的重复清单",
      {
        protocolVersion: 2,
        agentCapabilities: {
          [ADE_INTEGRATION_CAPABILITIES_KEY]: [
            CAPABILITY,
            { ...CAPABILITY, summary: "duplicate" },
          ],
        },
      },
    ],
  ])("%s 时 start 成功并返回空 snapshot", async (_name, initializeResult) => {
    const server = new FakeAcpServer(initializeResult);
    const session = makeSession(server);

    expect(await session.start()).toEqual([]);
    expect(session.sessionId).toBe("remote-session-1");

    await session.dispose();
  });

  it("bootstrap 使用可注入的整段预算，超时后关闭晚期会话", async () => {
    const server = new FakeAcpServer(undefined, (frame, fake) => {
      if (frame.method === "session/new")
        fake.reply(frame, { sessionId: "remote-session-1" });
      // initialize 故意不应答
    });
    const session = makeSession(server, { bootstrapTimeoutMs: 15 });

    await expect(session.start()).rejects.toThrow(
      "integration gateway bootstrap timeout",
    );
    expect(session.sessionId).toBeUndefined();
    expect(server.closeCalls).toBe(1);
  });

  it("bootstrap 发送请求期间发生 abort 时立即按取消收敛，不误等到 timeout", async () => {
    const abortController = new AbortController();
    const server = new FakeAcpServer(undefined, (frame, fake) => {
      if (frame.method === "session/new")
        fake.reply(frame, { sessionId: "remote-session-1" });
      else if (frame.method === "initialize") abortController.abort();
    });
    const session = makeSession(server, { bootstrapTimeoutMs: 50 });

    await expect(session.start(abortController.signal)).rejects.toThrow(
      "integration gateway invocation aborted",
    );
    expect(server.closeCalls).toBe(1);
  });

  it("bootstrap deadline 在同步 send 内耗尽时不产生未处理 rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    let now = 1_000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    let sentSessionNew = false;
    const server = new FakeAcpServer(undefined, (frame) => {
      if (frame.method !== "session/new") return;
      sentSessionNew = true;
      // 只在发送时推进时钟，确定性覆盖 pending 已登记但同步 send 耗尽预算的路径。
      now += 5;
    });
    const session = makeSession(server, { bootstrapTimeoutMs: 1 });

    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(session.start()).rejects.toThrow(
        "integration gateway bootstrap timeout",
      );
      expect(sentSessionNew).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      clock.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("socket 只回调 onError 时也会回收已建立的 transport", async () => {
    const server = new FakeAcpServer();
    const session = makeSession(server);
    await session.start();

    server.events?.onError(new Error("transport failed without close"));

    expect(server.closeCalls).toBe(1);
    expect(session.sessionId).toBeUndefined();
  });

  it("error close 首次抛错不冒充已回收，后续 dispose 会重试成功", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          if (closeAttempts === 1) throw new Error("first close failed");
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    server.events?.onError(new Error("transport error"));
    expect(closeAttempts).toBe(1);

    await session.dispose();
    expect(closeAttempts).toBe(2);
  });

  it("error-only 回收同步触发 onClose 时不重复推进断连代际", async () => {
    const server = new FakeAcpServer();
    let disconnected = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => socket.send(data),
        close: () => {
          socket.close();
          events.onClose(1006);
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
      onDisconnected: () => disconnected++,
    });
    await session.start();

    server.events?.onError(new Error("transport failed without close"));

    expect(server.closeCalls).toBe(1);
    expect(disconnected).toBe(1);
    expect(session.generation).toBe(2);
  });

  it("connecting 期 onError 与 socket resolve 竞态只回收晚到 transport 一次", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeCalls = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connect failed after allocating socket"));
    resolveSocket?.({
      send() {},
      close() {
        closeCalls += 1;
      },
    });

    await expect(starting).rejects.toThrow();
    await Promise.resolve();
    expect(closeCalls).toBe(1);
  });

  it("connecting-late transport 首次 close 抛错后保留所有权，dispose 才重试", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connect failed after allocating socket"));
    resolveSocket?.({
      send() {},
      close() {
        closeAttempts += 1;
        if (closeAttempts === 1) throw new Error("first late close failed");
      },
    });

    await expect(starting).rejects.toThrow();
    await Promise.resolve();
    expect(closeAttempts).toBe(1);

    await session.dispose();
    expect(closeAttempts).toBe(2);
  });

  it("connecting 期 onError 后又收到 onClose：已确认关闭的 late transport 不再 close", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeCalls = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connecting transport error"));
    events?.onClose(1006);
    resolveSocket?.({
      send() {},
      close() {
        closeCalls += 1;
      },
    });

    await expect(starting).rejects.toThrow();
    await Promise.resolve();
    expect(closeCalls).toBe(0);
  });

  it("onError → onClose → bootstrap timeout/finally 后才 resolve：attempt 仍记得 close 已确认", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeCalls = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 10,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connecting transport error"));
    events?.onClose(1006);
    await expect(starting).rejects.toThrow();

    resolveSocket?.({
      send() {},
      close() {
        closeCalls += 1;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeCalls).toBe(0);
  });

  it("factory 在返回 Promise 前同步 onClose：timeout/finally 后 late socket 不再 close", async () => {
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeCalls = 0;
    const socketPromise = new Promise<AcpSocket>((resolve) => {
      resolveSocket = resolve;
    });
    const factory: AcpSocketFactory = (_url, events) => {
      events.onClose(1006);
      return socketPromise;
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 10,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await expect(starting).rejects.toThrow();

    resolveSocket?.({
      send() {},
      close() {
        closeCalls += 1;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeCalls).toBe(0);
  });

  it("onError 无 onClose 且 timeout/finally 后才 resolve：late socket 物理 close exactly once", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeCalls = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 10,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connecting transport error"));
    await expect(starting).rejects.toThrow();

    resolveSocket?.({
      send() {},
      close() {
        closeCalls += 1;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeCalls).toBe(1);
  });

  it("late close 首次抛错后 onClose 能按 attempt 确认该 socket，dispose 不重试", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 10,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connecting transport error"));
    await expect(starting).rejects.toThrow();
    resolveSocket?.({
      send() {},
      close() {
        closeAttempts += 1;
        if (closeAttempts === 1) throw new Error("first late close failed");
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeAttempts).toBe(1);

    events?.onClose(1006);
    await session.dispose();
    expect(closeAttempts).toBe(1);
  });

  it("late close 首次抛错且无 onClose，只在 dispose 时重试一次", async () => {
    let events: AcpSocketEvents | undefined;
    let resolveSocket: ((socket: AcpSocket) => void) | undefined;
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents;
      return await new Promise<AcpSocket>((resolve) => {
        resolveSocket = resolve;
      });
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 10,
      heartbeatIntervalMs: 0,
    });

    const starting = session.start();
    await Promise.resolve();
    events?.onError(new Error("connecting transport error"));
    await expect(starting).rejects.toThrow();
    resolveSocket?.({
      send() {},
      close() {
        closeAttempts += 1;
        if (closeAttempts === 1) throw new Error("first late close failed");
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeAttempts).toBe(1);

    await session.dispose();
    expect(closeAttempts).toBe(2);
  });

  it("dispose 幂等，只发送一次 session/close 并清除 sessionId", async () => {
    const server = new FakeAcpServer();
    const session = makeSession(server);
    await session.start();

    const first = session.dispose();
    const second = session.dispose();
    expect(second).toBe(first);
    await Promise.all([first, second]);

    expect(
      server.sent.filter((frame) => frame.method === "session/close"),
    ).toHaveLength(1);
    expect(session.sessionId).toBeUndefined();
    expect(server.closeCalls).toBe(1);
  });

  it("普通 dispose 的首次 socket.close 抛错时，返回前有界重试一次并清所有权", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    let transport!: AcpSocket;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      transport = {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          if (closeAttempts === 1) throw new Error("first close failed");
        },
      };
      return transport;
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    await session.dispose();

    const ownership = session as unknown as {
      socket: AcpSocket | undefined;
      pendingSocketReclaims: Set<AcpSocket>;
      socketAttempts: WeakMap<AcpSocket, unknown>;
      connectingAttempt: unknown;
    };
    expect(closeAttempts).toBe(2);
    expect(ownership.socket).toBeUndefined();
    expect(ownership.pendingSocketReclaims.size).toBe(0);
    expect(ownership.socketAttempts.has(transport)).toBe(false);
    expect(ownership.connectingAttempt).toBeUndefined();
  });

  it("普通 dispose 首次 close 抛错但 microtask onClose 确认时，不再第二次 close", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    let transport!: AcpSocket;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      transport = {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          if (closeAttempts === 1) {
            queueMicrotask(() => events.onClose(1000));
            throw new Error("close raced with onClose");
          }
        },
      };
      return transport;
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    await session.dispose();
    await Promise.resolve();

    const ownership = session as unknown as {
      socket: AcpSocket | undefined;
      pendingSocketReclaims: Set<AcpSocket>;
      socketAttempts: WeakMap<AcpSocket, unknown>;
    };
    expect(closeAttempts).toBe(1);
    expect(ownership.socket).toBeUndefined();
    expect(ownership.pendingSocketReclaims.size).toBe(0);
    expect(ownership.socketAttempts.has(transport)).toBe(false);
  });

  it("普通 dispose 的 socket.close 连续抛错时只尝试两次，不循环也不产生未处理拒绝", async () => {
    const server = new FakeAcpServer();
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          throw new Error(`close failed ${closeAttempts}`);
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    process.on("unhandledRejection", onUnhandled);
    try {
      await session.dispose();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(closeAttempts).toBe(2);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("dispose 首次 close 抛错并在 onError 中重试时，共享预算阻止 helper 第三次 close", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          if (closeAttempts === 1) {
            queueMicrotask(() =>
              events.onError(new Error("close failed during dispose")),
            );
          }
          if (closeAttempts <= 2)
            throw new Error(`close failed ${closeAttempts}`);
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    await session.dispose();

    expect(closeAttempts).toBe(2);
  });

  it("每次 close 失败都触发 onError 时，同一 socket 的物理 close 仍硬封顶两次", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => socket.send(data),
        close: () => {
          closeAttempts += 1;
          // 旧实现会不断由 onError 重入 close；测试侧只设安全哨兵避免 RED 无界运行。
          if (closeAttempts <= 6) {
            queueMicrotask(() =>
              events.onError(new Error(`transport error ${closeAttempts}`)),
            );
          }
          throw new Error(`close failed ${closeAttempts}`);
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    await session.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(closeAttempts).toBe(2);
  });

  it("disposing 期 onError 的第一次 close 抛错后，最终回收会重试", async () => {
    const server = new FakeAcpServer();
    let closeAttempts = 0;
    const factory: AcpSocketFactory = async (url, events, options) => {
      const socket = await server.factory(url, events, options);
      return {
        send: (data) => {
          const frame = JSON.parse(data) as Frame;
          socket.send(data);
          if (frame.method === "session/close") {
            events.onError(new Error("dispose transport error"));
          }
        },
        close: () => {
          closeAttempts += 1;
          if (closeAttempts === 1)
            throw new Error("first dispose close failed");
        },
      };
    };
    const session = new IntegrationGatewaySession({
      endpoint: "wss://gateway.example/acp/connect",
      identity: IDENTITY,
      socketFactory: factory,
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 0,
    });
    await session.start();

    await session.dispose();

    expect(closeAttempts).toBe(2);
    expect(session.sessionId).toBeUndefined();
  });

  it("session/close ACK 先到时清理 2s 竞速 timer", async () => {
    const server = new FakeAcpServer();
    const session = makeSession(server);
    await session.start();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let closeAckTimer: ReturnType<typeof setTimeout> | undefined;
    let closeAckTimerCleared = false;

    globalThis.setTimeout = ((
      handler: TimerHandler,
      timeout?: number,
      ...args: any[]
    ) => {
      const timer = originalSetTimeout(handler, timeout, ...args);
      if (timeout === 2_000) closeAckTimer = timer;
      return timer;
    }) as typeof globalThis.setTimeout;
    globalThis.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
      if (timer === closeAckTimer) closeAckTimerCleared = true;
      return originalClearTimeout(timer);
    }) as typeof globalThis.clearTimeout;

    try {
      await session.dispose();
      expect(closeAckTimer).toBeDefined();
      expect(closeAckTimerCleared).toBe(true);
    } finally {
      if (closeAckTimer) originalClearTimeout(closeAckTimer);
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("socket onClose 清除会话且不再调用 transport.close，onDisconnected 只一次", async () => {
    const server = new FakeAcpServer();
    let disconnected = 0;
    const session = makeSession(server, {
      onDisconnected: () => disconnected++,
    });
    await session.start();

    server.disconnect();
    server.disconnect();

    expect(disconnected).toBe(1);
    expect(server.closeCalls).toBe(0);
    expect(session.sessionId).toBeUndefined();
    expect(session.generation).toBe(2);
  });

  it("heartbeat send 同步抛错且 transport 不回调时 fail-closed", async () => {
    let disconnected = 0;
    const server = new FakeAcpServer(undefined, (frame, fake) => {
      fake.respondToLifecycle(frame);
      if (frame.type === "heartbeat") throw new Error("heartbeat send failed");
    });
    const session = makeSession(server, {
      heartbeatIntervalMs: 5,
      onDisconnected: () => disconnected++,
    });
    await session.start();

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(server.closeCalls).toBe(1);
    expect(session.sessionId).toBeUndefined();
    expect(session.generation).toBe(2);
    expect(disconnected).toBe(1);
  });

  it("heartbeat 只在 ready 期间发送，dispose 后停止", async () => {
    let releaseSessionNew: (() => void) | undefined;
    const server = new FakeAcpServer(undefined, (frame, fake) => {
      if (frame.method === "session/new") {
        releaseSessionNew = () =>
          fake.reply(frame, { sessionId: "remote-session-1" });
      } else {
        fake.respondToLifecycle(frame);
      }
    });
    const session = makeSession(server, {
      bootstrapTimeoutMs: 200,
      heartbeatIntervalMs: 5,
    });
    const starting = session.start();

    await new Promise((resolve) => setTimeout(resolve, 12));
    expect(
      server.sent.filter((frame) => JSON.stringify(frame) === HEARTBEAT_FRAME),
    ).toHaveLength(0);
    releaseSessionNew?.();
    await starting;
    await new Promise((resolve) => setTimeout(resolve, 12));
    expect(
      server.sent.filter((frame) => JSON.stringify(frame) === HEARTBEAT_FRAME)
        .length,
    ).toBeGreaterThan(0);

    await session.dispose();
    const countAfterDispose = server.sent.filter(
      (frame) => JSON.stringify(frame) === HEARTBEAT_FRAME,
    ).length;
    await new Promise((resolve) => setTimeout(resolve, 12));
    expect(
      server.sent.filter((frame) => JSON.stringify(frame) === HEARTBEAT_FRAME),
    ).toHaveLength(countAfterDispose);
  });
});
