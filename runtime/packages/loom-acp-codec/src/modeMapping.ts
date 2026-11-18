/**
 * 权限模式 ↔ ACP mode config option valueId 映射（spec §7.5，双向 SSOT）。
 *
 * CONTRACT-PENDING: 服务端 valueId 命名定稿后钉表（契约 review #10）。当前同名映射。
 * 入站（config_option_update → 宿主模式同步）与出站（setPermissionMode → set_config_option）
 * 必须走同一张表，禁止任一侧绕开直接透传 —— 表一旦变成非恒等映射，绕开侧会静默漂移。
 */

/** 入站：ACP valueId → 宿主权限模式 */
export const MODE_VALUE_IDS: Record<string, string> = {
  default: "default",
  acceptEdits: "acceptEdits",
  plan: "plan",
  bypassPermissions: "bypassPermissions",
}

/** 出站：宿主权限模式 → ACP valueId（MODE_VALUE_IDS 反查；未知模式恒等透传 + 由调用方日志） */
export function modeToValueId(mode: string): string {
  for (const [valueId, hostMode] of Object.entries(MODE_VALUE_IDS)) {
    if (hostMode === mode) return valueId
  }
  return mode
}
