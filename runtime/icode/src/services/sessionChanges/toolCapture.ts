// 工具接入会话净差异捕获的共享 helper（spec 2026-09-07-composer-diff-summary §5.3/§6.1）。
//
// 挂点契约（实施计划 §5）：
// - beginCapture 在「实际校验过的读取结果」与「同步写入」之间同步调用，不插入 await
// - finishCapture 在既有成功出口调用 completed；异常出口调用 failed（finishCapture
//   自行核实磁盘：未写入丢弃候选，已写入按实际内容统计）
// - 全部是统计副作用：任何失败不得改变已授权工具的行为（内部吞错转状态）
import type { CapturedFile, CaptureToken, SessionChangesService } from './types.js'

/** beginCapture 的安全包装：service 未启用或预算失败返回 undefined，不抛错。 */
export function captureBeforeWrite(
  service: SessionChangesService | undefined,
  input: { filePath: string; toolUseId: string; before: CapturedFile },
): CaptureToken | undefined {
  if (service === undefined) return undefined
  try {
    return service.beginCapture(input)
  } catch {
    return undefined
  }
}

/** 成功出口的安全包装：finishCapture completed，不抛错。 */
export function captureSucceeded(
  service: SessionChangesService | undefined,
  token: CaptureToken | undefined,
): void {
  if (service === undefined || token === undefined) return
  void service.finishCapture(token, 'completed').catch(() => {})
}

/**
 * 异常出口的安全包装：finishCapture failed 后原样重抛原错误。
 * 统计收尾不得吞掉 / 改变工具本来的异常。
 */
export async function captureFailedAndRethrow(
  service: SessionChangesService | undefined,
  token: CaptureToken | undefined,
  error: unknown,
): Promise<never> {
  if (service !== undefined && token !== undefined) {
    try {
      await service.finishCapture(token, 'failed')
    } catch {
      /* 统计副作用失败不影响原错误 */
    }
  }
  throw error
}
