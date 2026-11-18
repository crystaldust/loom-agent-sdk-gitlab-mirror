import { describe, expect, it } from 'bun:test'
import { ToolInputStringTracker } from './toolInputStringTracker.js'

describe('incremental top-level tool input strings', () => {
  it('decodes equivalent JSON escape forms without requiring a completed value', () => {
    const tracker = new ToolInputStringTracker()
    const prefix = '{"new_string":"'
    const input = prefix + 'line\\nline\\u000aline\\r\\t\\b\\f\\/\\\\\\"'
    expect(tracker.readDecoded(input, 'new_string')).toBe('line\nline\nline\r\t\b\f/\\"')
    expect(tracker.readDecoded(input + '"}', 'new_string')).toBe('line\nline\nline\r\t\b\f/\\"')
    expect(tracker.readDecoded(input + '"}', 'missing')).toBeUndefined()
  })

  it('defers incomplete escapes and preserves UTF16 surrogate pairs across deltas', () => {
    const tracker = new ToolInputStringTracker()
    let input = '{"new_string":"a'
    expect(tracker.readDecoded(input, 'new_string')).toBe('a')
    for (const chunk of ['\\', 'u', 'd', '8', '3']) {
      input += chunk
      expect(tracker.readDecoded(input, 'new_string')).toBe('a')
    }
    input += 'd'
    expect(tracker.readDecoded(input, 'new_string')).toBe('a\ud83d')
    for (const chunk of ['\\', 'u', 'd', 'e', '0']) {
      input += chunk
      expect(tracker.readDecoded(input, 'new_string')).toBe('a\ud83d')
    }
    input += '0\\'
    expect(tracker.readDecoded(input, 'new_string')).toBe('a😀')
    input += 'nend"}'
    expect(tracker.readDecoded(input, 'new_string')).toBe('a😀\nend')
  })

  it('keeps decoded caches independent and invalidates them on errors and shortening', () => {
    const tracker = new ToolInputStringTracker()
    const input = '{"old_string":"old","new_string":"new"}'
    expect(tracker.readDecoded(input, 'old_string')).toBe('old')
    expect(tracker.readDecoded(input, 'new_string')).toBe('new')
    expect(tracker.readDecoded(input, 'new_string')).toBe('new')
    expect(tracker.readDecoded(input + '!', 'new_string')).toBeUndefined()
    expect(tracker.readDecoded('{"new_string":""}', 'new_string')).toBe('')
  })

  it('tracks a complete object in any field order and exposes raw string contents', () => {
    const input = JSON.stringify({ new_string: 'hello\n世界', file_path: '/tmp/a.ts', old_string: 'old' })
    const ranges = new ToolInputStringTracker().read(input)
    expect([...ranges.keys()]).toEqual(['new_string', 'file_path', 'old_string'])
    for (const [key, range] of ranges) {
      expect(JSON.parse('"' + input.slice(range.start, range.end) + '"')).toBe(JSON.parse(input)[key])
      expect(range.complete).toBe(true)
    }
  })

  it('keeps an unfinished value visible across split escapes and unicode escapes', () => {
    const tracker = new ToolInputStringTracker()
    const prefix = '{"new_string":"'
    let input = prefix
    for (const chunk of ['hello', '\\', '"', '\\u', '0', '0', '4', '1', '\\', '\\', 'tail']) {
      input += chunk
      const range = tracker.read(input).get('new_string')!
      expect(range).toEqual({ start: prefix.length, end: input.length, complete: false })
    }
    input += '"}'
    const range = tracker.read(input).get('new_string')!
    expect(range.complete).toBe(true)
    expect(JSON.parse('"' + input.slice(range.start, range.end) + '"')).toBe('hello"A\\tail')
  })

  it('does not confuse nested fields or field text inside old_string with top-level values', () => {
    const input = JSON.stringify({
      metadata: [{ new_string: 'nested' }, ['{', '}']],
      old_string: 'original "new_string":"not a field"',
      new_string: 'actual',
    })
    const tracker = new ToolInputStringTracker()
    for (let end = 1; end <= input.length; end++) tracker.read(input.slice(0, end))
    const ranges = tracker.read(input)
    expect([...ranges.keys()]).toEqual(['old_string', 'new_string'])
    const range = ranges.get('new_string')!
    expect(input.slice(range.start, range.end)).toBe('actual')
  })

  it('skips unknown nonstring values without hiding later strings', () => {
    const input = '{"n":-1.2e+3,"bool":true,"nil":null,"a":[],"o":{},"new_string":"ok"}'
    expect([...new ToolInputStringTracker().read(input).keys()]).toEqual(['new_string'])
  })

  it('decodes escaped key names, handles whitespace, and leaves repeated reads unchanged', () => {
    const input = ' \n{ "new_\\u0073tring" : "ok" }\t'
    const tracker = new ToolInputStringTracker()
    const ranges = tracker.read(input)
    expect(ranges.get('new_string')?.complete).toBe(true)
    expect(tracker.read(input)).toBe(ranges)
  })

  it('starts fresh if the accumulated input becomes shorter', () => {
    const tracker = new ToolInputStringTracker()
    tracker.read('{"old_string":"previous text"}')
    expect([...tracker.read('{"new_string":"x"}').keys()]).toEqual(['new_string'])
    tracker.read('[' + ' '.repeat(100))
    expect([...tracker.read('{"new_string":"x"}').keys()]).toEqual(['new_string'])
  })

  it('returns the same fields for every delta boundary across JSON value types', () => {
    const value = {
      prefix: { nested: [false, null, -1.25e20, { '"': 'escaped\\' }] },
      old_string: '\u0000\t\r\n"\\末尾',
      empty: '',
      new_string: 'repeat "new_string": "fake" '.repeat(20),
      suffix: [true, {}, []],
    }
    const input = JSON.stringify(value)
    for (let split = 0; split <= input.length; split++) {
      const tracker = new ToolInputStringTracker()
      tracker.read(input.slice(0, split))
      for (const key of ['old_string', 'empty', 'new_string']) {
        tracker.readDecoded(input.slice(0, split), key)
      }
      const ranges = tracker.read(input)
      expect([...ranges.keys()]).toEqual(['old_string', 'empty', 'new_string'])
      for (const key of ['old_string', 'empty', 'new_string'] as const) {
        const range = ranges.get(key)!
        expect(range.complete).toBe(true)
        expect(JSON.parse('"' + input.slice(range.start, range.end) + '"')).toBe(value[key])
        expect(tracker.readDecoded(input, key)).toBe(value[key])
      }
    }
  })

  it.each([
    '[]', '{"new_string":"ok",}', '{"a":[1,],"new_string":"ok"}',
    '{"new_string":"bad\\q"}', '{"new_string":"bad\\u00xy"}',
    '{"new_string":"bad\ntext"}', '{"a":tru,"new_string":"ok"}',
    '{"a":01,"new_string":"ok"}', '{"new_string":"ok"} trailing',
    '{"new_string":"one","new_string":"two"}', '{"new_string":"ok" "other":"bad"}',
  ])('fails open without ranges or exceptions for malformed input: %s', input => {
    expect(new ToolInputStringTracker().read(input).size).toBe(0)
  })
})
