// Phase 2 四端 parity（内核端）：de-fork 后内核脱敏 = @loom/host-protocol 的 scrubSecrets /
// sanitizeErrorText。本测试读 **共享** fixtures/redact/cases.json 的 secretPatterns 组
// （与 TS/Kotlin/C# parity 测试同一份），确保内核端跑同一组用例、行为等价。
// fixture SSOT：packages/loom-host-protocol/fixtures/redact/cases.json
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scrubSecrets, sanitizeErrorText, scrubSecretTextFields, SECRET_TEXT_FIELD_PATHS } from '@loom/host-protocol'

interface RedactCase {
  input: string
  expected: string
}

// 从本测试文件（resources/icode/src/entrypoints/sdk/）回到 repo 根的 packages/ 下取共享 fixture。
const casesPath = join(
  import.meta.dir,
  '../../../../../packages/loom-host-protocol/fixtures/redact/cases.json',
)
const cases = JSON.parse(readFileSync(casesPath, 'utf8')) as { secretPatterns: RedactCase[] }

describe('kernel secret redaction parity (shared fixture)', () => {
  test('secretPatterns group is non-empty (fixture wired)', () => {
    expect(cases.secretPatterns.length).toBeGreaterThan(0)
  })

  for (const { input, expected } of cases.secretPatterns) {
    test(`scrubSecrets ${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      expect(scrubSecrets(input)).toBe(expected)
    })
  }

  test('scrubSecretTextFields covers every SSOT secret text path (kernel uses it)', () => {
    expect(SECRET_TEXT_FIELD_PATHS.length).toBeGreaterThan(0)
    for (const path of SECRET_TEXT_FIELD_PATHS) {
      const segs = path.split('.')
      const ev: Record<string, unknown> = { ts: 1, type: 'x', sessionId: 's' }
      if (segs.length === 1) ev[segs[0]] = 'Bearer abc123def456'
      else ev[segs[0]] = { [segs[1]]: 'Bearer abc123def456' }
      const out = scrubSecretTextFields(ev) as Record<string, any>
      const got = segs.length === 1 ? out[segs[0]] : out[segs[0]][segs[1]]
      expect(got).toBe('***')
    }
  })

  test('sanitizeErrorText scrubs + cleans control chars + truncates at 512', () => {
    expect(sanitizeErrorText('upstream Bearer secret-token failed')).toBe('upstream *** failed')
    // 控制字符替空格，但换行 \x0A 刻意保留（不在 [\x00-\x09\x0B-\x1F\x7F] 清理范围内）
    expect(sanitizeErrorText('a\tb\nc')).toBe('a b\nc')
    const long = 'x'.repeat(600)
    const out = sanitizeErrorText(long)
    expect(out.length).toBe(513)
    expect(out.endsWith('…')).toBe(true)
  })
})
