export class LlmTunnelUpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly errorBody: unknown,
    readonly retryAfterMs?: number,
  ) {
    super(`llm tunnel upstream error: status=${status}`)
  }
}

/** 隧道不可用（能力显式关闭 / 服务端不支持 LLM 模式或该方法）：sticky，调用方整体回退 SSE */
export class LlmTunnelUnavailable extends Error {
  constructor(reason: string) {
    super(`llm tunnel unavailable: ${reason}`)
  }
}

export class LlmTunnelRpcError extends Error {
  constructor(
    readonly rpcCode: number | undefined,
    readonly rpcData: unknown,
    message: string,
  ) {
    super(message)
  }
}
