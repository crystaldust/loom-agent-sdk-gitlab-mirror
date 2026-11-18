/**
 * LOOM PATCH（bugs#1230）：max_turns 截停判定 + 上报载荷的单一来源。
 *
 * query.ts 的 `turnCount` 从 1 起算，进入第 N 轮循环体时 turnCount === N；
 * 走到截停判定处时该轮的模型调用与工具执行都已完成，所以：
 *
 * - **是否截停 = 再跑一轮会不会超上限**（turnCount + 1 > maxTurns）
 * - **已完成轮数 = turnCount 本身**（上报给宿主的 num_turns / 错误文案的「运行 N 轮」用它，
 *   不要用 turnCount + 1 —— 那是「下一轮的序号」，那一轮根本没跑）
 *
 * 修复前两处调用点各自把下一轮序号当成已完成轮数上报，maxTurns=1 的用户只跑了 1 轮
 * 却看到「运行 2 轮后达到上限」。判定本身没问题，只有上报数字多 1。
 *
 * `maxTurns` 为 0 / undefined = 不限（与宿主设置项「0 = 不限」一致）。
 */
export function maxTurnsStop(
  turnCount: number,
  maxTurns: number | undefined,
): { maxTurns: number; turnCount: number } | null {
  if (!maxTurns || turnCount + 1 <= maxTurns) return null
  return { maxTurns, turnCount }
}
