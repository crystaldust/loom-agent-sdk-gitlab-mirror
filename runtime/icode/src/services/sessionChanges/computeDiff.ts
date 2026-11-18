// 净差异计算（spec 2026-09-07-composer-diff-summary §5.2 / §6.5）。
//
// 比较方向固定「基线 → 当前」；行级 diff 用已安装 diff 库的异步 callback 模式
// （timeout + maxEditLength，达到限制返回不可统计原因，绝不把 undefined 当零差异）。
// 仅统计视图做 CRLF / LF 逻辑行处理；原始内容保留给详情。
import { diffLines } from 'diff'
import {
  SessionChangesBudget,
} from './budget.js'

export type SideState =
  | { exists: false }
  | { exists: true; bytes: Uint8Array }

export type FileDiffOutcome =
  | {
      kind: 'identical'
    }
  | {
      kind: 'changed'
      changeKind: 'added' | 'modified' | 'deleted'
      textStats?: { additions: number; deletions: number }
      statsUnavailableReason?: string
      binary?: boolean
    }

/** 判断两个字节序列是否完全一致（存在性相同 + 字节相同）。 */
export function bytesEqual(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * 尝试把字节解码为 UTF-8 文本。二进制判定：解码出 U+FFFD 替换字符即视为不可靠文本
 * （保守策略：宁可标 binary 也不把乱码当文本统计行数）。
 */
export function decodeText(
  bytes: Uint8Array,
): { ok: true; text: string } | { ok: false; reason: string } {
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    if (text.includes('\uFFFD')) {
      return { ok: false, reason: 'binary' }
    }
    return { ok: true, text }
  } catch {
    return { ok: false, reason: 'binary' }
  }
}

/**
 * 单文件异步行级 diff。超时 / 超最大编辑距离时 resolve 为 null（不可统计），
 * 绝不返回假零值。timeout / maxEditLength 来自统一预算。
 *
 * diff@8 的 async 模式经 options.callback 启用（callback 是 options 字段而非位置参数）：
 * 每个 editLength 步进包在 setTimeout 里，不阻塞事件循环；abort 时 callback(undefined)。
 */
export function computeLineStats(
  baselineText: string,
  currentText: string,
): Promise<{ additions: number; deletions: number } | null> {
  return new Promise(resolve => {
    diffLines(baselineText, currentText, {
      timeout: SessionChangesBudget.DIFF_TIMEOUT_MS,
      maxEditLength: SessionChangesBudget.DIFF_MAX_EDIT_DISTANCE,
      // 统计视图的 CRLF / LF 逻辑行归一（GNU diff --strip-trailing-cr 语义）。
      // 原始内容不在此处理，保留给详情读取。
      stripTrailingCr: true,
      callback: parts => {
        if (parts === undefined) {
          resolve(null)
          return
        }
        let additions = 0
        let deletions = 0
        for (const part of parts) {
          if (part.added) additions += countLogicalLines(part.value)
          else if (part.removed) deletions += countLogicalLines(part.value)
        }
        resolve({ additions, deletions })
      },
    })
  })
}

/** 统计视图的 CRLF 归一（stripTrailingCr 语义）：\r\n 与 \n 视为同一逻辑行。 */
function countLogicalLines(value: string): number {
  const normalized = value.replace(/\r\n/g, '\n')
  // 对齐 diff 的 tokenize 行为：末尾换行不产生额外空行
  let count = 0
  let sawContent = false
  for (const ch of normalized) {
    if (ch === '\n') count++
    else sawContent = true
  }
  if (sawContent && !normalized.endsWith('\n')) count++
  return count
}

/**
 * 比较一个文件的基线与当前内容，产出净差异结论。
 * exists=false（不存在）与 exists=true + 空字节严格区分。
 */
export async function diffFile(baseline: SideState, current: SideState): Promise<FileDiffOutcome> {
  if (!baseline.exists && !current.exists) {
    return { kind: 'identical' }
  }
  if (!baseline.exists && current.exists) {
    const outcome = await sideStats('', current)
    return outcome === null
      ? { kind: 'changed', changeKind: 'added', statsUnavailableReason: 'diff_limit' }
      : { kind: 'changed', changeKind: 'added', textStats: outcome }
  }
  if (baseline.exists && !current.exists) {
    // 删除 = 基线全量删除：computeLineStats(基线, 空)
    const deletedBytes = (baseline as { exists: true; bytes: Uint8Array }).bytes
    const decoded = decodeText(deletedBytes)
    if (!decoded.ok) {
      return { kind: 'changed', changeKind: 'deleted', statsUnavailableReason: 'binary', binary: true }
    }
    const stats = await computeLineStats(normalizeForStats(decoded.text), '')
    return stats === null
      ? { kind: 'changed', changeKind: 'deleted', statsUnavailableReason: 'diff_limit' }
      : { kind: 'changed', changeKind: 'deleted', textStats: stats }
  }
  const base = baseline as { exists: true; bytes: Uint8Array }
  const cur = current as { exists: true; bytes: Uint8Array }
  if (bytesEqual(base.bytes, cur.bytes)) {
    return { kind: 'identical' }
  }
  const baseDecoded = decodeText(base.bytes)
  const curDecoded = decodeText(cur.bytes)
  if (!baseDecoded.ok || !curDecoded.ok) {
    // 二进制：内容摘要确认变化 → 计文件数，行数未知
    return { kind: 'changed', changeKind: 'modified', statsUnavailableReason: 'binary', binary: true }
  }
  const stats = await computeLineStats(normalizeForStats(baseDecoded.text), normalizeForStats(curDecoded.text))
  return stats === null
    ? { kind: 'changed', changeKind: 'modified', statsUnavailableReason: 'diff_limit' }
    : {
        kind: 'changed',
        changeKind: 'modified',
        // 0/0（纯行尾 / 末尾换行差异被归一吸收）仍算文件变更，统计按 0 行展示
        textStats: stats,
      }
}

/** 统计视图归一：CRLF → LF（原始内容不做此处理，保留给详情）。 */
function normalizeForStats(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

async function sideStats(empty: string, side: { exists: true; bytes: Uint8Array }) {
  const decoded = decodeText(side.bytes)
  if (!decoded.ok) return null
  return computeLineStats(empty, normalizeForStats(decoded.text))
}
