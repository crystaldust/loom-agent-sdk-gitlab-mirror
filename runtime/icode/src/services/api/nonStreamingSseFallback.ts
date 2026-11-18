// LOOM PATCH（2026-07-09）：网关对非流式请求回 SSE 时的兜底解析。
//
// 根因链（会话 e5db988f 实测，glm-5.2 / loom 网关）：
//   1. 主流式请求拿到 200 + SSE 响应头后零帧卡死 → stream idle watchdog（当时 90s，
//      现默认 330s）触发
//      （streamGuards.ts）→ claude.ts 走非流式 fallback（请求体不带 stream 字段）。
//   2. 网关（/worker/api/cline/openai_compatible/v1/messages）无视 stream:false，
//      仍以 `content-type: text/event-stream` 应答。
//   3. @anthropic-ai/sdk 的 defaultParseResponse（internal/parse.js）对非 JSON
//      content-type **静默返回原始文本字符串**，不抛错。
//   4. claude.ts 把它 `as BetaMessage` 强转：`{...result}` 把字符串展开成数字 key 的
//      垃圾对象，`result.content` === undefined。
//   5. normalizeContentFromAPI 的 `!contentBlocks → []` 守卫把畸形响应洗成「合法空回复」，
//      QueryEngine 的 isResultSuccessful 因此返回 false →
//      `result subtype=error_during_execution`，宿主弹「CLI 错误：执行过程中出错」。
//
// 关键观察：SSE 载荷本身是完整合法的（message_start … message_stop），数据一个字节没丢，
// 只是被 SDK 当纯文本吞掉。所以在 fetch 边界把它按 SSE 累积回 BetaMessage，再以
// application/json 交回 SDK —— 下游零改动，且一处覆盖全部非流式调用点
// （fallback / verify_api_key / tokenEstimation / sideQuery）。
//
// 两条不变式：
//   - 只在「请求明确非流式 且 响应 2xx 且 content-type 为 text/event-stream」时介入，
//     正常流式请求与正常 JSON 响应零影响。
//   - fail-closed：累积不出 Message 就抛可解释错误，绝不让下游再拿到「空 content 的假成功」。
//     报错只带 content-type / 字节数 / 帧数，不带正文（模型输出低敏红线）。
//
// 介入不会让任何原本能工作的路径变差 —— 命中判据的组合在修复前必然已经坏掉：
//   - claude.ts fallback / sideQuery：读返回值，修复前拿到 string → 空回复 / 垃圾对象。
//   - claude.ts verifyApiKey：**不**读返回值（`await create(); return true`），修复前
//     SSE 会让它假成功返回 true。改为抛错是有意的收紧：API key 验证不该在网关异常时报成功。
//   - tokenEstimation：LOOM PATCH 已 early-return null，不发请求，不受影响。
//
// 已知不支持：SSE 规范允许 `data:` 跨多行拼接同一个 payload。Anthropic / loom 网关均单行发送，
// 真遇到会 JSON.parse 失败 → 走 fail-closed 抛错，不会静默错解。
//
// 对偶面（暂不处理，无实测证据）：服务端对 stream:true 回 application/json。SDK 此时按
// options.stream 直接走 fromSSEResponse，不看 content-type，会解析出 0 个事件。若日后出现，
// 修复位置同样在这里。

import { BetaMessageStream } from '@anthropic-ai/sdk/lib/BetaMessageStream'
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { errorMessage } from '../../utils/errors.js'

export const SSE_MEDIA_TYPE = 'text/event-stream'

function mediaTypeOf(contentType: string | null): string {
  return (contentType?.split(';')[0] ?? '').trim().toLowerCase()
}

/** 响应是否为 SSE（忽略 charset 等参数）。 */
export function isEventStreamResponse(response: Response): boolean {
  return mediaTypeOf(response.headers.get('content-type')) === SSE_MEDIA_TYPE
}

/**
 * 请求体是否明确不是流式（`stream` 缺失或非 true）。
 *
 * 保守判定：body 不是可解析的 JSON 字符串（Request 对象 / ReadableStream / 表单）时返回
 * false —— 宁可不介入，也不能误伤流式请求。
 */
export function isNonStreamingRequestBody(init?: RequestInit): boolean {
  const body = init?.body
  if (typeof body !== 'string') return false
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed !== 'object' || parsed === null) return false
    return (parsed as { stream?: unknown }).stream !== true
  } catch {
    return false
  }
}

/** 从 SSE 文本提取 `data:` 帧载荷（跳过 `event:` / 注释行 / OpenAI 风格的 [DONE] 哨兵）。 */
function extractDataFrames(sse: string): string[] {
  const frames: string[] = []
  for (const line of sse.split('\n')) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice('data:'.length).trim()
    if (payload && payload !== '[DONE]') frames.push(payload)
  }
  return frames
}

/** SDK 的 Stream.fromReadableStream 吃的是 JSON lines（每行一个事件），不是 SSE。 */
function toJsonLinesStream(frames: string[]): ReadableStream<Uint8Array> {
  const encoded = new TextEncoder().encode(`${frames.join('\n')}\n`)
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoded)
      controller.close()
    },
  })
}

/** 服务端在 SSE 里以 `{"type":"error"}` 帧报错时，抽出可读的错误信息。 */
function findErrorFrame(frames: string[]): string | undefined {
  for (const frame of frames) {
    let parsed: unknown
    try {
      parsed = JSON.parse(frame)
    } catch {
      continue
    }
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { type?: unknown }).type === 'error'
    ) {
      const err = (parsed as { error?: { type?: string; message?: string } })
        .error
      return err?.message ?? err?.type ?? 'unknown error frame'
    }
  }
  return undefined
}

/**
 * 把「非流式请求收到的 SSE 响应」累积回 BetaMessage，返回等价的 application/json Response。
 * 复用 SDK 自身的累积器（BetaMessageStream），避免手写 delta 语义
 * （text_delta / input_json_delta / thinking_delta / signature_delta / citations_delta）。
 *
 * @throws 累积不出 Message 时抛出可解释错误（fail-closed）
 */
export async function recoverMessageFromEventStream(
  response: Response,
): Promise<Response> {
  const text = await response.text()
  const frames = extractDataFrames(text)

  const prefix = `Gateway returned ${SSE_MEDIA_TYPE} for a non-streaming request`
  if (frames.length === 0) {
    throw new Error(`${prefix}, and its body had no SSE data frames (${text.length} bytes).`)
  }

  const serverError = findErrorFrame(frames)
  if (serverError !== undefined) {
    throw new Error(`${prefix}, and the stream carried an error frame: ${serverError}`)
  }

  let message: BetaMessage
  try {
    const stream = BetaMessageStream.fromReadableStream(toJsonLinesStream(frames))
    message = await stream.finalMessage()
  } catch (err) {
    throw new Error(
      `${prefix}, and its ${frames.length} SSE data frames could not be accumulated into a Message: ${errorMessage(err)}`,
    )
  }

  const headers = new Headers(response.headers)
  headers.set('content-type', 'application/json')
  // 长度/分块编码随 body 改写而失效；request-id 等关联头保留给 SDK 的 addRequestID。
  headers.delete('content-length')
  headers.delete('transfer-encoding')
  return new Response(JSON.stringify(message), {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * fetch 边界的介入判据 + 恢复。命中则返回改写后的 JSON Response，否则原样返回。
 * 非 2xx 不介入：让 SDK 走它自己的 APIError 构造路径（它会读 body 生成错误信息）。
 */
export async function recoverIfNonStreamingEventStream(
  response: Response,
  init: RequestInit | undefined,
  onRecover?: () => void,
): Promise<Response> {
  if (!response.ok) return response
  if (!isNonStreamingRequestBody(init)) return response
  if (!isEventStreamResponse(response)) return response
  onRecover?.()
  return await recoverMessageFromEventStream(response)
}
