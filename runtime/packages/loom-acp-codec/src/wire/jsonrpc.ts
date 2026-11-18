/**
 * JSON-RPC 2.0 帧层：解析（宽进）+ 构造。
 *
 * v2 强制容忍 batch（数组帧，minItems=1，空数组按 malformed 记录）；
 * 任何解析失败降级为 { kind: "malformed" }，绝不 throw —— 上层计数告警。
 */

export type RequestId = string | number | null

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export type AcpFrame =
  | { kind: "request"; id: RequestId; method: string; params?: unknown }
  | { kind: "response"; id: RequestId; result?: unknown; error?: JsonRpcError }
  | { kind: "notification"; method: string; params?: unknown }
  | { kind: "malformed"; raw: string }

function classify(value: unknown, rawLine: string): AcpFrame {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { kind: "malformed", raw: rawLine }
  }
  const obj = value as Record<string, unknown>
  const hasId = "id" in obj
  const id = obj.id as RequestId
  const method = obj.method
  if (typeof method === "string") {
    if (hasId && (typeof id === "string" || typeof id === "number" || id === null)) {
      return { kind: "request", id, method, params: obj.params }
    }
    return { kind: "notification", method, params: obj.params }
  }
  if (hasId && ("result" in obj || "error" in obj)) {
    const err = obj.error
    const error =
      typeof err === "object" && err !== null && typeof (err as JsonRpcError).code === "number"
        ? (err as JsonRpcError)
        : err !== undefined
          ? { code: -32603, message: String((err as { message?: unknown })?.message ?? "malformed error object") }
          : undefined
    return { kind: "response", id: id as RequestId, result: obj.result, error }
  }
  return { kind: "malformed", raw: rawLine }
}

/**
 * 一段原始文本（单帧 JSON 或 batch 数组）→ 帧列表。
 * 空 batch 数组按 v2 规范视为 invalid request → 记 malformed。
 */
export function parseAcpFrames(raw: string): AcpFrame[] {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return [{ kind: "malformed", raw }]
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [{ kind: "malformed", raw }]
    return value.map((item) => classify(item, raw))
  }
  return [classify(value, raw)]
}

// ─── 出站构造（transport 序列化用）────────────────────────────────

export interface OutgoingMessage {
  jsonrpc: "2.0"
  id?: RequestId
  method?: string
  params?: unknown
  result?: unknown
  error?: JsonRpcError
}

export function makeRequest(id: RequestId, method: string, params?: unknown): OutgoingMessage {
  return params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params }
}

export function makeNotification(method: string, params?: unknown): OutgoingMessage {
  return params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params }
}

export function makeResponse(id: RequestId, result: unknown): OutgoingMessage {
  return { jsonrpc: "2.0", id, result }
}

export function makeErrorResponse(id: RequestId, code: number, message: string): OutgoingMessage {
  return { jsonrpc: "2.0", id, error: { code, message } }
}

/** JSON-RPC / ACP 错误码（spec §7.5） */
export const JSONRPC_METHOD_NOT_FOUND = -32601
export const JSONRPC_INTERNAL_ERROR = -32603
export const ACP_REQUEST_CANCELLED = -32800
export const ACP_AUTH_REQUIRED = -32000
export const ACP_RESOURCE_NOT_FOUND = -32002
