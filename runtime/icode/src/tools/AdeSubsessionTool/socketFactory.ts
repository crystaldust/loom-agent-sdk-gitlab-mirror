import { getWebSocketProxyUrl, getWebSocketProxyAgent } from '../../utils/proxy.js'
import { getWebSocketTLSOptions } from '../../utils/mtls.js'
import type { AcpSocket, AcpSocketEvents, AcpSocketFactory, AcpSocketOpts } from './acpClient.js'
import { assertCurrentSharedAuth, assertCurrentSharedAuthSync, sharedAuthAbortSignal } from '../../authStore/runtimeGuard'

/**
 * 建连失败的粗分类（improvement#43）—— 只进日志字段，不上控制流。
 *
 * 粒度由运行时能给出的信息决定，2026-08-12 实测（bun 1.3.11 / node ws）：
 * - Bun：`ErrorEvent.message` = "WebSocket connection to '<url>' failed: Failed to connect"（连不上）
 *   或 "…failed: Expected 101 status code"（服务端拒绝升级）；close code 分别是 1006 / 1002。
 *   ⚠️ Bun **拿不到 HTTP 状态码**，401 与 403、404、502 在这里长得一模一样，故不能报 auth
 * - Node 的 ws：`Unexpected server response: 401`，带状态码，能分出鉴权
 *
 * 内核是 bun 编译产物、生产恒走 Bun 分支，所以生产日志里鉴权失败只会落 upgrade_rejected。
 * 想细分得靠服务端访问日志对照 —— 别在消费侧假设能拿到 auth。
 */
export type WsConnectFailureKind = 'network' | 'auth' | 'upgrade_rejected' | 'timeout' | 'unknown'

/**
 * 分类结果在**产生点**打标，而不是事后猜文案。
 *
 * 初版只做事后文案匹配，判据是照「本机碰到过哪条」收的（只试过 ECONNREFUSED），实测下来
 * Bun 的另外三类文案全部落 unknown：DNS 解析不到与握手中途断流都报 `Connection ended`、
 * wss 打到纯 http 报 `TLS handshake failed`；而表里放的 `enotfound` / `getaddrinfo` 是 Node ws
 * 的拼写，走 Bun 分支的生产环境永远不会产出。这三类恰是 http 私有化部署最可能遇到的形态。
 *
 * 产生点知道的比事后多：它能同时看到 close code 与 error event。打标后新出现的文案不会再
 * 悄悄落 unknown。
 */
const WS_FAILURE_KIND = Symbol('wsConnectFailureKind')

function taggedConnectError(
  message: string,
  kind: WsConnectFailureKind,
  opts?: { cause?: unknown; closeCode?: number; closeReason?: string },
): Error {
  const err = new Error(message)
  Object.defineProperty(err, WS_FAILURE_KIND, { value: kind, enumerable: false })
  if (opts?.cause !== undefined) {
    Object.defineProperty(err, 'cause', { value: opts.cause, enumerable: false, configurable: true })
  }
  if (opts?.closeCode !== undefined) {
    Object.defineProperty(err, 'closeCode', { value: opts.closeCode, enumerable: false, configurable: true })
  }
  if (opts?.closeReason !== undefined) {
    Object.defineProperty(err, 'closeReason', { value: opts.closeReason, enumerable: false, configurable: true })
  }
  return err
}

/**
 * 测试用：手工打标，验证「读标优先于猜文案」。
 *
 * 为什么需要这个出口：error 事件那一支上，标与文案兜底恒给同一答案（两者判据几乎相同），
 * 拿它做用例分不出走的哪条路。标的净收益只在 close-before-open 那一支 —— reason 为空、
 * 文案里没有任何成因，类别只能由 close code 推出，文案兜底只能给 unknown。而那一支在 Bun 下
 * 极难真实触发（实测 6 种服务端形态都是 error 先于 close 到），没法靠端到端用例覆盖。
 */
export function tagConnectErrorForTest(message: string, kind: WsConnectFailureKind): Error {
  return taggedConnectError(message, kind)
}

/**
 * 建连失败上下文下的文案 → 类别。
 *
 * ⚠️ 兜底是 `network` 而不是 `unknown`：调用点恒在「WS 建连失败」这一条路径上，穷举不到的
 * 形态压倒性地是连不上（TCP / DNS / TLS / 中途断流）。归 unknown 才是把已知信息丢掉 ——
 * 那正是这个判据第一版的毛病。`unknown` 留给上下文之外的输入（见 classifyWsConnectError）。
 */
function classifyWsFailure(message: string, closeCode?: number): WsConnectFailureKind {
  const m = message.toLowerCase()
  // Node 的 ws 带 HTTP 状态码，能分出鉴权；Bun 不带（见文件头实测），只能到 upgrade_rejected
  if (/unexpected server response:\s*(401|403)\b/.test(m)) return 'auth'
  if (/unexpected server response:|expected 101 status code/.test(m)) return 'upgrade_rejected'
  if (closeCode === 1002) return 'upgrade_rejected' // 协议错：服务端没给 101
  if (/timeout|timed out|etimedout/.test(m)) return 'timeout'
  return 'network'
}

/**
 * 读取失败类别：优先取产生点打的标，没有标才退回文案匹配。
 *
 * 退回路径要认 tunnelClient 自己的死线文案（`llm tunnel timeout after Nms`，不经 socketFactory），
 * 其余认不出的落 `unknown` —— 这里没有「一定是建连失败」的上下文，不能像 classifyWsFailure 那样
 * 兜底成 network。
 */
export function classifyWsConnectError(e: unknown): WsConnectFailureKind {
  const tagged = (e as Record<symbol, unknown> | null)?.[WS_FAILURE_KIND]
  if (typeof tagged === 'string') return tagged as WsConnectFailureKind
  const message = typeof e === 'string' ? e : ((e as { message?: unknown } | null)?.message ?? '')
  if (typeof message !== 'string') return 'unknown'
  const m = message.toLowerCase()
  if (/unexpected server response:\s*(401|403)\b/.test(m)) return 'auth'
  if (/unexpected server response:|expected 101 status code/.test(m)) return 'upgrade_rejected'
  if (/timeout|timed out|etimedout/.test(m)) return 'timeout'
  if (/failed to connect|connection ended|tls handshake failed|econnrefused|enotfound|ehostunreach|enetunreach|econnreset|getaddrinfo/.test(m))
    return 'network'
  return 'unknown'
}

/**
 * 建连失败文案的脱敏 + 归一。
 *
 * Bun 把完整 URL 拼进 message，而 endpoint 的 query 带 session_id / user_id（与 tunnelClient
 * hostForLog「日志只落 host，绝不落 endpoint 全串」同一条约束），故只取 `failed:` 之后的成因；
 * 没有该分隔时把引号包起来的 URL 整段替换掉再返回。
 */
export function scrubWsErrorMessage(raw: string): string {
  // 贪婪前缀 = 取**最后**一个 `failed:` 作分隔：URL 在文案前半段，它自身若含该子串，
  // 非贪婪会从 URL 内部截断、把带 session_id 的尾巴带进日志。
  const m = /^[\s\S]*failed:\s*([\s\S]*)$/.exec(raw)
  if (m) return m[1].trim()
  return raw.replace(/'[^']*'/g, "'<endpoint>'").trim()
}

/** ErrorEvent 的 message / error 在 Bun 下是 getter（Object.keys 为空但取值可用），逐个探。 */
function describeErrorEvent(e: unknown): string {
  const ev = e as { message?: unknown; error?: unknown } | null
  if (typeof ev?.message === 'string' && ev.message) return scrubWsErrorMessage(ev.message)
  const inner = ev?.error
  if (inner instanceof Error && inner.message) return scrubWsErrorMessage(inner.message)
  if (typeof inner === 'string' && inner) return scrubWsErrorMessage(inner)
  return 'unknown error'
}

function extractUnderlyingEventError(e: unknown): unknown {
  const ev = e as { error?: unknown } | null
  if (ev?.error instanceof Error) return ev.error
  return undefined
}

// 鉴权分层（2026-07-07 loom-dev 实测修正）：ACP 应用层 authMethods=[] 无二次认证（spec 决策 2 仍成立），
// 但网关反代层拦无 Authorization 的 WS 升级请求（401）——headers 由调用方按 env.bearer 注入。
export const prodSocketFactory: AcpSocketFactory = async (url, ev: AcpSocketEvents, opts?: AcpSocketOpts): Promise<AcpSocket> => {
  await assertCurrentSharedAuth()
  const authSignal = sharedAuthAbortSignal()
  if (typeof Bun !== 'undefined') {
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const ws = new globalThis.WebSocket(url, {
      headers: opts?.headers,
      proxy: getWebSocketProxyUrl(url),
      tls: getWebSocketTLSOptions() || undefined,
    } as unknown as string[])
    const revoke = () => ws.close()
    authSignal?.addEventListener('abort', revoke, { once: true })
    ws.addEventListener('close', () => authSignal?.removeEventListener('abort', revoke), { once: true })
    if (authSignal?.aborted) { ws.close(); throw new Error('Shared authentication changed or became unavailable') }
    // 握手期同时收 error 与 close：error 先到时它的 message 信息更全（含成因），只有 close 时
    // 靠 code + reason 兜底。此前这里 reject 的是写死的 'ws connect error'，把成因整个丢掉 ——
    // 内核走 Bun 分支，于是生产环境建连失败在日志里没有任何可定位信息（improvement#43 第 4 条）。
    const attachRuntimeListeners = () => {
      ws.addEventListener('message', (e: MessageEvent) => ev.onMessage(typeof e.data === 'string' ? e.data : String(e.data)))
      ws.addEventListener('error', (e: Event) => {
        const detail = describeErrorEvent(e)
        const err = new Error(`ws error: ${detail}`)
        const inner = extractUnderlyingEventError(e)
        if (inner !== undefined) {
          Object.defineProperty(err, 'cause', { value: inner, enumerable: false, configurable: true })
        }
        ev.onError(err)
      })
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      ws.addEventListener('close', (e: CloseEvent) => ev.onClose(e.code ?? null))
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (e: Event) => {
        const detail = describeErrorEvent(e)
        reject(
          taggedConnectError(`ws connect failed: ${detail}`, classifyWsFailure(detail), {
            cause: extractUnderlyingEventError(e),
          }),
        )
      }
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const onHandshakeClose = (e: CloseEvent) => {
        const code = e.code ?? undefined
        const reason = e.reason ?? ''
        reject(
          taggedConnectError(
            `ws connect closed before open: code=${code ?? 'none'} reason=${reason || 'none'}`,
            classifyWsFailure(reason, code),
            { closeCode: code, closeReason: reason || undefined },
          ),
        )
      }
      const onOpen = () => {
        // 摘握手期 listener 与挂运行期 listener 必须在**同一个同步块**里完成：中间留出空档的话，
        // 该窗口里到达的 error 事件会落到零 listener 上。Bun 的 EventTarget 对此只是丢弃，Node 的
        // EventEmitter 会直接抛成未捕获异常（ws 把 101 同段里的后续帧经 nextTick 投递，排在
        // promise microtask 之前，所以「resolve 之后再挂」这个写法在 Node 分支上是真窗口）。
        ws.removeEventListener('error', onError)
        // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
        ws.removeEventListener('close', onHandshakeClose)
        attachRuntimeListeners()
        resolve()
      }
      ws.addEventListener('open', onOpen, { once: true })
      ws.addEventListener('error', onError, { once: true })
      ws.addEventListener('close', onHandshakeClose, { once: true })
    })
    return { send: (d) => { assertCurrentSharedAuthSync(); ws.send(d) }, close: () => ws.close() }
  }
  const { default: WS } = await import('ws')
  const ws = new WS(url, { headers: opts?.headers, agent: getWebSocketProxyAgent(url), ...getWebSocketTLSOptions() })
  const revoke = () => ws.close()
  authSignal?.addEventListener('abort', revoke, { once: true })
  ws.once('close', () => authSignal?.removeEventListener('abort', revoke))
  if (authSignal?.aborted) { ws.close(); throw new Error('Shared authentication changed or became unavailable') }
  const attachRuntimeListeners = () => {
    ws.on('message', (d: Buffer | string) => ev.onMessage(typeof d === 'string' ? d : d.toString('utf8')))
    ws.on('error', (err: Error) => ev.onError(err))
    ws.on('close', (code: number) => ev.onClose(code ?? null))
  }
  await new Promise<void>((resolve, reject) => {
    const onClose = (code: number, reason: Buffer) => {
      const detail = reason?.toString('utf8') || ''
      reject(
        taggedConnectError(
          `ws connect closed before open: code=${code ?? 'none'} reason=${detail || 'none'}`,
          classifyWsFailure(detail, code),
          { closeCode: code, closeReason: detail || undefined },
        ),
      )
    }
    // Node 的 ws 给的 Error 文案带状态码（`Unexpected server response: 401`），只过一遍脱敏并保留底层 Error 为 cause
    const onError = (err: Error) => {
      const detail = scrubWsErrorMessage(err.message)
      reject(taggedConnectError(`ws connect failed: ${detail}`, classifyWsFailure(detail), { cause: err }))
    }
    ws.once('open', () => {
      // 摘 + 挂在同一同步块完成，理由见 Bun 分支的同名注释 —— Node 这一侧尤其要紧：
      // EventEmitter 对无 listener 的 'error' 会直接抛成未捕获异常。
      ws.off('error', onError)
      ws.off('close', onClose)
      attachRuntimeListeners()
      resolve()
    })
    ws.once('error', onError)
    ws.once('close', onClose)
  })
  return { send: (d) => { assertCurrentSharedAuthSync(); ws.send(d) }, close: () => ws.close() }
}
