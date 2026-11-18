// X-Trace-Id 统一注入工具（icode CLI 内核版本）。
// 仅用于前后端日志关联、链路追踪、排障；不参与鉴权 / 幂等 / 业务判断。
// 不变式 spec 见 loom-vscode 仓库 docs/architecture/x-trace-id-spec.md。
// 与扩展层 packages/loom-config/src/traceableFetch.ts 平行实现。
//
// 状态：main.tsx 启动期装载 installTraceId + installKernelTrace。
// 简单的 path-含-/loom/ 白名单与 icode 真实流量不匹配（一方默认 api.anthropic.com
// 直连或 LBS 代理，URL path 不含 /loom/）。真正的"一方"判别需要 lazy 读 credentials
// 拿 LBS host 注入到工具，作为 icode 仓库 follow-up。

import axios, { AxiosHeaders, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { randomUUID } from 'crypto';
import { isEnvTruthy } from './envUtils.js';
import { currentThreadSessionId } from '../bootstrap/threadContext.js';

const TRACE_ID_HEADER = 'X-Trace-Id';

// FetchFn 收窄为 callable 子集（不要求 Bun fetch.preconnect 等静态属性）。
// 让 createTraceableFetch 的返回类型契约准确：返回的是 async 函数，不是完整 fetch 接口。
// 完整 fetch 接口（含静态属性）的恢复在 patchGlobalFetch 内通过 Reflect.ownKeys 拷贝补救。
type FetchFn = (
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
) => Promise<Response>;
type FetchBody = NonNullable<Parameters<typeof globalThis.fetch>[1]>['body'];

/**
 * 紧急关闭开关：环境变量 LOOM_DISABLE_TRACE_ID=1 / true / yes / on 时全链路停用。
 * 模块级常量：开关是部署前决策，运行时不切换；缓存避免每次出站都 process.env 查表。
 * spec 不变式 #7。
 */
const DISABLED = isEnvTruthy(process.env.LOOM_DISABLE_TRACE_ID);
const originalAxiosCreate = axios.create.bind(axios);
let shouldInstallTraceIdOnCreatedAxiosInstances = false;
let shouldInstallKernelTraceOnCreatedAxiosInstances = false;
let kernelTraceInstalled = false;
let axiosCreateWrapped = false;

/**
 * 值算法（spec v4.2，2026-07-10）：UUID v4 去横线（32 位小写 hex），与 ACP 子会话
 * _meta.traceId（AdeSubsessionTool buildTraceId）统一为同一企业 trace 格式。
 * 历史算法 md5(时间戳|随机|baseURL|url) 已废弃：值与请求内容彻底无关，PII 约束天然满足；
 * "单次请求唯一"由 UUID 随机性保证。
 */
export function computeTraceId(): string {
  return randomUUID().replace(/-/g, '');
}

/**
 * 显式业务链准备写入 X-Trace-Id 时也必须经过同一关闭策略。
 * 返回 undefined 表示调用方不得发送该 header；ACP `_meta.traceId` 等非 HTTP 协议字段不受此函数约束。
 */
export function traceIdHeaderValue(traceId: string): string | undefined {
  return DISABLED ? undefined : traceId;
}

type FetchInput = Parameters<typeof globalThis.fetch>[0];

function extractUrl(input: FetchInput): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * axios isAbsoluteURL 精确 regex（参考 axios/lib/helpers/isAbsoluteURL.js）。
 * 同时识别 protocol-relative URL（`//host/path`）—— axios 把这类也当 absolute。
 */
const AXIOS_ABSOLUTE_URL_REGEX = /^([a-z][a-z\d+\-.]*:)?\/\//i;

/**
 * 按 axios buildFullPath 风格 resolve 出实际请求 URL。
 * - url 是 absolute（含 scheme 或 protocol-relative `//host`）→ 直接用 url，忽略 baseURL
 * - 否则 → combineURLs(baseURL, url)，trim 中间斜杠
 *
 * 修 P2 v1：用字符串拼接导致 baseURL=`/loom/lbs` + absolute url=`https://x/...`
 * 拼成 `/loom/lbshttps://...`，误判 path 含 /loom/。
 * 修 P3 v2：v1 仅识别带 scheme 的 absolute，遗漏 protocol-relative `//host` 形态。
 */
function resolveAxiosFullUrl(baseURL: string | undefined, url: string | undefined): string {
  if (!url) return baseURL ?? '';
  if (AXIOS_ABSOLUTE_URL_REGEX.test(url)) return url;
  if (!baseURL) return url;
  return baseURL.replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '');
}

/**
 * 白名单：仅 Loom 自家流量（path 含 /loom/）才注入 X-Trace-Id。
 * 第三方上游（Anthropic / Bedrock / Vertex / MCP / GCS / 用户 WebFetch URL 等）
 * 严格代理可能 reject 未知 header（参见 services/api/client.ts inc-4029 教训）。
 *
 * 已知 limitation：icode 真实一方流量是 api.anthropic.com（直连或 LBS 代理），
 * URL path 不含 /loom/，本判别只覆盖 /loom/ 显式路径流量。完整一方判别需 LBS
 * host runtime 注入，未来 icode 仓库 follow-up。
 */
export function isLoomFirstPartyUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl, 'http://placeholder.local');
    return u.pathname.includes('/loom/');
  } catch {
    return false;
  }
}

/**
 * fetch wrapper：与 packages/loom-config 同语义。
 * - 仅对 Loom 自家 URL 注入 trace id（白名单）
 * - native fetch 语义：init.headers 存在则整体替换 Request.headers，不存在才保留
 * - 业务设非空值则保留不覆盖（Headers 实例大小写不敏感）
 * - LOOM_DISABLE_TRACE_ID 开关启用时透传 base
 */
export function createTraceableFetch(base: FetchFn): FetchFn {
  return async (input, init) => {
    const url = extractUrl(input);
    if (DISABLED || !isLoomFirstPartyUrl(url)) {
      return base(input, init);
    }
    const initHeaders = init?.headers;
    const headers =
      initHeaders !== undefined
        ? new Headers(initHeaders)
        : input instanceof Request
          ? new Headers(input.headers)
          : new Headers();
    const existing = headers.get(TRACE_ID_HEADER);
    if (!existing) {
      headers.set(TRACE_ID_HEADER, computeTraceId());
    }
    return base(input, { ...init, headers });
  };
}

/**
 * axios 拦截器：仅 Loom 自家 URL 注入 X-Trace-Id。
 * 全局 axios.* 调用和 axios.create instance 都用此函数装。
 * LOOM_DISABLE_TRACE_ID 关闭时返回 -1（不装拦截器）。
 *
 * URL resolve 走 resolveAxiosFullUrl（修 P2 absolute url 误判）。
 */
export function installAxiosTraceIdInterceptor(instance: AxiosInstance = axios): number {
  if (DISABLED) return -1;
  return instance.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    const fullUrl = resolveAxiosFullUrl(config.baseURL, config.url);
    if (!isLoomFirstPartyUrl(fullUrl)) return config;
    const headers = AxiosHeaders.from(config.headers);
    const existing = headers.get(TRACE_ID_HEADER);
    if (!existing || String(existing).length === 0) {
      headers.set(TRACE_ID_HEADER, computeTraceId());
    }
    config.headers = headers;
    return config;
  });
}

/**
 * 把 globalThis.fetch monkey-patch 为 traceable 版本。
 * icode 内 fetch 散点 12+ 处（bridge / mcp / server / SSETransport 等），
 * 用 monkey-patch 一次性治本，无需逐处修改业务代码。
 *
 * 关键：保留原 fetch 的所有静态属性（Bun 的 fetch.preconnect 等），
 * 避免 wrapper 替换导致 fetch.preconnect(url) 调用失败。
 *
 * 白名单生效：第三方流量（Anthropic SDK 的 buildFetch、MCP user endpoint 等）
 * 经 wrapper 但 isLoomFirstPartyUrl 返回 false 直接透传。
 *
 * LOOM_DISABLE_TRACE_ID 开关启用时直接 return 不动 globalThis.fetch。
 */
export function patchGlobalFetch(): void {
  if (DISABLED) return;
  const original = globalThis.fetch;
  // createTraceableFetch 返回 callable 子集；cast 到 typeof globalThis.fetch
  // 后下面拷贝静态属性补齐完整接口。这是 patchGlobalFetch 唯一需要 cast 的位置。
  const wrapper = createTraceableFetch(original.bind(globalThis)) as unknown as typeof original;
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'length' || key === 'name' || key === 'prototype') continue;
    const desc = Object.getOwnPropertyDescriptor(original, key);
    if (desc) Object.defineProperty(wrapper, key, desc);
  }
  globalThis.fetch = wrapper;
}

/** 启动入口聚合：一次装载 axios 全局拦截器 + monkey-patch fetch。 */
export function installTraceId(): void {
  installAxiosTraceIdInterceptor();
  shouldInstallTraceIdOnCreatedAxiosInstances = true;
  ensureAxiosCreateWrapped();
  patchGlobalFetch();
}

// ----- Topic 2：kernel_trace hook -----
// 把内核侧 LBS / Anthropic / MCP 等出站 HTTP 调用的元数据回报给宿主，
// 同时由 emitKernelTrace 在内核侧直接写 LogEvent.trace_request。
// 对外暴露给 entrypoints/sdk/emitKernelTrace 注入（main.tsx 启动期装载）。

export type KernelTraceErrorKind =
  | 'timeout'
  | 'network'
  | 'http-4xx'
  | 'http-5xx'
  | 'abort'
  | 'unknown';

export interface KernelTraceEvent {
  traceId: string;
  method: string;
  urlHost: string;
  urlPath: string;
  statusCode?: number;
  latencyMs: number;
  attempt: number;
  errorKind?: KernelTraceErrorKind;
  errorDetail?: string;
  errorPayload?: KernelTraceErrorPayload;
  payloadCapture?: KernelTracePayloadCapture;
  startedAtMs: number;
  /**
   * true = 这条事件只补发 payloadCapture（network_detail 落盘），跳过 trace_request
   * jsonl 和 stdout kernel_trace。fetch 成功路径先在响应头到达时同步 emit 主 trace
   * （防中断丢 trace / trace_link 与 turn 结束竞态），body 后台读完后用本 flag 补发报文。
   */
  payloadOnly?: boolean;
  /**
   * 同步捕获的宿主诊断会话 id（review !350 #7）。fetch 成功路径的 payloadOnly 补发在 body
   * 后台读完（流式 LLM 响应可能很久）后才 emit，届时 thread.stop 可能已 clearThreadSessionId，
   * emitKernelTrace 再 currentThreadSessionId() 取不到 → network_detail 落到 env 兜底的错误
   * 会话（与其 trace_request 不同 jsonl）。改由响应头到达（thread 仍活）时同步捕获本字段透传，
   * 让 payload 与其 trace 绑定同一会话。legacy 无 thread 上下文时为 undefined，落盘端回落 env。
   */
  threadSessionId?: string;
}

export interface KernelTraceErrorPayload {
  requestBody: string | null;
  requestHeaders: Record<string, string>;
  responseBody: string | null;
  responseHeaders: Record<string, string>;
}

export interface KernelTracePayloadCapture {
  policy: 'summary' | 'debug';
  maxBytes: number;
  /**
   * 完整请求体（string 不预截断）：size/sha/截断/结构感知预览统一由落盘端
   * emitKernelTrace.addBody 按全文计算，上游预截断会让这些元数据失真。
   */
  requestBody: string | null;
  requestHeaders: Record<string, string>;
  responseBody: string | null;
  responseHeaders: Record<string, string>;
}

/**
 * 报文采集配置（2026-06-10 裁决：接口请求报文默认全量记录，仅本地落盘）。
 * 宿主经 env 注入：LOOM_LOG_CAPTURE_PAYLOAD / LOOM_LOG_PAYLOAD_ALLOWED_HOSTS /
 * LOOM_LOG_PAYLOAD_MAX_BYTES；env 缺省时默认 debug（loom-cli / 老宿主同样全采）。
 * allowedHosts 空 = 全部 host。setter 仅为单测注入。
 */
export interface KernelPayloadCaptureConfig {
  policy: 'off' | 'summary' | 'debug';
  allowedHosts: string[];
  maxBytes: number;
}

let payloadCaptureConfigOverride: KernelPayloadCaptureConfig | null = null;
let payloadCaptureConfigCached: KernelPayloadCaptureConfig | null = null;

export function setKernelPayloadCaptureConfig(cfg: KernelPayloadCaptureConfig | null): void {
  payloadCaptureConfigOverride = cfg;
}

function payloadCaptureConfig(): KernelPayloadCaptureConfig {
  if (payloadCaptureConfigOverride) return payloadCaptureConfigOverride;
  if (payloadCaptureConfigCached) return payloadCaptureConfigCached;
  const raw = (process.env.LOOM_LOG_CAPTURE_PAYLOAD ?? 'debug').trim().toLowerCase();
  const policy = raw === 'off' || raw === 'summary' || raw === 'debug' ? raw : 'debug';
  const allowedHosts = (process.env.LOOM_LOG_PAYLOAD_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const parsed = parseInt(process.env.LOOM_LOG_PAYLOAD_MAX_BYTES ?? '', 10);
  const maxBytes = Number.isFinite(parsed) && parsed > 0 ? parsed : 8192;
  payloadCaptureConfigCached = { policy, allowedHosts, maxBytes };
  return payloadCaptureConfigCached;
}

export function shouldCapturePayloadFor(urlHost: string): { policy: 'summary' | 'debug'; maxBytes: number } | null {
  const cfg = payloadCaptureConfig();
  if (cfg.policy === 'off') return null;
  if (cfg.allowedHosts.length > 0 && !cfg.allowedHosts.includes(urlHost)) return null;
  return { policy: cfg.policy, maxBytes: cfg.maxBytes };
}

export interface KernelTraceHook {
  onTrace: (ev: KernelTraceEvent) => void;
}

let installedKernelTraceHook: KernelTraceHook | null = null;

/**
 * 装载 / 卸载 kernel_trace hook。LOOM_DISABLE_TRACE_ID 关闭时所有 emit 都短路。
 * 已经在飞的 hook 调用不会被取消（fire-and-forget），但下次 hook 触发会读到 null。
 */
export function setKernelTraceHook(hook: KernelTraceHook | null): void {
  installedKernelTraceHook = hook;
}

/** 仅给单测用。生产代码要 emit 一律走 emitKernelTraceEvent（否则绕过 DISABLED 闸）。 */
export function getInstalledKernelTraceHook(): KernelTraceHook | null {
  return installedKernelTraceHook;
}

/**
 * kernel_trace 的唯一 emit 出口（fetch / axios / LLM 隧道共用）。
 *
 * ⚠️ 三件事绑成一处，不许各自复刻：① LOOM_DISABLE_TRACE_ID 紧急关闭闸 —— hook 是**无条件**
 * 装载的（installKernelTrace / setKernelTraceHook 都不判 DISABLED），抑制只发生在 emit 时刻，
 * 故直接 `getInstalledKernelTraceHook()?.onTrace()` 会让该开关对该路径失效；② hook 未装载时
 * no-op；③ hook 抛错不污染主链路。
 */
export function emitKernelTraceEvent(ev: KernelTraceEvent): void {
  safeEmitKernelTrace(ev);
}

function safeEmitKernelTrace(ev: KernelTraceEvent): void {
  if (DISABLED) return;
  const hook = installedKernelTraceHook;
  if (!hook) return;
  try {
    hook.onTrace(ev);
  } catch {
    // hook 抛错绝不污染主链路 fetch / axios 返回
  }
}

function extractHostPath(rawUrl: string): { urlHost: string; urlPath: string } {
  try {
    const u = new URL(rawUrl, 'http://placeholder.local');
    return { urlHost: u.host, urlPath: `${u.pathname}${u.search}` };
  } catch {
    return { urlHost: '', urlPath: rawUrl };
  }
}

export function classifyErrorKind(err: unknown): KernelTraceErrorKind {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const name = err instanceof Error ? err.name : '';
  if (name === 'AbortError' || msg.includes('abort')) return 'abort';
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout';
  if (msg.includes('econnrefused') || msg.includes('enotfound') || msg.includes('network')) {
    return 'network';
  }
  return 'unknown';
}

export function httpErrorKind(status: number): KernelTraceErrorKind | undefined {
  if (status >= 500) return 'http-5xx';
  if (status >= 400) return 'http-4xx';
  return undefined;
}

/**
 * 采集文本化的唯一入口（previewText / payloadText 共用）。
 * 采集绝不允许改变请求结果（成功响应被 reject / 原始错误被掩盖），所以：
 * - string → 直接 slice，不 stringify
 * - Buffer / ArrayBuffer / TypedArray → 占位符。Buffer.toJSON 会展开成逐字节数字数组，
 *   responseType:'arraybuffer' 的大响应（nativeInstaller / mcpbHandler / WebFetchTool）
 *   stringify 出数百 MB 中间字符串，阻塞 event loop 数秒
 * - stream-like（有 .pipe / .getReader，如 responseType:'stream' 的 IncomingMessage）→
 *   占位符。这类对象常含循环引用，stringify 直接抛
 * - 其余 JSON.stringify 包 try/catch，抛错（循环结构等）返回占位符
 */
function captureText(input: unknown, maxLen: number): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input === 'string') return input ? input.slice(0, maxLen) : null;
  if (input instanceof ArrayBuffer) return `[binary ${input.byteLength} bytes]`;
  if (ArrayBuffer.isView(input)) return `[binary ${input.byteLength} bytes]`;
  if (typeof input === 'object') {
    const obj = input as { pipe?: unknown; getReader?: unknown };
    if (typeof obj.pipe === 'function' || typeof obj.getReader === 'function') return '[stream]';
  }
  try {
    const text = JSON.stringify(input);
    return text ? text.slice(0, maxLen) : null;
  } catch {
    return '[unserializable]';
  }
}

function previewText(input: unknown, maxLen = 512): string | undefined {
  return captureText(input, maxLen) ?? undefined;
}

function payloadText(input: unknown, maxLen = 4096): string | null {
  return captureText(input, maxLen);
}

/**
 * 请求体快照。string 返回完整引用（不复制不截断 —— size/sha/截断统一由落盘端
 * emitKernelTrace.addBody 按全文计算，修复请求侧 bodySizeBytes 虚报 / truncated
 * 恒 false 的失真）；ArrayBuffer 解码上限 capBytes + SLACK（避免大二进制全量解码）。
 */
function snapshotFetchBody(body: FetchBody | null | undefined, capBytes: number): string | null {
  if (body == null) return null;
  try {
    if (typeof body === 'string') return body || null;
    if (body instanceof ArrayBuffer) {
      const cap = capBytes + SNAPSHOT_SLACK_BYTES;
      const bytes = body.byteLength > cap ? body.slice(0, cap) : body;
      return new TextDecoder().decode(bytes);
    }
  } catch {
    return null;
  }
  return null;
}

function fetchHeadersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function axiosHeadersToRecord(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const normalized = AxiosHeaders.from(headers);
  const json = typeof normalized.toJSON === 'function' ? normalized.toJSON() : normalized;
  for (const [key, value] of Object.entries(json)) {
    if (value === undefined || value === null) continue;
    out[String(key).toLowerCase()] = String(value);
  }
  return out;
}

function exceptionDetail(err: unknown, maxLen = 512): string | undefined {
  const msg = err instanceof Error ? err.message : String(err);
  return msg ? msg.slice(0, maxLen) : undefined;
}

/** 错误路径 body 读取上限（与 packages/loom-config/src/traceableFetch.ts readBodyCapped 平行实现） */
const ERROR_BODY_READ_MAX_BYTES = 65536;

/** 截断余量：快照截到 cap+SLACK，让落盘端"超过 maxBytes"的 truncated 判定在截后仍成立 */
const SNAPSHOT_SLACK_BYTES = 1024;
/** 无采集配置（policy off / host 不在白名单）时请求体快照上限：只服务 errorPayload（落盘前还会被 sanitizeErrorText 截到 2KB），与 payloadText 默认 4096 同源 */
const NO_CAPTURE_SNAPSHOT_CAP_BYTES = 4096;

/**
 * 带上限的响应 body 读取：错误采集是无条件路径，不能为 512B 预览整页读超大响应。
 * content-length 声明超限 → 跳过读取返回占位说明；无声明 → 流式读至多 maxBytes 后 cancel；
 * 环境不支持流 → 回退 clone().text()。导出仅为单测。
 */
export async function readBodyCapped(
  res: Response,
  maxBytes: number = ERROR_BODY_READ_MAX_BYTES,
  opts: { skipIfDeclaredOver?: boolean } = {},
): Promise<string> {
  const lenHeader = res.headers.get('content-length');
  if (lenHeader && (opts.skipIfDeclaredOver ?? true)) {
    const len = parseInt(lenHeader, 10);
    if (Number.isFinite(len) && len > maxBytes) return `（错误响应体 ${len} 字节，超限跳过采集）`;
  }
  const clone = res.clone();
  const reader = clone.body?.getReader();
  if (!reader) return await clone.text();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  void reader.cancel().catch(() => {});
  const size = Math.min(total, maxBytes);
  const merged = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    if (off >= size) break;
    const slice = c.subarray(0, Math.min(c.byteLength, size - off));
    merged.set(slice, off);
    off += slice.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

/**
 * axios 实例上装一对 request + response 拦截器，记录每次出站请求的
 * traceId / 时序 / 状态码 / errorKind，emit 到当前 hook。
 *
 * 不变式：
 * - request 拦截器把 startedAt / attempt 挂到 config 私字段，不污染 headers
 * - 5xx 响应走正常 response 分支并标 errorKind="http-5xx"
 * - 网络抛错走 error 分支并 classifyErrorKind
 * - 复用 installAxiosTraceIdInterceptor 已注入到 header 的 X-Trace-Id，保证与宿主一致
 * - safeEmitKernelTrace 内 try/catch 抛错不污染 axios 链
 */
function installAxiosKernelTraceInterceptor(instance: AxiosInstance = axios): number {
  if (DISABLED) return -1;
  type Extra = { __loomKernelTraceStartedAt?: number; __loomKernelTraceAttempt?: number };
  instance.interceptors.request.use((config: InternalAxiosRequestConfig & Extra) => {
    config.__loomKernelTraceStartedAt = Date.now();
    config.__loomKernelTraceAttempt = (config.__loomKernelTraceAttempt ?? 0) + 1;
    return config;
  });
  return instance.interceptors.response.use(
    (response) => {
      // 整段采集构造包 try/catch：任何采集失败（stringify 抛错、header 归一化异常等）
      // 绝不允许把成功响应变成 reject —— 采集是旁路，不参与主链路结果
      try {
        const cfg = response.config as InternalAxiosRequestConfig & Extra;
        const startedAtMs = cfg.__loomKernelTraceStartedAt ?? Date.now();
        const fullUrl = resolveAxiosFullUrl(cfg.baseURL, cfg.url);
        const { urlHost, urlPath } = extractHostPath(fullUrl);
        const status = response.status;
        const errorKind = httpErrorKind(status);
        const captureCfg = shouldCapturePayloadFor(urlHost);
        const errorDetail = errorKind ? previewText(response.data) : undefined;
        const errorPayload = errorKind ? {
          requestBody: payloadText(cfg.data),
          requestHeaders: axiosHeadersToRecord(cfg.headers),
          responseBody: payloadText(response.data),
          responseHeaders: axiosHeadersToRecord(response.headers),
        } : undefined;
        const payloadCapture = captureCfg ? {
          policy: captureCfg.policy,
          maxBytes: captureCfg.maxBytes,
          requestBody: payloadText(cfg.data, captureCfg.maxBytes),
          requestHeaders: axiosHeadersToRecord(cfg.headers),
          responseBody: payloadText(response.data, captureCfg.maxBytes),
          responseHeaders: axiosHeadersToRecord(response.headers),
        } : undefined;
        const traceId =
          String(AxiosHeaders.from(cfg.headers).get(TRACE_ID_HEADER) ?? '') ||
          // fallback 仅遥测行自用：header 未注入（白名单外第三方流量）时该 id 从未上线，无对端关联
          computeTraceId();
        safeEmitKernelTrace({
          traceId,
          method: (cfg.method ?? 'GET').toUpperCase(),
          urlHost,
          urlPath,
          statusCode: status,
          latencyMs: Date.now() - startedAtMs,
          attempt: cfg.__loomKernelTraceAttempt ?? 1,
          ...(errorKind ? { errorKind } : {}),
          ...(errorDetail ? { errorDetail } : {}),
          ...(errorPayload ? { errorPayload } : {}),
          ...(payloadCapture ? { payloadCapture } : {}),
          startedAtMs,
        });
      } catch {
        // 采集失败静默丢弃这条 trace，主链路照常返回
      }
      return response;
    },
    (error) => {
      // 同上：采集失败绝不掩盖原始错误（必须 rethrow error 本体）
      try {
        const cfg = (error?.config ?? {}) as InternalAxiosRequestConfig & Extra;
        const startedAtMs = cfg.__loomKernelTraceStartedAt ?? Date.now();
        const fullUrl = resolveAxiosFullUrl(cfg.baseURL, cfg.url);
        const { urlHost, urlPath } = extractHostPath(fullUrl);
        const status = error?.response?.status as number | undefined;
        const errorKind =
          status !== undefined ? httpErrorKind(status) ?? classifyErrorKind(error) : classifyErrorKind(error);
        const errorDetail =
          status !== undefined ? previewText(error?.response?.data) ?? exceptionDetail(error) : exceptionDetail(error);
        const errorPayload = errorKind ? {
          requestBody: payloadText(cfg.data),
          requestHeaders: axiosHeadersToRecord(cfg.headers),
          responseBody: payloadText(error?.response?.data),
          responseHeaders: axiosHeadersToRecord(error?.response?.headers),
        } : undefined;
        const captureCfg = shouldCapturePayloadFor(urlHost);
        const payloadCapture = captureCfg ? {
          policy: captureCfg.policy,
          maxBytes: captureCfg.maxBytes,
          requestBody: payloadText(cfg.data, captureCfg.maxBytes),
          requestHeaders: axiosHeadersToRecord(cfg.headers),
          responseBody: payloadText(error?.response?.data, captureCfg.maxBytes),
          responseHeaders: axiosHeadersToRecord(error?.response?.headers),
        } : undefined;
        const traceId =
          String(AxiosHeaders.from(cfg.headers).get(TRACE_ID_HEADER) ?? '') ||
          // fallback 仅遥测行自用：header 未注入（白名单外第三方流量）时该 id 从未上线，无对端关联
          computeTraceId();
        safeEmitKernelTrace({
          traceId,
          method: (cfg.method ?? 'GET').toUpperCase(),
          urlHost,
          urlPath,
          ...(status !== undefined ? { statusCode: status } : {}),
          latencyMs: Date.now() - startedAtMs,
          attempt: cfg.__loomKernelTraceAttempt ?? 1,
          errorKind,
          ...(errorDetail ? { errorDetail } : {}),
          ...(errorPayload ? { errorPayload } : {}),
          ...(payloadCapture ? { payloadCapture } : {}),
          startedAtMs,
        });
      } catch {
        // 采集失败静默丢弃这条 trace，原始错误照常抛出
      }
      throw error;
    },
  );
}

function ensureAxiosCreateWrapped(): void {
  if (DISABLED || axiosCreateWrapped) return;
  axios.create = ((...args: Parameters<typeof axios.create>) => {
    const instance = originalAxiosCreate(...args);
    if (shouldInstallTraceIdOnCreatedAxiosInstances) {
      installAxiosTraceIdInterceptor(instance);
    }
    if (shouldInstallKernelTraceOnCreatedAxiosInstances) {
      installAxiosKernelTraceInterceptor(instance);
    }
    return instance;
  }) as typeof axios.create;
  axiosCreateWrapped = true;
}

/**
 * fetch wrapper 内的 hook：包 base(input, init)，前后算 latencyMs，emit。
 * 所有内核出站 fetch 都 emit 元数据；只有 Loom 自家流量注入 X-Trace-Id header。
 */
function wrapFetchWithKernelTrace(base: FetchFn): FetchFn {
  return async (input, init) => {
    if (DISABLED) return base(input, init);
    const url = extractUrl(input);
    const startedAtMs = Date.now();
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const { urlHost, urlPath } = extractHostPath(url);
    const initHeaders = init?.headers;
    const headers =
      initHeaders !== undefined
        ? new Headers(initHeaders)
        : input instanceof Request
          ? new Headers(input.headers)
          : new Headers();
    // 连接预热探测（apiPreconnect.ts）不进 trace：其 4xx 是网关对裸 HEAD 的
    // 正常拒绝（握手已达成），采集进日志只会被当成错误噪音
    if (headers.has('x-loom-preconnect')) return base(input, init);
    const captureCfg = shouldCapturePayloadFor(urlHost);
    const requestBody = snapshotFetchBody(init?.body, captureCfg?.maxBytes ?? NO_CAPTURE_SNAPSHOT_CAP_BYTES);
    let traceId = headers.get(TRACE_ID_HEADER) ?? '';
    let outgoingInit = init;
    if (!traceId) {
      // 白名单外流量不注入 header，此 id 仅遥测行自用（从未上线，无对端关联）
      traceId = computeTraceId();
      if (isLoomFirstPartyUrl(url)) {
        headers.set(TRACE_ID_HEADER, traceId);
        outgoingInit = { ...init, headers };
      }
    }
    try {
      const response = await base(input, outgoingInit);
      const status = response.status;
      const latencyMs = Date.now() - startedAtMs;
      const errorKind = httpErrorKind(status);
      if (captureCfg && !errorKind) {
        // clone 必须在返回前同步发生（消费方开始读 body 后 clone 会抛）；
        // body 后台读取 —— LLM 流式响应 text() 要等整条流结束，不能阻塞响应交付
        const resClone = response.clone();
        const requestHeaders = fetchHeadersToRecord(headers);
        const responseHeaders = fetchHeadersToRecord(response.headers);
        // 主 trace 在响应头到达时立即同步 emit（不带 payloadCapture）：
        // trace_request jsonl + stdout kernel_trace 即刻发生 —— 中断/杀进程
        // 不丢 trace，trace_link 也不会与 turn 结束竞态（timingTabAdapter
        // onKernelTrace 在 currentTurnId 清空后会静默丢弃晚到事件）
        safeEmitKernelTrace({
          traceId,
          method,
          urlHost,
          urlPath,
          statusCode: status,
          latencyMs,
          attempt: 1,
          startedAtMs,
        });
        // 响应头到达、thread 仍活时同步捕获宿主会话 id：下方 payloadOnly 补发在 body 后台读完
        // 后才 emit，那时 thread.stop 可能已 clearThreadSessionId（review !350 #7）。
        const boundThreadSessionId = currentThreadSessionId();
        void (async () => {
          // 规划 3.3：capped 流式读替代 text() 全量读 —— 超大流式响应（LLM 长输出）
          // 原实现整条驻留内存到流结束；读到 maxBytes+1KB 即停（多 1KB 让下游截断
          // 标记能区分"恰好等长"与"超限"），cancel 克隆流不影响主响应
          // skipIfDeclaredOver=false：策略采集对超大 body 仍取前段做 preview（错误路径
          // 才整体跳过——那是无条件采集，省读优先）
          const text = await readBodyCapped(resClone, captureCfg.maxBytes + SNAPSHOT_SLACK_BYTES, { skipIfDeclaredOver: false }).catch(() => '');
          // payloadOnly 补发：只写 network_detail，跳过 trace_request / stdout
          // kernel_trace（主 trace 已在上方同步 emit，避免重复 trace 行）
          safeEmitKernelTrace({
            traceId,
            method,
            urlHost,
            urlPath,
            statusCode: status,
            latencyMs,
            attempt: 1,
            startedAtMs,
            payloadOnly: true,
            ...(boundThreadSessionId !== undefined ? { threadSessionId: boundThreadSessionId } : {}),
            payloadCapture: {
              policy: captureCfg.policy,
              maxBytes: captureCfg.maxBytes,
              requestBody,
              requestHeaders,
              responseBody: text,
              responseHeaders,
            },
          });
        })();
        return response;
      }
      let errorDetail: string | undefined;
      let responseText: string | undefined;
      if (errorKind) {
        try {
          responseText = await readBodyCapped(response);
          errorDetail = responseText ? responseText.slice(0, 512) : undefined;
        } catch {
          // clone/body 读取失败不影响主 fetch 返回
        }
      }
      const requestHeaders = fetchHeadersToRecord(headers);
      const responseHeaders = fetchHeadersToRecord(response.headers);
      const payloadCapture = errorKind && captureCfg ? {
        policy: captureCfg.policy,
        maxBytes: captureCfg.maxBytes,
        requestBody,
        requestHeaders,
        responseBody: payloadText(responseText, captureCfg.maxBytes),
        responseHeaders,
      } : undefined;
      safeEmitKernelTrace({
        traceId,
        method,
        urlHost,
        urlPath,
        statusCode: status,
        latencyMs,
        attempt: 1,
        ...(errorKind ? { errorKind } : {}),
        ...(errorDetail ? { errorDetail } : {}),
        ...(errorKind ? {
          errorPayload: {
            requestBody,
            requestHeaders,
            responseBody: payloadText(responseText),
            responseHeaders,
          },
        } : {}),
        ...(payloadCapture ? { payloadCapture } : {}),
        startedAtMs,
      });
      return response;
    } catch (err) {
      safeEmitKernelTrace({
        traceId,
        method,
        urlHost,
        urlPath,
        latencyMs: Date.now() - startedAtMs,
        attempt: 1,
        errorKind: classifyErrorKind(err),
        ...(exceptionDetail(err) ? { errorDetail: exceptionDetail(err) } : {}),
        errorPayload: {
          requestBody,
          requestHeaders: fetchHeadersToRecord(headers),
          responseBody: null,
          responseHeaders: {},
        },
        startedAtMs,
      });
      throw err;
    }
  };
}

/**
 * 在 installTraceId 之外的 entry point 装载：同时把 axios + fetch 的 kernel_trace
 * 路径都挂上（与 installTraceId 接的 X-Trace-Id 注入是不同事，但前者依赖后者已注入
 * traceId 到 header）。建议调用顺序：先 installTraceId，再 installKernelTrace。
 */
export function installKernelTrace(): void {
  if (kernelTraceInstalled) return;
  kernelTraceInstalled = true;
  installAxiosKernelTraceInterceptor();
  shouldInstallKernelTraceOnCreatedAxiosInstances = true;
  ensureAxiosCreateWrapped();
  const original = globalThis.fetch;
  // 与 patchGlobalFetch 同样要保留 Bun 的静态属性
  const wrapper = wrapFetchWithKernelTrace(original.bind(globalThis)) as unknown as typeof original;
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'length' || key === 'name' || key === 'prototype') continue;
    const desc = Object.getOwnPropertyDescriptor(original, key);
    if (desc) Object.defineProperty(wrapper, key, desc);
  }
  globalThis.fetch = wrapper;
}
