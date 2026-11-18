// 流式请求传输层活动 registry（spec docs/specs/2026-07-29-stream-keepalive-transport-activity-design.md §4.2，
// 分记两个时间戳见 docs/specs/2026-07-31-stream-keepalive-deferral-budget-design.md §2.2）。
//
// 写入方：tunnelFetch 流式路的 onChunk（每入站帧一次，含服务端保活空 delta 帧——
// 方言状态机对它产零事件，SDK 事件迭代永远看不到，这里是唯一记录点）。
// 读取方：claude.ts 流空闲看门狗的到期回调（transportDeferralMs 惰性重臂判定 +
// isTransportDeferralBudgetExhausted 预算闸门）。
// 按 clientRequestId 对齐：并行 subagent / 多 tab 经 tunnelPool 多在途是常态，
// 全局时间戳会让邻请求的帧把真实悬挂的请求保活（spec §6 候选 C2 否决理由）。
//
// 两个时间戳分工不可互换（2026-07-31 spec §2.4 不变式 1）：
//   lastFrameAt   任意帧（含保活帧）刷新 → 顺延判据，语义「传输层还活着」
//   lastContentAt 仅内容帧刷新           → 预算判据，语义「生成多久没推进」
// 用 lastFrameAt 做预算判据等于让保活帧自己给自己续命，服务端空转时客户端会被
// 无限挂起——那正是本次要治的缺口。
//
// 刻意零 import：tunnelFetch ↔ claude.ts 两侧都要引本模块，任何依赖都可能引入
// 循环 import（tunnelFetch.ts 头部已有同类警示）。
//
// 清理契约：主路径 = tunnelFetch 的 closeStream()/cancel()（覆盖全部流终止路）；
// 兜底 = claude.ts 查询级 finally。漏清理的条目只是陈旧时间戳，transportDeferralMs
// 超窗即 null，不会顺延任何后续请求（spec §5 不变式 6），但会占内存——两层清理并存。

/** 入站帧类型：内容帧推进生成，保活帧只维持字节流动（判据 llmTunnel/keepalive.ts） */
export type StreamTransportFrameKind = 'content' | 'keepalive'

export interface StreamTransportActivity {
  /** 最近一次任意入站帧（含保活帧） */
  lastFrameAt: number
  /** 最近一次内容帧；整轮无内容帧时保持为首帧时刻（预算从流真正开始计时） */
  lastContentAt: number
}

const activityByRequest = new Map<string, StreamTransportActivity>()

/**
 * 记录一次本请求的传输层入站帧到达（Date.now()）。
 *
 * kind 必填，强制调用点表态：漏传默认成 'content' 会让保活帧刷新预算判据，
 * 闸门静默失效且无任何报错——这类默认值最坏 case 正是预算要防的形态。
 */
export function noteStreamTransportActivity(
  clientRequestId: string,
  kind: StreamTransportFrameKind,
): void {
  const now = Date.now()
  const entry = activityByRequest.get(clientRequestId)
  if (!entry) {
    // 首帧无论何种类型都初始化两者：整轮只有保活帧时，预算从流开始计时而非获得豁免
    activityByRequest.set(clientRequestId, {
      lastFrameAt: now,
      lastContentAt: now,
    })
    return
  }
  entry.lastFrameAt = now
  if (kind === 'content') entry.lastContentAt = now
}

/** 本请求的传输层活动时间戳；从未记录（非隧道路径）返回 undefined。 */
export function getStreamTransportActivity(
  clientRequestId: string,
): StreamTransportActivity | undefined {
  return activityByRequest.get(clientRequestId)
}

/** 删除本请求的活动记录（流终止时调用，幂等）。 */
export function clearStreamTransportActivity(clientRequestId: string): void {
  activityByRequest.delete(clientRequestId)
}
