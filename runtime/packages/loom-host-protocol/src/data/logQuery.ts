import { z } from "zod"
import { LogEventSchema } from "./log"

/**
 * LogPanel ↔ extension IPC：日志查询协议（P0 Task 0.6）。
 *
 * 设计：webview 沙箱无法直接读盘，所有 jsonl / index.json 访问走扩展层 IPC。
 * 三类消息：
 *   - log:list-sessions（webview → extension）：列 LogIndex 条目
 *   - log:query（webview → extension）：分页拉取某 session 的 events
 *   - log:query-result（extension → webview）：上面任一消息的结果回包
 *
 * requestId 让同一 panel 同时发多个请求时 webview 端能正确路由结果到 caller。
 */

export const LogIndexEntrySchema = z.object({
  sessionId: z.string(),
  date: z.string(),
  cwd: z.string().optional(),
  title: z.string().optional(),
  startedAt: z.number(),
  endedAt: z.number(),
  eventCount: z.number(),
  traceCount: z.number(),
  errorCount: z.number(),
  linkedChatSessionId: z.string().optional(),
  /** 进行中会话（本窗口活跃统计实时合并，或其他窗口心跳新鲜且未 session_end） */
  active: z.boolean().optional(),
  /** 会话已收到 session_end（index 持久化字段，跨窗口进行中判定依据） */
  ended: z.boolean().optional(),
  /** 从导出文件导入的只读会话（内存态，不进 index / retention / overview） */
  imported: z.boolean().optional(),
})

export type LogIndexEntryDTO = z.infer<typeof LogIndexEntrySchema>

export const LogQueryFilterSchema = z.object({
  eventTypes: z.array(z.string()).optional(),
  turnId: z.string().optional(),
  agentScope: z.enum(["main", "subagent", "system", "orphan"]).optional(),
  traceId: z.string().optional(),
})

export type LogQueryFilter = z.infer<typeof LogQueryFilterSchema>

// ---------- webview → extension ----------

export const LogListSessionsMessageSchema = z.object({
  type: z.literal("log:list-sessions"),
  requestId: z.string(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  cwd: z.string().optional(),
  /** 用户点"刷新"时为 true：重读磁盘 index.json，拾取其他窗口新完成的会话 */
  refresh: z.boolean().optional(),
})

export type LogListSessionsMessage = z.infer<typeof LogListSessionsMessageSchema>

export const LogQueryMessageSchema = z.object({
  type: z.literal("log:query"),
  requestId: z.string(),
  sessionId: z.string(),
  date: z.string().optional(),
  cursor: z.number().int().nonnegative().optional(),
  pageSize: z.number().int().positive().max(2000).optional(),
  filter: LogQueryFilterSchema.optional(),
})

export type LogQueryMessage = z.infer<typeof LogQueryMessageSchema>

export const LogExportPreviewMessageSchema = z.object({
  type: z.literal("log:export-preview"),
  requestId: z.string(),
  sessionId: z.string(),
  date: z.string().optional(),
})

export type LogExportPreviewMessage = z.infer<typeof LogExportPreviewMessageSchema>

export const LogExportSaveMessageSchema = z.object({
  type: z.literal("log:export-save"),
  requestId: z.string(),
  sessionId: z.string(),
  date: z.string().optional(),
})

export type LogExportSaveMessage = z.infer<typeof LogExportSaveMessageSchema>

/** 触发导入导出文件（扩展层弹 showOpenDialog，webview 不传路径） */
export const LogImportMessageSchema = z.object({
  type: z.literal("log:import"),
  requestId: z.string(),
})

export type LogImportMessage = z.infer<typeof LogImportMessageSchema>

export const LogMaintenanceMessageSchema = z.object({
  type: z.literal("log:maintenance"),
  requestId: z.string(),
  action: z.enum(["payload", "retention", "quota"]),
})

export type LogMaintenanceMessage = z.infer<typeof LogMaintenanceMessageSchema>

/** 跨会话关键词搜索（F5）：扩展层扫描日期范围内全部会话 jsonl，按会话分组返回命中 */
export const LogSearchMessageSchema = z.object({
  type: z.literal("log:search"),
  requestId: z.string(),
  keyword: z.string().min(1),
  /** 缺省由扩展层取近 7 天 */
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  /** 当前项目作用域（由宿主在 parse 后权威注入）：仅搜当前 cwd 的会话，避免命中其他项目日志 */
  cwd: z.string().optional(),
})

export type LogSearchMessage = z.infer<typeof LogSearchMessageSchema>

export const LogDiagnosticsMessageSchema = z.object({
  type: z.literal("log:diagnostics"),
  requestId: z.string(),
  /** 当前项目作用域（宿主权威注入）：诊断自检的会话计数只覆盖当前 cwd（磁盘占用仍全局） */
  cwd: z.string().optional(),
})

export type LogDiagnosticsMessage = z.infer<typeof LogDiagnosticsMessageSchema>

// ---------- extension → webview ----------

export const LogListSessionsResultSchema = z.object({
  type: z.literal("log:list-sessions-result"),
  requestId: z.string(),
  entries: z.array(LogIndexEntrySchema),
})

export type LogListSessionsResult = z.infer<typeof LogListSessionsResultSchema>

export const LogQueryResultSchema = z.object({
  type: z.literal("log:query-result"),
  requestId: z.string(),
  events: z.array(LogEventSchema),
  nextCursor: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  /** 损坏/撕裂行数（JSON.parse 失败或 schema 不合，已跳过）；>0 时 UI 提示 */
  skippedLines: z.number().int().nonnegative().optional(),
  /** 该会话超过单文件上限发生过轮转，结果已拼接 .jsonl.1 的早期事件 */
  rotatedMerged: z.boolean().optional(),
})

export type LogQueryResult = z.infer<typeof LogQueryResultSchema>

export const LogQueryErrorSchema = z.object({
  type: z.literal("log:query-error"),
  requestId: z.string(),
  message: z.string(),
})

export type LogQueryError = z.infer<typeof LogQueryErrorSchema>

export const LogExportPreviewResultSchema = z.object({
  type: z.literal("log:export-preview-result"),
  requestId: z.string(),
  sessionId: z.string(),
  eventCount: z.number().int().nonnegative(),
  preview: z.string(),
  redacted: z.boolean(),
})

export type LogExportPreviewResult = z.infer<typeof LogExportPreviewResultSchema>

export const LogExportSaveResultSchema = z.object({
  type: z.literal("log:export-save-result"),
  requestId: z.string(),
  ok: z.boolean(),
  path: z.string().optional(),
})

export type LogExportSaveResult = z.infer<typeof LogExportSaveResultSchema>

export const LogImportResultSchema = z.object({
  type: z.literal("log:import-result"),
  requestId: z.string(),
  /** false = 用户取消了文件选择（非错误；解析失败走 log:query-error） */
  ok: z.boolean(),
  entry: LogIndexEntrySchema.optional(),
  /** 导出包自带 meta（loomVersion / platform 等），导入摘要 banner 展示 */
  meta: z.record(z.unknown()).optional(),
  diagnostics: z.record(z.unknown()).optional(),
  /** schema 不识别被跳过的事件数（跨版本导入 fail-open，>0 时 UI 提示） */
  skippedEvents: z.number().int().nonnegative().optional(),
  fileName: z.string().optional(),
})

export type LogImportResult = z.infer<typeof LogImportResultSchema>

export const LogMaintenanceResultSchema = z.object({
  type: z.literal("log:maintenance-result"),
  requestId: z.string(),
  action: z.enum(["payload", "retention", "quota"]),
  ok: z.boolean(),
  message: z.string(),
})

export type LogMaintenanceResult = z.infer<typeof LogMaintenanceResultSchema>

export const LogSearchResultSchema = z.object({
  type: z.literal("log:search-result"),
  requestId: z.string(),
  /** 按会话分组（最近优先）；samples 是每会话前若干条命中事件摘要 */
  groups: z.array(z.object({
    sessionId: z.string(),
    date: z.string(),
    title: z.string().optional(),
    matchCount: z.number().int().nonnegative(),
    samples: z.array(z.object({
      ts: z.number(),
      eventType: z.string(),
      summary: z.string(),
    })),
  })),
  /** 实际扫描的会话数（封顶提示用） */
  scannedSessions: z.number().int().nonnegative(),
  /** 日期范围内的会话总数；> scannedSessions 说明被 cap */
  sessionsInRange: z.number().int().nonnegative(),
})

export type LogSearchResult = z.infer<typeof LogSearchResultSchema>

export const LogDiagnosticsResultSchema = z.object({
  type: z.literal("log:diagnostics-result"),
  requestId: z.string(),
  snapshot: z.object({
    schemaVersion: z.string(),
    capturePolicy: z.string(),
    enabled: z.boolean(),
    sessionsTotal: z.number().int().nonnegative(),
    sessionsLast24h: z.number().int().nonnegative(),
    traceCountLast24h: z.number().int().nonnegative(),
    errorCountLast24h: z.number().int().nonnegative(),
    orphanRatio: z.number().nonnegative(),
    reportLines: z.array(z.string()),
    /** 日志目录磁盘占用字节数（2026-06-10 规划 4.4：配额清理预期管理） */
    diskUsageBytes: z.number().int().nonnegative().optional(),
    /** 最早可查日期（YYYY-MM-DD）；配额/保留期清理后用户对"还能查多久前"有预期 */
    earliestDate: z.string().optional(),
  }),
})

export type LogDiagnosticsResult = z.infer<typeof LogDiagnosticsResultSchema>

// ---------- 近 24h 跨会话聚合（2026-06-10 规划 4.5） ----------

export const LogOverviewMessageSchema = z.object({
  type: z.literal("log:overview"),
  requestId: z.string(),
  /** 当前项目作用域（由宿主在 parse 后权威注入）：诊断聚合只覆盖当前 cwd 的会话 */
  cwd: z.string().optional(),
})

export type LogOverviewMessage = z.infer<typeof LogOverviewMessageSchema>

export const LogOverviewResultSchema = z.object({
  type: z.literal("log:overview-result"),
  requestId: z.string(),
  /** 近 24h 错误事件清单（按 ts 降序，封顶 100 条），点击跳对应会话事件流 */
  errors: z.array(z.object({
    ts: z.number(),
    sessionId: z.string(),
    date: z.string(),
    eventType: z.string(),
    summary: z.string(),
  })),
  /** 慢请求 TOP（latencyMs 降序，封顶 10 条） */
  slowTraces: z.array(z.object({
    ts: z.number(),
    sessionId: z.string(),
    date: z.string(),
    traceId: z.string(),
    method: z.string(),
    urlHost: z.string(),
    urlPath: z.string(),
    latencyMs: z.number(),
    statusCode: z.number().optional(),
  })),
  /** 按模型分组的轮次耗时分布 */
  modelStats: z.array(z.object({
    modelName: z.string(),
    turnCount: z.number().int().nonnegative(),
    totalMs: z.number().nonnegative(),
    avgMs: z.number().nonnegative(),
  })),
  /** 扫描了多少个会话（封顶提示用：扫描数 < 24h 会话数说明被 cap 了） */
  scannedSessions: z.number().int().nonnegative(),
  sessionsLast24h: z.number().int().nonnegative(),
})

export type LogOverviewResult = z.infer<typeof LogOverviewResultSchema>
