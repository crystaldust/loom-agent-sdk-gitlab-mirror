// 会话净差异域的内核侧接口定义（spec 2026-09-07-composer-diff-summary §5/§6）。
//
// 快照形状 SSOT 在 @loom/host-protocol 的 SessionChangesSnapshotSchema（Zod）；内核 fork
// 不依赖该包，此处本地结构镜像（对齐内核 HookEvent / SDK SessionChangesSnapshot 先例）。

/** 会话净差异快照（与 host-protocol SessionChangesSnapshotSchema 结构一致）。 */
export interface SessionChangesSnapshot {
  sessionKey: string
  storeId: string
  revision: number
  computedAt: number
  status: 'updating' | 'ready' | 'error'
  trackingCoverage: 'complete' | 'partial'
  statsCoverage: 'complete' | 'partial' | 'none'
  confirmedFileCount: number
  pendingFileCount: number
  omittedFileCount: number
  totals: { additions: number; deletions: number }
  files: SessionChangesFileEntry[]
  reasons: string[]
}

/** 快照内的文件项（与 host-protocol SessionChangesFileSchema 结构一致）。 */
export interface SessionChangesFileEntry {
  fileId: string
  path: string
  workspaceRootId?: string
  oldPath?: string
  changeKind: 'added' | 'modified' | 'deleted' | 'renamed'
  verification: 'confirmed' | 'unknown'
  textStats?: { additions: number; deletions: number }
  statsUnavailableReason?: string
  binary?: boolean
  metadataOnly?: boolean
}

/**
 * 写前捕获的文件状态。
 * exists=false（文件不存在）与 exists=true + 空字节严格区分——两者在净差异里是不同的
 * 事实（不存在 → added/removed 判定；空文件 → 内容比较）。
 */
export type CapturedFile =
  | { exists: false }
  | { exists: true; bytes: Uint8Array; mode?: number }

/** beginCapture 的入参：目标文件 + 归属工具 + 写前内容。 */
export type CaptureInput = {
  filePath: string
  toolUseId: string
  agentId?: string
  before: CapturedFile
}

/** 工具执行的追踪类别：captured = 会产生 beginCapture；readOnly = 只读；untracked = 无可信写入追踪。 */
export type ExecutionTracking = 'captured' | 'readOnly' | 'untracked'

/** 工具执行终态（完成 / 失败 / 取消）。 */
export type ExecutionOutcome = 'completed' | 'failed' | 'cancelled'

/** 捕获令牌：beginCapture 同步返回；预算失败等场景返回 undefined。 */
export type CaptureToken = string

/**
 * 会话净差异服务（按宿主 sessionId + 规范化 cwd 归属一个实例）。
 *
 * 副作用纪律：本服务的所有方法都是统计副作用，异常一律转换为状态（快照 status=error /
 * coverage 降级），不从这些入口抛错改变已授权工具的执行结果。
 */
export interface SessionChangesService {
  /** 在可能写入之前保存未完成标志（readOnly 不产生该标志；untracked 同时保留 coverage gap）。 */
  prepareExecution(input: { toolUseId: string; tracking: ExecutionTracking }): Promise<void>
  /** 等待本工具已登记捕获完成并调度最终核实；清单提交成功且无在途写入才清除未完成标志。 */
  finishExecution(toolUseId: string, outcome: ExecutionOutcome): Promise<void>
  /**
   * 在实际校验过的读取结果与同步写入之间同步调用（不插入 await）：登记写前候选。
   * 返回捕获令牌；预算耗尽 / 超出追踪上限等失败返回 undefined（不抛错）。
   */
  beginCapture(input: CaptureInput): CaptureToken | undefined
  /** 写入结束后核实存在性与实际内容：首次失败且未写入丢弃候选，真正修改才固定基线。 */
  finishCapture(token: CaptureToken, outcome: ExecutionOutcome): Promise<void>
  /** 无可信写入追踪的执行（通用 Bash / MCP）记录 coverage gap；重试不能清除历史缺口。 */
  markCoverageGap(reason: string, toolUseId?: string): void
  /** 核实已跟踪文件并推进 revision；返回最新快照。 */
  refresh(): Promise<SessionChangesSnapshot>
  /** 当前快照（不触发核实）。 */
  readSnapshot(): SessionChangesSnapshot
  /** 订阅快照变化（revision 递增 / 状态变化）；返回取消订阅。 */
  subscribe(listener: (snapshot: SessionChangesSnapshot) => void): () => void
  /** 释放本句柄的订阅与后台队列（最后一个引用才真正关闭）。 */
  dispose(): Promise<void>
}

/** openSessionChanges 的打开结果：不可用时带 reason，不伪造可用服务。 */
export type OpenSessionChangesResult =
  | { available: true; service: SessionChangesService }
  | { available: false; reason: string }
