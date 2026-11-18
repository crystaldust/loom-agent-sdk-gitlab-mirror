import { sanitizeLogMeta } from '@loom/host-protocol'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { currentLogSessionId, logEventTo } from '../../sessionLogger.js'
import { logForDebugging } from '../../utils/debug.js'

/**
 * 内核 ACP 共享链路日志出口（与 services/llmTunnel/tunnelLog.ts 对齐，供 socketRpc /
 * IntegrationGatewaySession / AdeSubsessionTool 等非隧道 ACP 链路统一落 cli_event）。
 *
 * 出口统一经 @loom/host-protocol 的 sanitizeLogMeta 递归擦除凭证键、请求正文、URL 凭证及
 * 展开 Error 诊断结构，日志副作用一律 try/catch fail-safe。
 */
export type AcpKernelLogEvent =
  | 'acp_rpc_request_start'
  | 'acp_rpc_request_end'
  | 'acp_rpc_inbound_request'
  | 'acp_ws_connect_start'
  | 'acp_ws_connect_open'
  | 'acp_ws_connect_failed'
  | 'acp_ws_runtime_error'
  | 'acp_ws_close'
  | 'integration_gateway_connect_start'
  | 'integration_gateway_ready'
  | 'integration_gateway_failed'
  | 'integration_gateway_disconnected'
  | 'integration_gateway_disposed'
  | 'subsession_acp_start'
  | 'subsession_acp_failed'

export interface AcpKernelLogOpts {
  level?: 'info' | 'warn' | 'error'
  sessionId?: string
}

let sinkForTest:
  | ((ev: Record<string, unknown>, routeSessionId: string | undefined) => void)
  | null = null

export function setAcpLogSinkForTest(
  sink: ((ev: Record<string, unknown>, routeSessionId: string | undefined) => void) | null,
): void {
  sinkForTest = sink
}

function debugText(meta: Record<string, unknown>): string {
  try {
    return JSON.stringify(meta)
  } catch {
    return '[unserializable]'
  }
}

export function acpLog(
  event: AcpKernelLogEvent,
  meta: Record<string, unknown> = {},
  opts: AcpKernelLogOpts = {},
): void {
  try {
    const level = opts.level ?? 'info'
    const safeMeta = (sanitizeLogMeta(meta) ?? {}) as Record<string, unknown>
    logForDebugging(`[acp] ${event} ${debugText(safeMeta)}`, { level })
    const routeSessionId = opts.sessionId || resolveHostSessionId() || undefined
    const ev = {
      ts: Date.now(),
      type: 'cli_event' as const,
      sessionId: routeSessionId ?? currentLogSessionId(),
      level,
      message: event,
      meta: safeMeta,
    }
    if (sinkForTest) sinkForTest(ev, routeSessionId)
    else void logEventTo(routeSessionId, ev).catch(() => {})
  } catch {
    // 日志副作用绝不上控制流
  }
}
