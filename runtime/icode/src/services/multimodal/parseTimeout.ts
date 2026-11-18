/** 单批图片解析的完整生成时限，独立于 SDK 的首响应与空闲超时。 */
export const DEFAULT_PARSE_TIMEOUT_MS = 180_000
const MAX_PARSE_TIMEOUT_MS = 3_600_000

/** 环境配置只接受 1 毫秒至 1 小时的十进制正整数；无效值不能关闭超时。 */
export function resolveParseTimeoutMs(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) return DEFAULT_PARSE_TIMEOUT_MS
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_PARSE_TIMEOUT_MS
    ? parsed
    : DEFAULT_PARSE_TIMEOUT_MS
}
