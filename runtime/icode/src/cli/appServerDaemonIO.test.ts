import { describe, it, expect } from 'bun:test'
import { PassThrough, Writable } from 'node:stream'
import { createStdioDaemonIO } from './appServerDaemonIO.js'
import type { DaemonRequest, DaemonOutbound } from './appServerDaemon.js'

/**
 * Phase 2c 子片 5.1 守护：生产 DaemonIO（stdin 行分隔 JSON → DaemonRequest，stdout 串行 NDJSON ← DaemonOutbound）。
 * 用内存流桩独立单测传输层，不碰真实 process.stdin/stdout。
 */

/** 收集写入的 stdout 行（去掉结尾换行）。 */
function collectingStdout(): { stream: Writable; lines: () => string[] } {
  const chunks: string[] = []
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString())
      cb()
    },
  })
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((l) => l.length > 0),
  }
}

/** 把若干 stdin chunk 推进 PassThrough 后 end，返回 read() 收齐的全部请求。 */
async function readAll(chunks: string[]): Promise<DaemonRequest[]> {
  const stdin = new PassThrough()
  const out = collectingStdout()
  const io = createStdioDaemonIO(stdin, out.stream)
  const collected: DaemonRequest[] = []
  const pump = (async () => {
    for await (const req of io.read()) collected.push(req)
  })()
  for (const c of chunks) stdin.write(c)
  stdin.end()
  await pump
  return collected
}

describe('createStdioDaemonIO (Phase 2c)', () => {
  it('read：完整行逐条解析为 DaemonRequest', async () => {
    const reqs = await readAll([
      '{"id":1,"method":"initialize","params":{}}\n',
      '{"id":2,"method":"thread/start","params":{"cwd":"/r"}}\n',
    ])
    expect(reqs).toEqual([
      { id: 1, method: 'initialize', params: {} },
      { id: 2, method: 'thread/start', params: { cwd: '/r' } },
    ])
  })

  it('read：单行跨多个 chunk（半行缓冲）正确拼接', async () => {
    const reqs = await readAll(['{"id":7,"meth', 'od":"turn/send","par', 'ams":{"text":"hi"}}\n'])
    expect(reqs).toEqual([{ id: 7, method: 'turn/send', params: { text: 'hi' } }])
  })

  it('read：一个 chunk 含多行', async () => {
    const reqs = await readAll(['{"id":1,"method":"a"}\n{"id":2,"method":"b"}\n'])
    expect(reqs.map((r) => r.method)).toEqual(['a', 'b'])
  })

  it('read：EOF 时无结尾换行的尾行仍被 flush', async () => {
    const reqs = await readAll(['{"id":9,"method":"initialize"}'])
    expect(reqs).toEqual([{ id: 9, method: 'initialize' }])
  })

  it('read：空行与畸形 JSON 行被跳过不抛错', async () => {
    const reqs = await readAll([
      '\n',
      '   \n',
      'not json at all\n',
      '{"id":3,"method":"thread/list"}\n',
      '{bad json\n',
    ])
    expect(reqs).toEqual([{ id: 3, method: 'thread/list' }])
  })

  it('write：DaemonOutbound 序列化为单行 NDJSON', async () => {
    const stdin = new PassThrough()
    const out = collectingStdout()
    const io = createStdioDaemonIO(stdin, out.stream)
    const result: DaemonOutbound = { id: 1, result: { ok: true } }
    const event: DaemonOutbound = { method: 'event', params: { threadId: 't1', event: { type: 'assistant_text', text: 'hi' } } }
    io.write(result)
    io.write(event)
    stdin.end()
    const lines = out.lines()
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!)).toEqual({ id: 1, result: { ok: true } })
    expect(JSON.parse(lines[1]!)).toEqual({ method: 'event', params: { threadId: 't1', event: { type: 'assistant_text', text: 'hi' } } })
  })

  it('write：每条消息恰好一行（行边界不交错）', async () => {
    const stdin = new PassThrough()
    const out = collectingStdout()
    const io = createStdioDaemonIO(stdin, out.stream)
    for (let i = 0; i < 5; i++) io.write({ id: i, result: { n: i } })
    stdin.end()
    const lines = out.lines()
    expect(lines).toHaveLength(5)
    expect(lines.map((l) => JSON.parse(l).id)).toEqual([0, 1, 2, 3, 4])
  })
})
