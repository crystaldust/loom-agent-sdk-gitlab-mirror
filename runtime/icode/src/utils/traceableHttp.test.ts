// 平行实现单测，对齐 packages/loom-config/tests/traceableFetch.test.ts。
// 跑：bun test resources/icode/src/utils/traceableHttp.test.ts
import { describe, expect, test, beforeEach, afterEach, mock } from 'bun:test';
import axios from 'axios';
import {
  computeTraceId,
  createTraceableFetch,
  installAxiosTraceIdInterceptor,
  isLoomFirstPartyUrl,
  patchGlobalFetch,
  setKernelTraceHook,
  installKernelTrace,
  setKernelPayloadCaptureConfig,
  type KernelTraceEvent,
} from './traceableHttp.js';

let kernelTraceInstalledForTests = false;

function ensureKernelTraceInstalledForTests(): void {
  if (kernelTraceInstalledForTests) return;
  installAxiosTraceIdInterceptor();
  installKernelTrace();
  kernelTraceInstalledForTests = true;
}

describe('computeTraceId', () => {
  test('值为去横线 UUID v4（32 位小写 hex，spec v4.2；第 13 位 4、第 17 位 [89ab] 特征位可查）', () => {
    const id = computeTraceId();
    expect(id).toMatch(/^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
    expect(id).not.toContain('-');
  });

  test('每次调用唯一', () => {
    expect(computeTraceId()).not.toBe(computeTraceId());
  });

  test('LOOM_DISABLE_TRACE_ID 启用时显式业务链也拿不到可发送的 header 值', async () => {
    const moduleUrl = new URL('./traceableHttp.ts', import.meta.url).href;
    const script = `import { traceIdHeaderValue } from ${JSON.stringify(moduleUrl)}; process.stdout.write(traceIdHeaderValue('trace-e2e-1') ?? 'disabled')`;
    const proc = Bun.spawn({
      cmd: [process.execPath, '-e', script],
      env: { ...process.env, LOOM_DISABLE_TRACE_ID: '1' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toBe('disabled');
  });
});

describe('isLoomFirstPartyUrl', () => {
  test('path 含 /loom/ 时返回 true', () => {
    expect(isLoomFirstPartyUrl('https://x.com/loom/lbs/api/auth/info')).toBe(true);
    expect(isLoomFirstPartyUrl('http://localhost/loom/worker/api')).toBe(true);
    expect(isLoomFirstPartyUrl('/loom/ade/1/worker/api')).toBe(true);
  });

  test('Anthropic / Bedrock / GCS 等第三方 host 返回 false', () => {
    expect(isLoomFirstPartyUrl('https://api.anthropic.com/v1/messages')).toBe(false);
    expect(isLoomFirstPartyUrl('https://bedrock.us-east-1.amazonaws.com/')).toBe(false);
    expect(isLoomFirstPartyUrl('https://storage.googleapis.com/x.zip')).toBe(false);
    expect(isLoomFirstPartyUrl('https://example.com/api/foo')).toBe(false);
  });

  test('host 含 loom 但 path 不含 /loom/ 仍返回 false', () => {
    // 避免误判 loom.evil.com 这种伪装 host
    expect(isLoomFirstPartyUrl('https://loom.evil.com/api/data')).toBe(false);
  });

  test('query 参里含 /loom/ 不影响 path 判断', () => {
    expect(isLoomFirstPartyUrl('https://x.com/api?ref=/loom/lbs')).toBe(false);
  });

  test('空 / 非法 URL 返回 false', () => {
    expect(isLoomFirstPartyUrl('')).toBe(false);
    expect(isLoomFirstPartyUrl('not a url at all')).toBe(false);
  });
});

describe('createTraceableFetch', () => {
  test('first-party URL 自动注入 X-Trace-Id', async () => {
    const baseMock = mock((input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(new Response('ok')),
    );
    const wrapper = createTraceableFetch(baseMock as never);
    await wrapper('https://x.com/loom/lbs/api/foo');
    expect(baseMock).toHaveBeenCalledTimes(1);
    const [, init] = baseMock.mock.calls[0]!;
    const headers = (init as RequestInit).headers as Headers;
    expect(headers).toBeInstanceOf(Headers);
    expect(headers.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
  });

  test('第三方 URL 直接透传 base，不动 init', async () => {
    const baseMock = mock(() => Promise.resolve(new Response('ok')));
    const wrapper = createTraceableFetch(baseMock as never);
    await wrapper('https://api.anthropic.com/v1/messages');
    const [, init] = baseMock.mock.calls[0]!;
    expect(init).toBeUndefined();
  });

  test('业务设 X-Trace-Id 时保留不覆盖', async () => {
    const baseMock = mock(() => Promise.resolve(new Response('ok')));
    const wrapper = createTraceableFetch(baseMock as never);
    await wrapper('https://x.com/loom/lbs/api/foo', {
      headers: { 'X-Trace-Id': 'biz-id' },
    });
    const headers = (baseMock.mock.calls[0]![1] as RequestInit).headers as Headers;
    expect(headers.get('X-Trace-Id')).toBe('biz-id');
  });

  test('input 是 Request 时遵循 native fetch 替换语义：init.headers 整体替换 Request.headers', async () => {
    const baseMock = mock(() => Promise.resolve(new Response('ok')));
    const wrapper = createTraceableFetch(baseMock as never);
    const req = new Request('https://x.com/loom/lbs/api/foo', {
      headers: { Authorization: 'old', 'X-Custom': 'req-val' },
    });
    await wrapper(req, { headers: { Authorization: 'new' } });
    const headers = (baseMock.mock.calls[0]![1] as RequestInit).headers as Headers;
    expect(headers.get('Authorization')).toBe('new');
    expect(headers.get('X-Custom')).toBeNull();
    expect(headers.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
  });

  // 注：LOOM_DISABLE_TRACE_ID 是模块加载期常量（部署前决策），
  // 运行时 process.env 切换无效；端到端验证需另开子进程跑（出 MR 范围）。
});

describe('installAxiosTraceIdInterceptor', () => {
  let interceptorId: number | null = null;
  let instance: ReturnType<typeof axios.create>;

  beforeEach(() => {
    instance = axios.create();
  });

  afterEach(() => {
    if (interceptorId !== null && interceptorId >= 0) {
      instance.interceptors.request.eject(interceptorId);
      interceptorId = null;
    }
  });

  test('first-party URL 注入 X-Trace-Id 到 config.headers', async () => {
    // axios request interceptors 是 LIFO（后注册先执行），observer 必须先注册才能让
    // trace interceptor 在它之前处理 config。
    let observedHeaders: unknown;
    instance.interceptors.request.use(config => {
      observedHeaders = config.headers;
      // 直接抛阻止真实请求，仅观察拦截器结果
      throw new axios.Cancel('test-stop');
    });
    interceptorId = installAxiosTraceIdInterceptor(instance);
    await instance.get('/loom/lbs/api/info', { baseURL: 'https://x.com' }).catch(() => {});
    const hdrs = observedHeaders as { get(key: string): string | null };
    expect(hdrs.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
  });

  test('第三方 URL 不注入', async () => {
    let observedHeaders: unknown;
    instance.interceptors.request.use(config => {
      observedHeaders = config.headers;
      throw new axios.Cancel('test-stop');
    });
    interceptorId = installAxiosTraceIdInterceptor(instance);
    await instance.get('/v1/messages', { baseURL: 'https://api.anthropic.com' }).catch(() => {});
    const hdrs = observedHeaders as { get(key: string): string | null };
    // hdrs 可能是 plain object（axios 没经过 AxiosHeaders）—— 直接索引访问
    const value =
      typeof (hdrs as { get?: unknown }).get === 'function'
        ? (hdrs as { get(k: string): string | null }).get('X-Trace-Id')
        : ((hdrs as Record<string, unknown>)['X-Trace-Id'] ??
            (hdrs as Record<string, unknown>)['x-trace-id']);
    expect(value === null || value === undefined).toBe(true);
  });

  // LOOM_DISABLE_TRACE_ID 开关测试同 createTraceableFetch 块尾说明：
  // 模块级常量需子进程独立跑，本套不覆盖。

  // 辅助：跑一次拦截器观察 headers 是否含 X-Trace-Id
  async function observeHeaders(
    url: string,
    config: { baseURL?: string },
  ): Promise<string | null | undefined> {
    let observed: unknown;
    instance.interceptors.request.use(c => {
      observed = c.headers;
      throw new axios.Cancel('test-stop');
    });
    interceptorId = installAxiosTraceIdInterceptor(instance);
    await instance.get(url, config).catch(() => {});
    const hdrs = observed as { get?(k: string): string | null } & Record<string, unknown>;
    return typeof hdrs.get === 'function'
      ? hdrs.get('X-Trace-Id')
      : ((hdrs['X-Trace-Id'] as string | undefined) ?? (hdrs['x-trace-id'] as string | undefined));
  }

  // 修 P2 v1：baseURL 含 /loom/ 但 url 是 absolute（含 scheme）第三方 host，
  // axios 实际请求第三方，拦截器必须用 axios 规则 resolve（absolute url 忽略 baseURL）。
  test('baseURL 含 /loom/ + absolute 第三方 url（含 scheme）不注入', async () => {
    const value = await observeHeaders('https://api.anthropic.com/v1/messages', {
      baseURL: 'https://x.com/loom/lbs',
    });
    expect(value === null || value === undefined).toBe(true);
  });

  // 修 P3 v2：protocol-relative URL `//host/path` 也是 axios 认为的 absolute，
  // 必须同样忽略 baseURL（参考 axios isAbsoluteURL regex）。
  test('baseURL 含 /loom/ + protocol-relative 第三方 url 不注入', async () => {
    const value = await observeHeaders('//api.anthropic.com/v1/messages', {
      baseURL: 'https://x.com/loom/lbs',
    });
    expect(value === null || value === undefined).toBe(true);
  });
});

describe('kernel_trace hook', () => {
  let captured: KernelTraceEvent[];

  beforeEach(() => {
    captured = [];
    // 本组用例验证元数据/错误路径；报文采集（默认 debug）单独成组测，这里显式关掉
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 8192 });
    setKernelTraceHook({ onTrace: (ev) => captured.push(ev) });
    // installKernelTrace 装到 default axios 拦截器列表上，只装一次（多次装会重复 emit）
    ensureKernelTraceInstalledForTests();
  });
  afterEach(() => {
    setKernelTraceHook(null);
    setKernelPayloadCaptureConfig(null);
  });

  test('V1：axios 出站 200 时 hook 收到 latencyMs / method / urlPath / statusCode / attempt=1', async () => {
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: 'ok', status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      await axios.get('/loom/lbs/api/auth/info', { baseURL: 'https://x.com' });
      const ok = captured.find((e) => e.statusCode === 200);
      expect(ok).toBeTruthy();
      expect(ok?.method).toBe('GET');
      expect(ok?.urlPath).toBe('/loom/lbs/api/auth/info');
      expect(ok?.latencyMs).toBeGreaterThanOrEqual(0);
      expect(ok?.attempt).toBeGreaterThanOrEqual(1);
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('V3：axios 5xx 响应 → errorKind="http-5xx"', async () => {
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: 'fail', status: 503, statusText: 'Service Unavailable', headers: {}, config: cfg, request: {},
    });
    try {
      await axios.get('/loom/lbs/api/auth/info', { baseURL: 'https://x.com', validateStatus: () => true });
      const fail = captured.find((e) => e.statusCode === 503);
      expect(fail?.errorKind).toBe('http-5xx');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('axios 4xx 响应 → errorKind="http-4xx" 且 errorDetail 为 body 预览', async () => {
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: { code: 'AUTH_EXPIRED', message: 'token expired' },
      status: 401,
      statusText: 'Unauthorized',
      headers: {},
      config: cfg,
      request: {},
    });
    try {
      await axios.get('/loom/lbs/api/auth/info', { baseURL: 'https://x.com', validateStatus: () => true });
      const fail = captured.find((e) => e.statusCode === 401);
      expect(fail?.errorKind).toBe('http-4xx');
      expect(fail?.errorDetail).toContain('AUTH_EXPIRED');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('installKernelTrace 后创建的 axios 实例也会 emit kernel_trace', async () => {
    const instance = axios.create();
    instance.defaults.adapter = async (cfg) => ({
      data: 'ok', status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });

    await instance.get('/v1/messages', { baseURL: 'https://api.anthropic.com' });

    const ev = captured.find((e) => e.urlHost === 'api.anthropic.com' && e.urlPath === '/v1/messages');
    expect(ev).toBeTruthy();
    expect(ev?.method).toBe('GET');
    expect(ev?.statusCode).toBe(200);
    expect(ev?.attempt).toBe(1);
  });

  test('setKernelTraceHook(null) 之后不触发 emit', async () => {
    setKernelTraceHook(null);
    const before = captured.length;
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: 'ok', status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      await axios.get('/loom/lbs/x', { baseURL: 'https://x.com' });
      expect(captured.length).toBe(before);
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('V11：hook 抛错不影响 axios 主返回（safeEmitKernelTrace 兜底）', async () => {
    setKernelTraceHook({ onTrace: () => { throw new Error('hook boom'); } });
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: 'ok', status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      const res = await axios.get('/loom/lbs/y', { baseURL: 'https://x.com' });
      expect(res.status).toBe(200);
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('V2：fetch 第三方出站也 emit kernel_trace，但不注入 X-Trace-Id header', async () => {
    let receivedTraceId: string | null = null;
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        receivedTraceId = req.headers.get('X-Trace-Id');
        return new Response('ok');
      },
    });
    try {
      await fetch(`http://127.0.0.1:${server.port}/v1/messages`);
      const ev = captured.find((e) => e.urlPath === '/v1/messages');
      expect(ev).toBeTruthy();
      expect(ev?.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(ev?.method).toBe('GET');
      expect(ev?.statusCode).toBe(200);
      expect(receivedTraceId).toBeNull();
    } finally {
      server.stop(true);
    }
  });

  test('x-loom-preconnect 标记的预热请求不 emit kernel_trace（4xx 不进日志当噪音）', async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('nope', { status: 405 });
      },
    });
    try {
      await fetch(`http://127.0.0.1:${server.port}/`, {
        method: 'HEAD',
        headers: { 'x-loom-preconnect': '1' },
      });
      expect(captured.length).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test('fetch 4xx 响应带 http-4xx 和 errorDetail', async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(JSON.stringify({ code: 'AUTH_EXPIRED' }), { status: 401 });
      },
    });
    try {
      await fetch(`http://127.0.0.1:${server.port}/v1/messages`);
      const ev = captured.find((e) => e.statusCode === 401);
      expect(ev?.errorKind).toBe('http-4xx');
      expect(ev?.errorDetail).toContain('AUTH_EXPIRED');
    } finally {
      server.stop(true);
    }
  });

  test('fetch 5xx 响应携带 on-error errorPayload，请求/响应 body 与 headers 可供落盘', async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('upstream error page', {
          status: 502,
          headers: { 'content-type': 'text/plain', 'x-request-id': 'r1' },
        });
      },
    });
    try {
      await fetch(`http://127.0.0.1:${server.port}/v1/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bearer abc123def456', 'content-type': 'application/json' },
        body: '{"q":1}',
      });
      const ev = captured.find((e) => e.statusCode === 502);
      expect(ev?.errorKind).toBe('http-5xx');
      expect((ev as any).errorPayload).toMatchObject({
        requestBody: '{"q":1}',
        requestHeaders: {
          authorization: 'Bearer abc123def456',
          'content-type': 'application/json',
        },
        responseBody: 'upstream error page',
        responseHeaders: {
          'content-type': 'text/plain',
          'x-request-id': 'r1',
        },
      });
    } finally {
      server.stop(true);
    }
  });

  test('fetch 一方出站 emit 的 traceId 与注入 header 一致', async () => {
    let receivedTraceId: string | null = null;
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        receivedTraceId = req.headers.get('X-Trace-Id');
        return new Response('ok');
      },
    });
    try {
      await fetch(`http://127.0.0.1:${server.port}/loom/lbs/api/auth/info`);
      const ev = captured.find((e) => e.urlPath === '/loom/lbs/api/auth/info');
      expect(ev).toBeTruthy();
      expect(ev?.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(ev?.traceId).toBe(receivedTraceId);
    } finally {
      server.stop(true);
    }
  });
});

describe('patchGlobalFetch 保留原 fetch 静态属性', () => {
  test('Bun fetch.preconnect 等 own 属性透传到 wrapper', () => {
    const original = globalThis.fetch;
    // 模拟 Bun fetch 的静态方法挂载
    const sentinel = mock(() => undefined);
    Object.defineProperty(original, '__loomTestPreconnect', {
      value: sentinel,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    try {
      patchGlobalFetch();
      const patched = globalThis.fetch as typeof original & {
        __loomTestPreconnect?: typeof sentinel;
      };
      expect(patched.__loomTestPreconnect).toBe(sentinel);
    } finally {
      // 恢复
      globalThis.fetch = original;
      delete (original as { __loomTestPreconnect?: unknown }).__loomTestPreconnect;
    }
  });
});

describe('readBodyCapped（错误 body 上限读取）', () => {
  test('content-length 声明超限时跳过读取返回占位说明', async () => {
    const res = new Response('x'.repeat(10), {
      status: 503,
      headers: { 'content-length': '200000' },
    });
    const { readBodyCapped } = await import('./traceableHttp.js');
    const text = await readBodyCapped(res, 65536);
    expect(text).toBe('（错误响应体 200000 字节，超限跳过采集）');
  });

  test('流式 body 无 content-length 时读取在上限处截断且不读完整流', async () => {
    const { readBodyCapped } = await import('./traceableHttp.js');
    const chunk = new Uint8Array(1024).fill(97);
    let pushed = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pushed >= 200) {
          controller.close();
          return;
        }
        pushed++;
        controller.enqueue(chunk);
      },
    });
    const res = new Response(stream, { status: 502 });
    const text = await readBodyCapped(res, 65536);
    expect(text.length).toBe(65536);
    expect(pushed).toBeLessThan(200);
  });

  test('正常小 body 全量返回', async () => {
    const { readBodyCapped } = await import('./traceableHttp.js');
    const res = new Response('small error', { status: 500 });
    const text = await readBodyCapped(res, 65536);
    expect(text).toBe('small error');
  });
});

describe('报文采集（payloadCapture，默认全量）', () => {
  let captured: KernelTraceEvent[];

  beforeEach(() => {
    captured = [];
    setKernelTraceHook({ onTrace: (ev) => captured.push(ev) });
    ensureKernelTraceInstalledForTests();
  });
  afterEach(() => {
    setKernelTraceHook(null);
    setKernelPayloadCaptureConfig(null);
  });

  test('fetch 200 命中采集：响应先返回、payloadCapture 后台补发', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    using server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('{"answer":42}', { status: 200 });
      },
    });
    const res = await fetch(`http://127.0.0.1:${server.port}/v1/messages`, {
      method: 'POST',
      body: '{"q":"hi"}',
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    const ev = captured.find((e) => e.payloadCapture !== undefined);
    expect(ev).toBeTruthy();
    expect(ev?.payloadCapture?.policy).toBe('debug');
    expect(ev?.payloadCapture?.requestBody).toBe('{"q":"hi"}');
    expect(ev?.payloadCapture?.responseBody).toBe('{"answer":42}');
    // payload 补发标 payloadOnly（下游只写 network_detail，不重复 trace_request）；
    // 主 trace 恰好一条且不带 payloadCapture（响应头到达时同步 emit）
    expect(ev?.payloadOnly).toBe(true);
    const mains = captured.filter((e) => e.urlPath === '/v1/messages' && !e.payloadOnly);
    expect(mains).toHaveLength(1);
    expect(mains[0]!.statusCode).toBe(200);
    expect(mains[0]!.payloadCapture).toBeUndefined();
  });

  test('fetch 请求体不再被 4096 预截断：全文进 payloadCapture（size/sha/预览由落盘端按全文计算）', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    using server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('{"ok":1}', { status: 200 });
      },
    });
    const body = JSON.stringify({
      model: 'm',
      system: 'S'.repeat(20_000),
      messages: [
        { role: 'user', content: 'old '.repeat(100) },
        { role: 'user', content: 'latest question' },
      ],
    });
    const res = await fetch(`http://127.0.0.1:${server.port}/v1/messages`, {
      method: 'POST',
      body,
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    const ev = captured.find((e) => e.payloadCapture !== undefined);
    expect(ev).toBeTruthy();
    // 全文（>4096）原样进 requestBody —— 结构感知预览在落盘端 emitKernelTrace 计算
    expect(ev?.payloadCapture?.requestBody).toBe(body);
  });

  test('fetch 200 流未结束时主 trace 已同步 emit（杀进程前 trace_request 不丢）', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    using server = Bun.serve({
      port: 0,
      fetch() {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('partial'));
            streamController = controller; // 刻意不 close —— 模拟流挂起 / CLI 被杀前
          },
        });
        return new Response(stream, { status: 200 });
      },
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/v1/stalled`);
      expect(res.status).toBe(200);
      // 响应头到达即同步 emit 主 trace（不带 payloadCapture），不等 body 读完
      const main = captured.find((e) => e.urlPath === '/v1/stalled' && !e.payloadOnly);
      expect(main).toBeTruthy();
      expect(main?.statusCode).toBe(200);
      expect(main?.payloadCapture).toBeUndefined();
      // 流未结束，payload 补发不应该已发生
      await new Promise((r) => setTimeout(r, 50));
      expect(captured.some((e) => e.payloadCapture !== undefined)).toBe(false);
    } finally {
      streamController?.close();
    }
  });

  test('axios 200 循环引用响应体：请求照常 resolve，采集落 [unserializable] 占位符', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    const circular: { name: string; self?: unknown } = { name: 'res' };
    circular.self = circular;
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: circular, status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      const res = await axios.get('/loom/lbs/api/circ', { baseURL: 'https://x.com' });
      expect(res.status).toBe(200);
      expect(res.data).toBe(circular);
      const ev = captured.find((e) => e.payloadCapture !== undefined);
      expect(ev).toBeTruthy();
      expect(ev?.payloadCapture?.responseBody).toBe('[unserializable]');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('axios 200 Buffer 响应体（responseType=arraybuffer）不 stringify，落 [binary N bytes] 占位符', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    const buf = Buffer.alloc(2048, 7);
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: buf, status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      const res = await axios.get('/loom/lbs/api/bin', {
        baseURL: 'https://x.com',
        responseType: 'arraybuffer',
      });
      expect(res.status).toBe(200);
      const ev = captured.find((e) => e.payloadCapture !== undefined);
      expect(ev).toBeTruthy();
      expect(ev?.payloadCapture?.responseBody).toBe('[binary 2048 bytes]');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('axios 5xx 循环引用响应体：原始 AxiosError 原样抛出，不被采集异常掩盖', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    const circular: { error: string; self?: unknown } = { error: 'boom' };
    circular.self = circular;
    const origAdapter = axios.defaults.adapter;
    let originalError: unknown;
    // 自定义 adapter resolve 不会触发 axios 的 settle 校验，必须显式 throw AxiosError
    // 才能走到 error 拦截器（与内置 adapter 对非 2xx 的行为一致）
    axios.defaults.adapter = async (cfg) => {
      const response = {
        data: circular, status: 503, statusText: 'Service Unavailable', headers: {}, config: cfg, request: {},
      };
      originalError = new axios.AxiosError(
        'Request failed with status code 503',
        axios.AxiosError.ERR_BAD_RESPONSE,
        cfg,
        {},
        response as never,
      );
      throw originalError;
    };
    try {
      let caught: unknown;
      try {
        await axios.get('/loom/lbs/api/circ-err', { baseURL: 'https://x.com' });
      } catch (e) {
        caught = e;
      }
      // 原始错误对象原样抛出（不是采集环节的 stringify TypeError）
      expect(caught).toBe(originalError);
      expect(axios.isAxiosError(caught)).toBe(true);
      expect((caught as { response?: { status?: number } }).response?.status).toBe(503);
      const ev = captured.find((e) => e.statusCode === 503);
      expect(ev?.errorKind).toBe('http-5xx');
      expect(ev?.errorPayload?.responseBody).toBe('[unserializable]');
      expect(ev?.payloadCapture?.responseBody).toBe('[unserializable]');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('fetch 5xx 在 debug 采集开启时同时携带 errorPayload 与 payloadCapture', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    using server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('upstream error page', { status: 503 });
      },
    });
    await fetch(`http://127.0.0.1:${server.port}/v1/messages`, {
      method: 'POST',
      body: '{"q":"hi"}',
    });
    const ev = captured.find((e) => e.statusCode === 503);
    expect(ev?.errorKind).toBe('http-5xx');
    expect(ev?.errorPayload?.responseBody).toBe('upstream error page');
    expect(ev?.payloadCapture?.policy).toBe('debug');
    expect(ev?.payloadCapture?.responseBody).toBe('upstream error page');
  });

  test('allowedHosts 非空且不含目标 host 时不采集', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: ['other.example.com'], maxBytes: 8192 });
    using server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('ok', { status: 200 });
      },
    });
    await fetch(`http://127.0.0.1:${server.port}/v1/x`);
    await new Promise((r) => setTimeout(r, 20));
    expect(captured.every((e) => e.payloadCapture === undefined)).toBe(true);
  });

  test('policy=off 不采集', async () => {
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 8192 });
    using server = Bun.serve({
      port: 0,
      fetch() {
        return new Response('ok', { status: 200 });
      },
    });
    await fetch(`http://127.0.0.1:${server.port}/v1/x`);
    await new Promise((r) => setTimeout(r, 20));
    expect(captured.every((e) => e.payloadCapture === undefined)).toBe(true);
  });

  test('axios 200 命中采集：payloadCapture 同步附带', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: '{"r":1}', status: 200, statusText: 'OK', headers: {}, config: cfg, request: {},
    });
    try {
      await axios.post('/loom/lbs/api/x', '{"in":1}', { baseURL: 'https://x.com' });
      const ev = captured.find((e) => e.payloadCapture !== undefined);
      expect(ev).toBeTruthy();
      expect(ev?.payloadCapture?.requestBody).toBe('{"in":1}');
      expect(ev?.payloadCapture?.responseBody).toBe('{"r":1}');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });

  test('axios 5xx 在 debug 采集开启时同时携带 errorPayload 与 payloadCapture', async () => {
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 });
    const origAdapter = axios.defaults.adapter;
    axios.defaults.adapter = async (cfg) => ({
      data: '{"error":"upstream"}', status: 503, statusText: 'Service Unavailable', headers: {}, config: cfg, request: {},
    });
    try {
      await axios.post('/loom/lbs/api/x', '{"in":1}', {
        baseURL: 'https://x.com',
        validateStatus: () => true,
      });
      const ev = captured.find((e) => e.statusCode === 503);
      expect(ev?.errorKind).toBe('http-5xx');
      expect(ev?.errorPayload?.responseBody).toBe('{"error":"upstream"}');
      expect(ev?.payloadCapture?.policy).toBe('debug');
      expect(ev?.payloadCapture?.responseBody).toBe('{"error":"upstream"}');
    } finally {
      axios.defaults.adapter = origAdapter;
    }
  });
});
