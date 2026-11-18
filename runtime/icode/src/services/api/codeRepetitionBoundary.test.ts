import { describe, expect, it } from 'bun:test'
import { CodeRepetitionBoundary } from './codeRepetitionBoundary.js'

describe('incremental code repetition boundaries', () => {
  it.each([
    ['/', '* data */', 9],
    ['/* data *', '/', 1],
    ['const x = R"mark', '(data)mark"', 11],
    ['const x = `data', '`', 1],
  ])('preserves delimiter state across the original prefix %s', (prefix, replacement, boundary) => {
    const parser = new CodeRepetitionBoundary(prefix)
    const text = replacement + '\ncall();\n'
    for (let end = 1; end < replacement.length; end++) {
      expect(parser.read(text, end).insideData).toBe(true)
    }
    expect(parser.read(text)).toEqual({ start: boundary, insideData: false })
  })

  it('allows code after a closed leading block comment without resetting on code lines', () => {
    const prefix = '/* generated loop */'
    const input = prefix + '\ncall();\n'.repeat(100)
    expect(new CodeRepetitionBoundary().read(input)).toEqual({ start: prefix.length, insideData: false })
  })

  it.each([
    ['"data \\" inside"', '"data \\" inside"'.length],
    ["'data \\' inside'", "'data \\' inside'".length],
    ['`data \\` inside`', '`data \\` inside`'.length],
    ['/* data * still data */', '/* data * still data */'.length],
    ['// data\n', '// data\n'.length],
    ['R"marker(data " // /*\ncall();\n)marker"', 'R"marker(data " // /*\ncall();\n)marker"'.length],
  ])('protects %s across every chunk boundary', (prefix, boundary) => {
    const input = prefix + 'call();\ncall();\n'
    const parser = new CodeRepetitionBoundary()
    for (let end = 1; end < prefix.length; end++) {
      expect(parser.read(input, end).insideData).toBe(true)
    }
    expect(parser.read(input)).toEqual({ start: boundary, insideData: false })
  })

  it('does not inspect source beyond the requested end', () => {
    const input = '/* data */\ncall();'
    const parser = new CodeRepetitionBoundary()
    expect(parser.read(input, 7).insideData).toBe(true)
    expect(parser.read(input)).toEqual({ start: 10, insideData: false })
  })

  it('keeps backslash-continued line comments opaque until an unescaped newline', () => {
    const prefix = '// continuation \\\ncall();\\\r\ncall();\n'
    const parser = new CodeRepetitionBoundary()
    for (let end = 1; end < prefix.length; end++) {
      expect(parser.read(prefix, end).insideData).toBe(true)
    }
    expect(parser.read(prefix + 'realCode();')).toEqual({ start: prefix.length, insideData: false })
  })

  it('keeps nested or unfinished template interpolations conservatively opaque', () => {
    const input = '`outer ${`inner ${value}`} tail`\ncall();'
    expect(new CodeRepetitionBoundary().read(input).insideData).toBe(true)
  })

  it('handles identifiers and ordinary raw-string-like identifiers as code', () => {
    const input = 'int Ratio = total;\nrun();\n'
    expect(new CodeRepetitionBoundary().read(input)).toEqual({ start: 0, insideData: false })
  })

  it.each(['int ratio = total / count;\n', 'const marker = /`/;\n', '/\\\n* data\n'])('skips ambiguous language syntax %s', input => {
    expect(new CodeRepetitionBoundary().read(input).insideData).toBe(true)
  })

  it('resets on shortening and leaves repeated reads unchanged', () => {
    const parser = new CodeRepetitionBoundary()
    parser.read('/* unfinished comment')
    expect(parser.read('run();')).toEqual({ start: 0, insideData: false })
    expect(parser.read('run();')).toEqual({ start: 0, insideData: false })
  })
})
