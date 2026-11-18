// 会话净改动（session changes）域的数据 schema 与预算常量 SSOT。
//
// spec：docs/specs/2026-09-07-composer-diff-summary-design.md §5 / §6.2 / §6.5。
// 三层关系（对齐 capabilities.ts 的分层惯例）：
// - 本文件（data 层）：纯载荷 schema + 预算常量，不带 IPC envelope。
// - `../webview/sessionChanges.ts`：webview ↔ host 双向消息 envelope。
// - `../app-server/v1/events.ts`（SessionChangesEventSchema）：内核 → 宿主的 wire 事件。
//
// 与旧 changeSummary / FileChangeData 的关系：旧类型是 tool_use 意图派生（工具开始时派生、
// 无行数、Write 固定 create），本域是内容核实的会话净差异快照，独立数据类型、不改旧字段。
import { z } from "zod"

/** 非负整数（计数 / 版本 / 字节偏移统一口径；revision 递增语义在服务层）。 */
const nonNegativeInt = z.number().int().nonnegative()

/** 累计行数：非负有限整数（拒绝 NaN / Infinity / 负数 / 小数——不允许伪装成 0 差异）。 */
const lineCount = z
  .number()
  .refine((v) => Number.isFinite(v) && Number.isInteger(v) && v >= 0, {
    message: "行数必须是非负有限整数",
  })

/**
 * 会话 Diff 统一预算（spec §6.5 首版预算，集中定义；实施细节在内核，常量跨层共享）。
 * 边界测试引用这些常量，后续按测量调整只改这里。
 */
export const SessionChangesBudget = {
  /** 单个可统计文本上限（字节）。 */
  MAX_TEXT_BYTES: 2 * 1024 * 1024,
  /** 每会话当前内容与基线合计上限（字节）。 */
  MAX_SESSION_CONTENT_BYTES: 64 * 1024 * 1024,
  /** 旧版本与有效租约另设上限（字节）。 */
  MAX_HISTORY_BYTES: 64 * 1024 * 1024,
  /** 最多追踪文件数。 */
  MAX_TRACKED_FILES: 1000,
  /** 汇总元数据（单条快照消息）序列化上限（字节）。 */
  MAX_SUMMARY_METADATA_BYTES: 512 * 1024,
  /** 详情内容单块原始数据上限（字节）；schema 校验的 maxBytes 亦以此封顶。 */
  MAX_CONTENT_CHUNK_BYTES: 64 * 1024,
  /** 详情内容序列化响应上限（字节）。 */
  MAX_CONTENT_RESPONSE_BYTES: 128 * 1024,
  /** 详情读取租约时长（毫秒）。 */
  LEASE_TIMEOUT_MS: 60_000,
  /** daemon 内容热缓存上限（字节）。 */
  CONTENT_HOT_CACHE_BYTES: 128 * 1024 * 1024,
  /** 同时进行的差异计算数。 */
  SINGLE_DIFF_COMPUTATION_LIMIT: 1,
  /** 单文件异步 diff 超时（毫秒）。 */
  DIFF_TIMEOUT_MS: 100,
  /** 单文件 diff 最大编辑距离。 */
  DIFF_MAX_EDIT_DISTANCE: 10_000,
  /** 常规写入刷新合并窗口（毫秒；设计区间 250–500 的取值）。 */
  REFRESH_MERGE_WINDOW_MS: 300,
} as const

/** 文件项行数统计（可选——二进制 / 计算超限等缺失时必须带原因）。 */
export const SessionChangesTextStatsSchema = z.object({
  additions: lineCount,
  deletions: lineCount,
})
export type SessionChangesTextStats = z.infer<typeof SessionChangesTextStatsSchema>

/** 汇总行数（来自完整计算域，不从截断 files 数组重算）。 */
export const SessionChangesTotalsSchema = z.object({
  additions: lineCount,
  deletions: lineCount,
})
export type SessionChangesTotals = z.infer<typeof SessionChangesTotalsSchema>

/**
 * 文件项。changeKind 是实际变化种类；verification 独立表达「变化是否已确认」——
 * 尚未核实的项用 unknown，不能凭工具 action 混进 confirmedFileCount。
 */
export const SessionChangesFileSchema = z
  .object({
    /** 稳定文件标识（同一文件的重复编辑去重键）。 */
    fileId: z.string().min(1),
    /** 显示路径（相对工作区根；多根场景配合 workspaceRootId 分组）。 */
    path: z.string().min(1),
    /** 所属工作区根标识（多根工作区分组用；单根可省略）。 */
    workspaceRootId: z.string().optional(),
    /** 重命名前的路径（仅 changeKind=renamed）。 */
    oldPath: z.string().min(1).optional(),
    changeKind: z.enum(["added", "modified", "deleted", "renamed"]),
    /** confirmed = 内容核实后的净变化；unknown = 有已知路径但尚未确认。 */
    verification: z.enum(["confirmed", "unknown"]),
    /** 行数统计；缺失时必须带 statsUnavailableReason（禁止填 0 伪装成无差异）。 */
    textStats: SessionChangesTextStatsSchema.optional(),
    statsUnavailableReason: z.string().optional(),
    /** 二进制 / 无法可靠解码（行数为空，展示「二进制」）。 */
    binary: z.boolean().optional(),
    /** 仅元数据（mode 等）变化，无内容差异。 */
    metadataOnly: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.changeKind === "renamed" && v.oldPath === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["oldPath"],
        message: "renamed 必须带 oldPath（有可靠移动来源才合并为重命名）",
      })
    }
    if (v.textStats !== undefined && v.statsUnavailableReason !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "textStats 与 statsUnavailableReason 互斥",
      })
    }
    if (v.textStats === undefined && v.statsUnavailableReason === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "行数未知必须带 statsUnavailableReason，不能伪装成零差异",
      })
    }
  })
export type SessionChangesFile = z.infer<typeof SessionChangesFileSchema>

/**
 * 会话净差异快照（typed session_changes 事件的 data；宿主 translator 原样转发）。
 * totals 由完整计算域产生，不从截断 files 数组重算；omittedFileCount 表示元数据
 * 预算导致未传到前端的项数。
 */
export const SessionChangesSnapshotSchema = z
  .object({
    sessionKey: z.string().min(1),
    storeId: z.string().min(1),
    /** 单调递增版本；服务状态变化即形成新 revision。 */
    revision: nonNegativeInt,
    /** 计算时间（毫秒时间戳，宿主域）。 */
    computedAt: z.number(),
    status: z.enum(["updating", "ready", "error"]),
    trackingCoverage: z.enum(["complete", "partial"]),
    statsCoverage: z.enum(["complete", "partial", "none"]),
    /** 已确认净变化的文件数（不含 verification=unknown 的项）。 */
    confirmedFileCount: nonNegativeInt,
    /** 有已知路径但未确认净变化的项数。 */
    pendingFileCount: nonNegativeInt,
    /** 元数据预算导致未传到前端的项数。 */
    omittedFileCount: nonNegativeInt,
    totals: SessionChangesTotalsSchema,
    /** 元数据列表（可能被预算截断；totals 与计数不截断）。 */
    files: z.array(SessionChangesFileSchema),
    /** 状态原因（coverage 缺口 / 计算失败等；status=error 时必填）。 */
    reasons: z.array(z.string().min(1)),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.status === "error" && v.reasons.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reasons"],
        message: "status=error 必须带原因，不能伪装成空结果",
      })
    }
  })
export type SessionChangesSnapshot = z.infer<typeof SessionChangesSnapshotSchema>

/**
 * 面板绑定（宿主每次绑定面板到会话时生成 bindingId，bootstrap 时下发）。
 * available=true 的读取完成态必须带 sessionKey + storeId 两个身份；
 * available=false 只带 reason，不伪造空快照。
 */
export const SessionChangesBindingSchema = z
  .object({
    bindingId: z.string().min(1),
    available: z.boolean(),
    sessionKey: z.string().min(1).optional(),
    storeId: z.string().min(1).optional(),
    reason: z.string().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.available && (v.sessionKey === undefined || v.storeId === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "available=true 必须同时携带 sessionKey 与 storeId",
      })
    }
    if (!v.available && v.reason === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "available=false 必须携带 reason（不伪造空快照）",
      })
    }
  })
export type SessionChangesBinding = z.infer<typeof SessionChangesBindingSchema>

/** webview Ready 可申报的能力（宿主与 webview 握手；与内核 initialize capabilities 相互独立）。 */
export const KNOWN_WEBVIEW_SESSION_CHANGES_CAPABILITIES = ["session-changes-v1"] as const
export type KnownWebviewSessionChangesCapability = (typeof KNOWN_WEBVIEW_SESSION_CHANGES_CAPABILITIES)[number]
