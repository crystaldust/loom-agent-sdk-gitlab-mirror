import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * 编排挂点的**位置**不变式（spec 2026-08-05 §4.6 + §13.4）。
 *
 * 这是一条纯位置约束：类型检查、单测替身、任何运行时断言都守不住它——把
 * `prepareImagesForOutbound` 那几行往下挪十行，所有既有用例照样全绿，只有「恢复一个多图老会话」
 * 在真机上多压缩一次或直接被拒发。本分支自己就漏过一次：第一版只挪到 `isAtBlockingLimit`
 * 之前，snip / microcompact / autocompact 三处更早的 token 记账仍按含图的那份算。
 *
 * 故直接对源码下断言。判据是各调用点在 `query.ts` 文本里的先后，脆但准：
 * 挪代码的人必然会看到这条用例变红，而红的时候错误信息就是它该读的那段说明。
 */
const QUERY_TS = fileURLToPath(new URL('../../../query.ts', import.meta.url))
const src = readFileSync(QUERY_TS, 'utf-8')

/** 首次出现的下标；找不到直接判死（说明被重命名了，得有人来更新本用例）。 */
function at(needle: string): number {
  const i = src.indexOf(needle)
  expect(i, `query.ts 里找不到 ${needle} —— 若是重命名，请一并更新本用例`).toBeGreaterThan(-1)
  return i
}

describe('图片两阶段编排的挂点位置', () => {
  test('在全部 token 记账之前：snip / microcompact / autocompact / isAtBlockingLimit', () => {
    const hook = at('await prepareImagesForOutbound(')
    // 图占的 token 远大于它的解析文本。挂在这四处任意一处之后，「恢复一个多图老会话」第一轮
    // 就会按含图的那份记账 —— 轻则触发一次本不必要的自动压缩（把真实上下文压掉），
    // 重则被误判超上下文上限而拒发，而实际出站的那份根本没有图。
    expect(hook).toBeLessThan(at('snipModule!.snipCompactIfNeeded('))
    expect(hook).toBeLessThan(at('await deps.microcompact('))
    expect(hook).toBeLessThan(at('await deps.autocompact('))
    expect(hook).toBeLessThan(at('const { isAtBlockingLimit } ='))
  })

  test('在 applyToolResultBudget 之后：先让预算裁完，别去解析已被替换掉的 tool_result', () => {
    expect(at('await applyToolResultBudget(')).toBeLessThan(at('await prepareImagesForOutbound('))
  })

  test('在重试循环之外：解析一次，后续重试带的都是已拼接的纯文本', () => {
    expect(at('await prepareImagesForOutbound(')).toBeLessThan(at('let attemptWithFallback = true'))
  })
})
