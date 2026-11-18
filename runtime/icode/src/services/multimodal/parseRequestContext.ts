import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * 阶段一解析请求的进程内上下文（spec 2026-08-05 §4.4）。
 *
 * 只有一个职责：把服务端 -32052 的**结构化** reason 从 tunnelFetch 传给编排器。
 *
 * 为什么错误要走这条旁路，而不是靠异常传播或读返回文本 —— 两条路都断了：
 * - 内核 `queryModel` 对一切非 abort 的 API 错误都是 `yield getAssistantMessageFromError(...)`
 *   后 return，**从不抛**；调用方拿到的是一条内容为 `"API Error: 422 {...}"` 的 assistant 消息。
 * - 而解析请求在 wire 上恒为 `stream: true`（claude.ts `{...params, stream: true}`），首帧之后
 *   到达的 -32052 连 HTTP 422 都合成不了（tunnelFetch 的流中分支只 note 不合成），形态已定为
 *   SSE error 帧。
 *
 * 两条路径都会让 reason 只剩文本可 parse —— 那正是本项目反复踩过的「靠文案匹配判别协议语义」。
 * 所以由 tunnelFetch 在**拿到结构化 rpcData 的那一刻**写进槽里，编排器请求结束后直接读。
 *
 * ⚠️ 本模块**不**承担"标记请求用途供服务端路由"。早先的 `llmPurpose` 把 purpose 写进隧道帧
 * `_meta` 供服务端识别解析请求，但服务端从未实现该路由 —— 它按 `has_image` 判（扫 role=="user"
 * 顶层块含 image_url），阶段一的请求形状天然命中，不需要任何标记。
 *
 * ⚠️ 但**出站门控的豁免就是走这里**：`outboundGuard` 的两个入口都用 `isInParseRequest()` 判别。
 * 别改成 `options.querySource` —— ToParams 版还挂在 `tunnelFetch` 的总闸上（所有经隧道出网请求的
 * 唯一收口），那里手里只有 JSON.parse 出来的 HTTP body，拿不到任何 query 层参数。删掉这条判据
 * 会让阶段一的图被自己的门控剥掉、两阶段静默失效，没有任何编译期或测试拦得住。
 */

/** 服务端 -32052 的结构化载荷。 */
export interface MultimodalErrorInfo {
  reason: string
  message: string
  detail?: unknown
  status?: number
}

interface ParseRequestStore {
  kind: 'parse'
  error?: MultimodalErrorInfo
}

/**
 * 主链路基座优先请求（direct_base）的进程内上下文（spec 2026-11-09 §3.1, §4.3）。
 *
 * 职责：
 * 1. 让 `outboundGuard` 在基座首次尝试时放行 `image` 块（仍剥除 `document`/PDF 等非图片媒体）；
 * 2. 让 `tunnelFetch` 在规整后的 OpenAI payload 确实含有 `image_url` 时附加 `_meta.purpose = "base_model_first"`，
 *    并把 `carriedImages` 写回上下文供 `queryLoop` 校验降级前置条件；
 * 3. 承载首帧前 HTTP 422 或流中 SSE error 的结构化 `-32052` reason，避免文案匹配。
 */
export interface BaseModelFirstContext {
  kind: 'base_model_first'
  error?: MultimodalErrorInfo
  carriedImages: boolean
  outboundChecked: boolean
}

type RequestContextStore = ParseRequestStore | BaseModelFirstContext

const als = new AsyncLocalStorage<RequestContextStore>()

/** 创建一次基座优先尝试的独立上下文槽。 */
export function createBaseModelFirstContext(): BaseModelFirstContext {
  return {
    kind: 'base_model_first',
    carriedImages: false,
    outboundChecked: false,
  }
}

/** 在解析请求作用域内执行 fn（await 链贯通；并发作用域互不串味）。 */
export function runInParseRequest<T>(fn: () => Promise<T>): Promise<T> {
  return als.run({ kind: 'parse' }, fn)
}

/** 当前是否在阶段一解析请求作用域内。主链路请求恒 false。 */
export function isInParseRequest(): boolean {
  return als.getStore()?.kind === 'parse'
}

/** 在主链路基座优先请求作用域内执行异步函数。 */
export function runInBaseModelFirstRequest<T>(
  fn: () => Promise<T>,
  ctx: BaseModelFirstContext = createBaseModelFirstContext(),
): Promise<T> {
  return als.run(ctx, fn)
}

/**
 * 将 `AsyncGenerator` 包装在主链路基座优先请求作用域内：
 * 仅在迭代器的创建、每次 `.next()` 和 `.return()` 步进期间挂载 `BaseModelFirstContext`，
 * 向外 `yield` 时自动脱离该 ALS 作用域，防止基座优先标记泄漏给外层消费者或后续工具调用。
 */
export async function* wrapGeneratorInBaseModelFirstRequest<T>(
  createGen: () => AsyncGenerator<T, void, unknown>,
  ctx: BaseModelFirstContext = createBaseModelFirstContext(),
): AsyncGenerator<T, void, unknown> {
  const iterator = als.run(ctx, () => createGen()[Symbol.asyncIterator]())
  try {
    while (true) {
      const step = await als.run(ctx, () => iterator.next())
      if (step.done) break
      yield step.value
    }
  } finally {
    if (typeof iterator.return === 'function') {
      await als.run(ctx, () => iterator.return!())
    }
  }
}

/** 当前是否在主链路基座优先请求作用域内。阶段一解析与阶段二纯文本请求恒 false。 */
export function isInBaseModelFirstRequest(): boolean {
  return als.getStore()?.kind === 'base_model_first'
}

/**
 * 由 `tunnelFetch` 在完成 `anthropicToOpenAiRequest` 转换后记录本次基座优先请求是否实际携带 `image_url`。
 */
export function markBaseModelFirstOutbound(carriedImages: boolean): void {
  const ctx = als.getStore()
  if (ctx?.kind !== 'base_model_first') return
  ctx.outboundChecked = true
  ctx.carriedImages = carriedImages
}

/**
 * 记录本次请求（阶段一解析或主链路基座优先尝试）的 -32052 结构化错误。作用域外调用是 no-op。
 *
 * 同一作用域多次记录取**首条**：流式路径下 pump 的 error 帧与外层 catch 可能都触达，首条离
 * 服务端最近。
 */
export function recordMultimodalError(info: MultimodalErrorInfo): void {
  const ctx = als.getStore()
  if (ctx === undefined || ctx.error !== undefined) return
  ctx.error = info
}

/**
 * 读取并清空本次请求记录的错误。
 *
 * 读后即清是为了跨重试正确：请求内部可能重试（流中失败会回落重发），首次尝试写进槽的错误在
 * 重试成功后已经作废，不清就会把一次成功的解析误判成失败。
 */
export function takeMultimodalError(): MultimodalErrorInfo | undefined {
  const ctx = als.getStore()
  if (ctx === undefined) return undefined
  const e = ctx.error
  ctx.error = undefined
  return e
}
