import { describe, expect, test } from 'bun:test'
import { DEFAULT_PARSE_TIMEOUT_MS, resolveParseTimeoutMs } from '../parseTimeout.js'

describe('图片解析超时配置', () => {
  test('未设置时默认等待 180 秒', () => {
    expect(DEFAULT_PARSE_TIMEOUT_MS).toBe(180_000)
    expect(resolveParseTimeoutMs(undefined)).toBe(DEFAULT_PARSE_TIMEOUT_MS)
  })

  test.each(['1', '250', '180000', '3600000'])('正整数字符串 %s 按毫秒生效', value => {
    expect(resolveParseTimeoutMs(value)).toBe(Number(value))
  })

  test.each([
    '', ' ', '0', '-1', '1.5', '1e3', 'Infinity', 'NaN',
    '3600001', '9007199254740992', '1000ms', '0x10',
  ])('非法值 %s 回落默认值，不关闭超时', value => {
    expect(resolveParseTimeoutMs(value)).toBe(DEFAULT_PARSE_TIMEOUT_MS)
  })
})
