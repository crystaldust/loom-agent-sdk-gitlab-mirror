import { describe, it, expect } from 'bun:test'
import { formatResultErrorDiagnostic } from './appServerResultDiagnostic.js'

/**
 * result 错误帧诊断行守护：errors[] 明细必须（脱敏 + 截断后）落 stderr 单行，
 * 兑现宿主红条「详情请看 Output "Loom" 频道」的指引（typed ResultEvent 不带明细）。
 */

describe('formatResultErrorDiagnostic', () => {
  const edeFrame = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: [
      '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null',
    ],
    ...over,
  })

  it('错误 result 帧 → 单行带 threadId/subtype/明细', () => {
    const line = formatResultErrorDiagnostic('t1', edeFrame())
    expect(line).toBe(
      '[app-server] result_diagnostic threadId=t1 subtype=error_during_execution errors[1]: ' +
        '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null',
    )
  })

  it('非 result / 非错误 / 无 errors → null', () => {
    expect(formatResultErrorDiagnostic('t1', { type: 'assistant' })).toBeNull()
    expect(
      formatResultErrorDiagnostic('t1', edeFrame({ is_error: false })),
    ).toBeNull()
    expect(formatResultErrorDiagnostic('t1', edeFrame({ errors: [] }))).toBeNull()
    expect(
      formatResultErrorDiagnostic('t1', edeFrame({ errors: undefined })),
    ).toBeNull()
  })

  it('清洗后全空的 errors（空串/纯空白）→ null，不输出假明细行', () => {
    expect(formatResultErrorDiagnostic('t1', edeFrame({ errors: [''] }))).toBeNull()
    expect(
      formatResultErrorDiagnostic('t1', edeFrame({ errors: ['   ', '\n\n'] })),
    ).toBeNull()
  })

  it('多行错误压扁为单行（stderr 管道按行广播）', () => {
    const line = formatResultErrorDiagnostic(
      't1',
      edeFrame({ errors: ['line1\nline2\n  line3'] }),
    )
    expect(line).toContain('line1 ⏎ line2 ⏎ line3')
    expect(line).not.toContain('\n')
  })

  it('秘密文本被 sanitizeErrorText 擦除', () => {
    const line = formatResultErrorDiagnostic(
      't1',
      edeFrame({ errors: ['auth failed: Bearer sk-ant-api03-abcdefghijklmnop0123456789'] }),
    )
    expect(line).not.toContain('sk-ant-api03-abcdefghijklmnop0123456789')
  })

  it('单条超长截断（sanitizeErrorText 512 上限）', () => {
    const line = formatResultErrorDiagnostic('t1', edeFrame({ errors: ['x'.repeat(2000)] }))
    expect(line).not.toBeNull()
    expect(line!.length).toBeLessThan(700)
    expect(line).toContain('…')
  })

  it('条数超限保首条摘要 + 最新尾部条目，并注明剩余数量（no silent caps）', () => {
    // in-memory 缓冲按时间旧→新追加，最接近失败点的错误在末尾——截头会把致因裁掉
    const errors = ['[ede_diagnostic] summary', ...Array.from({ length: 7 }, (_, i) => `err-${i}`)]
    const line = formatResultErrorDiagnostic('t1', edeFrame({ errors }))
    expect(line).toContain('errors[8] (+3 more):')
    expect(line).toContain('[ede_diagnostic] summary') // 首条摘要恒保留
    expect(line).toContain('err-6') // 最新条目保留
    expect(line).toContain('err-3') // 尾部窗口起点
    expect(line).not.toContain('err-2') // 中段旧条目被裁
    expect(line).not.toContain('err-0')
  })

  it('非字符串条目容错（String() 兜底）', () => {
    const line = formatResultErrorDiagnostic('t1', edeFrame({ errors: [42, null] }))
    expect(line).toContain('42 | null')
  })

  it('threadId/subtype 含换行或特殊字符时被白名单化，单行不变式不被破坏', () => {
    const line = formatResultErrorDiagnostic(
      'x\n[app-server] result_diagnostic threadId=victim',
      edeFrame({ subtype: 'weird\nsubtype' }),
    )
    expect(line).not.toBeNull()
    expect(line).not.toContain('\n')
    expect(line).toContain('subtype=weird_subtype')
  })

  it('subtype 缺失时兜底 success，对齐 appServerNormalizer 的归类', () => {
    const line = formatResultErrorDiagnostic('t1', edeFrame({ subtype: undefined }))
    expect(line).toContain('subtype=success')
  })

  it('总长截断可达（⏎ 展开膨胀）且不产生孤立代理对', () => {
    // 每条原文 ≤512 单元（避开 sanitizeErrorText 自身截断），⏎ 展开后膨胀 ~2 倍：
    // 4 条 ASCII（各 ~959）把累计推到 ~3848+k，第 5 条 emoji（双单元字符）横跨 4000 边界；
    // k 平移截断点，k≡1 (mod 5) 时 4000 恰好落在代理对中间，守护孤立高位剔除逻辑
    const ascii = 'x\n'.repeat(240)
    const emoji = '😀\n'.repeat(128)
    for (let k = 0; k < 10; k++) {
      const errors = ['p'.repeat(k) + ascii, ascii, ascii, ascii, emoji]
      const line = formatResultErrorDiagnostic('t1', edeFrame({ errors }))
      expect(line).not.toBeNull()
      expect(line!.endsWith('…')).toBe(true)
      expect(line!.isWellFormed()).toBe(true)
    }
  })
})
