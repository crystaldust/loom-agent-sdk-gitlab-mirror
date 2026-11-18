/**
 * @file appServerNormalizer.golden.test.ts
 *
 * Golden 对照测试：钉死内核 AppServerNormalizer 的 typed 输出 ≡ 验证过的期望（基于 SDK MessageNormalizer）。
 *
 * 目标：
 *   同一批原始帧语料，内核 AppServerNormalizer 输出必须与冻结的 golden 逐条等价。
 *   任何移植回归（字段名/值改变、帧处理逻辑变化）都会导致测试变红。
 *
 * Golden 生成：
 *   golden 文件 `__fixtures__/normalizer-frames.expected.json` 由 `scripts/gen-normalizer-golden.mjs`
 *   一次性生成（以 SDK MessageNormalizer 为基准，做必要映射），入库冻结。
 *   **只有在 AppServerNormalizer 行为有意变更时才重新生成**（重新生成 = 有意修改，需人工 review diff）。
 *
 * 映射与排除说明（gen 脚本已处理，测试侧只做 maskTimestamps）：
 *   - `mcp_status_update`：v1 union 无此类型，AppServerNormalizer 不 emit，已从 golden 过滤。
 *   - `token_usage`：结构化提取（AppServerNormalizer 移植自 SDK normalizeTokenUsage），
 *     golden 直接使用 SDK 实际输出作为 oracle（两者形状一致，SDK 变更可被 golden 重生成感知）。
 *   - `hook_event.data.timestamp` / `subagent_update.entries[].timestamp`：Date.now() 非确定性；
 *     测试和 golden 双方均 maskTimestamps(置 0) 后比较。
 *   - `subagent_update`：SubagentFolder 100ms trailing flush，需等待后用哨兵帧触发。
 *     golden 末尾包含哨兵 result 及 subagent_update；测试里等 130ms 后处理哨兵帧。
 *
 * 为什么不测 subactivity tick：
 *   tickMs=0 下没有定时心跳，避免 timer 不确定性干扰对照。subactivity 已在
 *   appServerNormalizer.test.ts 的专项测试中覆盖。
 *
 * 如何确认 golden 是「真」比对（非空测）：
 *   1. 期望数组含 25 条事件，不为空。
 *   2. 测试开头断言 expected.length > 0。
 *   3. 故意改坏路径验证：若把 normalizer 里的 assistant_text → 'BAD_TYPE'，测试即变红。
 */

import { describe, it, expect } from 'bun:test'
import { AppServerNormalizer } from './appServerNormalizer.js'
import frames from './__fixtures__/normalizer-frames.json'
import expected from './__fixtures__/normalizer-frames.expected.json'

const MASK_TIMESTAMP = 0

/** mask 非确定性 timestamp 字段（用于对照时排除 Date.now() 差异）。 */
function maskTimestamps(event: Record<string, unknown>): Record<string, unknown> {
  if (event.type === 'hook_event' && event.data && typeof event.data === 'object') {
    return { ...event, data: { ...(event.data as Record<string, unknown>), timestamp: MASK_TIMESTAMP } }
  }
  if (event.type === 'subagent_update' && Array.isArray(event.entries)) {
    return {
      ...event,
      entries: (event.entries as Array<Record<string, unknown>>).map((e) => ({
        ...e,
        timestamp: MASK_TIMESTAMP,
      })),
    }
  }
  return event
}

describe('AppServerNormalizer golden（对照冻结期望，钉死移植正确性）', () => {
  it('非 subagent 帧：逐条 typed 输出与 golden 等价（同步路径，tickMs=0）', () => {
    // 非空性保护：golden 不为空才有意义
    expect(expected.length).toBeGreaterThan(0)

    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })

    // 处理所有帧（同步），不包含哨兵帧（哨兵在下面异步测试里处理）
    // golden 的最后两条是：[sentinel_result, subagent_update]
    // 前 N-2 条对应同步帧的输出
    const syncExpected = expected.slice(0, expected.length - 2)

    const actual = frames
      .flatMap((f) => {
        const { _comment: _, ...frame } = f as Record<string, unknown>
        return n.process(frame)
      })
      .map(maskTimestamps)

    // 断言总数与期望一致（sentinel + subagent_update 还没到，所以 actual 少 2 条）
    expect(actual.length).toBe(syncExpected.length)
    expect(actual).toEqual(syncExpected)

    n.dispose()
  })

  it('subagent + 哨兵帧：等 SubagentFolder flush 后 subagent_update 与 golden 等价', async () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })

    // 处理所有帧
    frames.forEach((f) => {
      const { _comment: _, ...frame } = f as Record<string, unknown>
      n.process(frame)
    })

    // 等 SubagentFolder 100ms trailing flush（比 FLUSH_DELAY_MS=100ms 多一个裕量）
    await new Promise<void>((r) => setTimeout(r, 130))

    // 哨兵帧触发 flushPending，drain subagent_update + 产 result
    const sentinelOut = n
      .process({ type: 'result', subtype: 'success', duration_ms: 0, is_error: false })
      .map(maskTimestamps)

    // golden 末尾两条：[sentinel_result, subagent_update]
    const goldenTail = expected.slice(expected.length - 2)

    expect(sentinelOut.length).toBe(2)
    expect(sentinelOut).toEqual(goldenTail)

    n.dispose()
  })
})
