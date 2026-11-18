import { describe, expect, it } from 'bun:test'
import { StreamRepetitionTracker } from './repetitionGuard.js'

function firstHit(input: Record<string, unknown>, chunkSize = 256, name = 'Edit') {
  return firstHitRaw(JSON.stringify(input), chunkSize, name)
}

function firstHitRaw(text: string, chunkSize = 256, name = 'Edit', fileContent: string | undefined = JSON.parse(text).old_string) {
  const tracker = new StreamRepetitionTracker(() => fileContent)
  for (let end = Math.min(chunkSize, text.length); ; end = Math.min(end + chunkSize, text.length)) {
    const hit = tracker.check(0, text.slice(0, end), { blockType: 'tool_use', toolName: name })
    if (hit) return { end, hit }
    if (end === text.length) return null
  }
}

const runaway = 'void loop() {\n' + '                vTaskDelay(0);\n'.repeat(3000) + 'Delay'.repeat(12000)
const payload = { file_path: 'E:\\game2048\\game2048.ino', old_string: 'void loop() {}', new_string: runaway }

describe('Edit replacement repetition before tool execution', () => {
  it.each(['/\\\n* data fixture\n', '/\\\r\n* data fixture\n'])('preserves C line-spliced comment prefixes %s', prefix => {
    const input = { ...payload, file_path: '/fixture.c', old_string: 'placeholder', new_string: 'call();\n'.repeat(3000) }
    expect(firstHitRaw(JSON.stringify(input), 256, 'Edit', prefix + 'placeholder\n*/')).toBeNull()
  })

  it('preserves comment delimiters formed by C line splicing inside replacement', () => {
    expect(firstHit({ ...payload, file_path: '/fixture.c', new_string: '/\\\n*\n' + 'call();\n'.repeat(3000) + '*/' })).toBeNull()
  })

  it('does not interpret quotes in a JS regex as the start of a template', () => {
    const input = { ...payload, file_path: '/fixture.ts', old_string: 'placeholder', new_string: 'call();\n'.repeat(3000) }
    const source = 'const marker = /`/;\nconst fixture = `\nplaceholder\n`;'
    expect(() => new Function(source.replace('placeholder', input.new_string))).not.toThrow()
    expect(firstHitRaw(JSON.stringify(input), 256, 'Edit', source)).toBeNull()
    expect(firstHit({ ...input, new_string: source.replace('placeholder', input.new_string) })).toBeNull()
  })

  it.each([
    ['/*\n', '\n*/\nint main(void) { return 0; }'],
    ['const fixture = `\n', '\n`;'],
    ['const char* fixture = R"fixture(\n', '\n)fixture";'],
  ])('preserves replacement inside existing data context %s', (prefix, suffix) => {
    const text = JSON.stringify({ ...payload, old_string: 'placeholder', new_string: 'step();\n'.repeat(4096) })
    expect(firstHitRaw(text, 256, 'Edit', prefix + 'placeholder' + suffix)).toBeNull()
  })

  it('requires a known unique exact original range', () => {
    const text = JSON.stringify(payload)
    const tracker = new StreamRepetitionTracker()
    expect(tracker.check(0, text, { blockType: 'tool_use', toolName: 'Edit' })).toBeNull()
    expect(firstHitRaw(text, 256, 'Edit', 'unrelated content')).toBeNull()
    expect(firstHitRaw(text, 256, 'Edit', payload.old_string.repeat(2))).toBeNull()
    const throwing = new StreamRepetitionTracker(() => { throw new Error('unavailable') })
    expect(throwing.check(0, text, { blockType: 'tool_use', toolName: 'Edit' })).toBeNull()
  })

  it('allows empty old_string only for a known empty file', () => {
    const text = JSON.stringify({ ...payload, old_string: '' })
    expect(firstHitRaw(text, 256, 'Edit', '')).not.toBeNull()
    expect(firstHitRaw(text, 256, 'Edit', 'existing content')).toBeNull()
  })

  it('rechecks the known snapshot before aborting when it changed during streaming', () => {
    let reads = 0
    const tracker = new StreamRepetitionTracker(() => ++reads === 1 ? payload.old_string : undefined)
    expect(tracker.check(0, JSON.stringify(payload), { blockType: 'tool_use', toolName: 'Edit' })).toBeNull()
    expect(reads).toBe(2)
  })

  it('continues from code prefix and can close an existing comment inside replacement', () => {
    expect(firstHitRaw(JSON.stringify(payload), 256, 'Edit', '// header\n' + payload.old_string)).not.toBeNull()
    expect(firstHitRaw(JSON.stringify({ ...payload, new_string: '*/\n' + runaway }), 256, 'Edit', '/*\n' + payload.old_string + '\n*/')).not.toBeNull()
  })

  it.each([8, 256, 32768, 1000000])('finds the runaway replacement with reliable full context for %s-character chunks', chunk => {
    const hit = firstHit(payload, chunk)
    expect(hit).not.toBeNull()
    expect(hit!.hit.totalLen).toBeGreaterThanOrEqual(16384)
    if (chunk <= 256) expect(hit!.end).toBeLessThan(20000)
  })

  it('handles reordered fields and ignores nested/spoofed new_string keys', () => {
    expect(firstHit({ new_string: runaway, old_string: 'void loop() {}', file_path: '/a.ino' })).not.toBeNull()
    expect(firstHit({ file_path: '/a.ino', old_string: JSON.stringify({ new_string: runaway }), new_string: 'fixed' })).toBeNull()
    expect(firstHit({ file_path: '/a.ino', options: { new_string: runaway }, old_string: 'x', new_string: 'fixed' })).toBeNull()
  })

  it('preserves original content, copied repetitions and ordinary-sized replacements', () => {
    expect(firstHit({ ...payload, old_string: runaway, new_string: 'fixed' })).toBeNull()
    expect(firstHit({ ...payload, old_string: runaway, new_string: runaway + '\n// preserve original content' })).toBeNull()
    expect(firstHit({ ...payload, new_string: 'vTaskDelay(0);\n'.repeat(80) })).toBeNull()
  })

  it('compares existing content after JSON decoding, including Unicode escapes and indentation', () => {
    const original = 'vTaskDelay(0);\n'.repeat(1800)
    const encodedOld = JSON.stringify(original).replaceAll('v', '\\u0076')
    const text = '{"file_path":"/a.ino","old_string":' + encodedOld + ',"new_string":' + JSON.stringify(original) + '}'
    expect(firstHitRaw(text)).toBeNull()
    expect(firstHit({ ...payload, old_string: original, new_string: '    vTaskDelay(0);\n'.repeat(1800) })).toBeNull()
  })

  it('detects the same runaway with Unicode-escaped newlines', () => {
    const text = JSON.stringify(payload).replaceAll('\\n', '\\u000a')
    expect(firstHitRaw(text)).not.toBeNull()
  })

  it('detects the incident shape after a closed comment without reinterpreting literal escapes', () => {
    expect(firstHit({ ...payload, new_string: '/* compact + merge */\n' + runaway })).not.toBeNull()
    expect(firstHit({ ...payload, new_string: ('/* compact + merge */\n' + runaway).replaceAll('\n', '\\n') })).toBeNull()
  })

  it.each([
    'const char* fixture = R"fixture(\n' + 'vTaskDelay(0);\n'.repeat(3000) + ')fixture";',
    '/* expected output:\n' + 'vTaskDelay(0);\n'.repeat(3000) + '*/',
    'const fixture = `\n' + 'vTaskDelay(0);\n'.repeat(3000) + '`;',
  ])('preserves code-looking raw strings, templates and multiline comments', new_string => {
    expect(firstHit({ ...payload, file_path: '/fixture.cpp', new_string })).toBeNull()
  })

  it.each([
    ['csv', 'id,status\n' + '0,需要审核\n'.repeat(6000)],
    ['csv', 'name,value\n' + '"Smith, John",0\n'.repeat(4000)],
    ['json', JSON.stringify(Array(20000).fill(0))],
    ['b64', 'abcde'.repeat(12000)],
    ['c', 'const char* data="' + 'abcde'.repeat(12000) + '";'],
  ])('preserves large %s data', (extension, new_string) => {
    expect(firstHit({ ...payload, file_path: '/data.' + extension, new_string })).toBeNull()
  })

  it('does not guess unknown tool schemas or malformed Edit inputs', () => {
    expect(firstHit(payload, 256, 'mcp__files__Edit')).toBeNull()
    expect(firstHit({ ...payload, file_path: '/a.csv' })).toBeNull()
    expect(firstHit({ new_string: runaway })).toBeNull()
    for (const extension of ['jsx', 'tsx']) {
      expect(firstHit({ ...payload, file_path: '/fixture.' + extension,
        new_string: 'return <pre>\n' + 'vTaskDelay(0);\n'.repeat(1800) + '</pre>' })).toBeNull()
    }
  })
})
