// 会话净差异域的内核侧预算常量（spec §6.5 首版预算）。
//
// 跨层 SSOT：与 @loom/host-protocol data/sessionChanges.ts 的 SessionChangesBudget 数值
// 一致；内核 fork 不 import 该包，此处本地镜像（对齐内核 KNOWN_SERVER_EVENT_TYPES 先例）。
// 数值调整须两处同步。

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
  /** 详情内容单块原始数据上限（字节）。 */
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
