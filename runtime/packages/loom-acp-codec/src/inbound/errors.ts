/**
 * JSON-RPC 错误 → v1 事件映射（spec §7.5 错误码表）。
 *
 * 注意：v1 error.code 不能用 "protocol" —— webview 侧 translateTurnError 对 code="protocol"
 * 直接丢弃（内核协议噪声过滤），ACP 错误借用该值会静默消失。统一用 "unknown" + 可读 message。
 */
import type { AppServerV1 } from "@loom/host-protocol"
import { ACP_AUTH_REQUIRED, ACP_REQUEST_CANCELLED, ACP_RESOURCE_NOT_FOUND, type JsonRpcError } from "../wire/jsonrpc"

type ServerEvent = AppServerV1.ServerEvent

const MODEL_ROUTING_GUARD_ERRORS = new Map<number, { code: string; retryable: boolean }>([
  [-32060, { code: "model_routing_stale", retryable: true }],
  [-32061, { code: "model_routing_not_applied", retryable: true }],
  [-32062, { code: "model_routing_invalid", retryable: false }],
  [-32063, { code: "model_routing_guard_unavailable", retryable: true }],
  [-32064, { code: "client_upgrade_required", retryable: false }],
])

export function jsonRpcErrorToEvents(
  error: JsonRpcError,
  opts?: { fatal?: boolean },
): ServerEvent[] {
  const routingGuard = MODEL_ROUTING_GUARD_ERRORS.get(error.code)
  if (routingGuard) {
    return [{
      type: "error_notice",
      code: routingGuard.code,
      severity: "warning",
      message: error.message || routingGuard.code,
      terminal: true,
      retryable: routingGuard.retryable,
    }]
  }
  switch (error.code) {
    case ACP_AUTH_REQUIRED:
      // 接三宿主既有 401 重登引导（tabSessionAdapter onAuthExpired 链路认 code=auth_expired）
      return [
        {
          type: "error_notice",
          code: "auth_expired",
          severity: "error",
          message: error.message || "authentication required",
        },
      ]
    case ACP_REQUEST_CANCELLED:
      // 配合取消流程，静默
      return []
    case ACP_RESOURCE_NOT_FOUND:
      return [
        {
          type: "error",
          code: "unknown",
          message: `ACP resource not found: ${error.message}`,
          fatal: false,
        },
      ]
    default:
      return [
        {
          type: "error",
          code: "unknown",
          message: `ACP error ${error.code}: ${error.message}`,
          fatal: opts?.fatal ?? false,
        },
      ]
  }
}
