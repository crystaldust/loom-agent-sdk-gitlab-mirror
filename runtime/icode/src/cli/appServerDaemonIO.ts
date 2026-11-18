import type { Readable, Writable } from 'node:stream'
import { ndjsonSafeStringify } from './ndjsonSafeStringify.js'
import type { DaemonIO, DaemonRequest, DaemonOutbound } from './appServerDaemon.js'
import { JsonRpcRequestSchema } from '../../../../src/protocol/v1.js'

/**
 * Phase 6 / Phase 2c 子片 5.1：生产 DaemonIO —— 把 app-server 控制面接到真实 stdin/stdout 的 NDJSON 传输。
 *
 * 设计：docs/specs/2026-06-19-phase6-phase2-kernel-daemon-spec.md §3 + docs/plans/2026-06-19-phase6-2c-turnrunner-build-plan.md §5（5.1）。
 *
 * - read()：stdin 缓冲按 '\n' 行切（与 structuredIO.read 同款单写者解析），逐行 JSON.parse → DaemonRequest。
 *   畸形行（非对象 / JSON 解析失败 / 空行）跳过不抛错——stdout 是协议流，诊断写 stderr（不污染协议）。
 *   stdin EOF 时 flush 无结尾换行的尾行。
 * - write()：单条 DaemonOutbound 经 ndjsonSafeStringify（与 legacy structuredIO.write 同款安全序列化）+ '\n'
 *   一次性写出。每次 write 是一个完整行的原子 stdout.write，控制面并发 turn 事件循环之间行边界不交错。
 *
 * 类型用 import type（运行时擦除）避免与 appServerDaemon.ts 形成模块循环。
 */
export function createStdioDaemonIO(
  stdin: Readable = process.stdin,
  stdout: Writable = process.stdout,
): DaemonIO {
  return {
    async *read(): AsyncIterable<DaemonRequest> {
      let buf = ''
      // utf8 编码 + StringDecoder：跨 chunk 的多字节字符由流层正确拼接，避免手工 Buffer 拼接的截断坑。
      stdin.setEncoding('utf8')
      for await (const chunk of stdin) {
        buf += chunk as string
        for (;;) {
          const nl = buf.indexOf('\n')
          if (nl === -1) break
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const req = parseRequestLine(line)
          if (req !== undefined) yield req
        }
      }
      // EOF：flush 残留（无结尾换行）的尾行。
      const tail = parseRequestLine(buf)
      if (tail !== undefined) yield tail
    },

    write(message: DaemonOutbound): void {
      stdout.write(ndjsonSafeStringify(message) + '\n')
    },
  }
}

/** 解析一行为 DaemonRequest；空行/畸形/非对象返回 undefined（跳过，不崩 daemon）。 */
function parseRequestLine(line: string): DaemonRequest | undefined {
  const trimmed = line.trim()
  if (trimmed.length === 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    if (process.env.LOOM_DIRECT_PROVIDER === '1') throw new Error('Malformed direct-provider JSON frame')
    // 协议流必须保持纯净：畸形行的诊断走 stderr，不进 stdout。
    process.stderr.write('[app-server] dropped malformed stdin line\n')
    return undefined
  }
  if (process.env.LOOM_DIRECT_PROVIDER === '1') {
    const envelope = JsonRpcRequestSchema.safeParse(parsed)
    if (!envelope.success) throw new Error('Invalid direct-provider request envelope')
    return envelope.data as DaemonRequest
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  return parsed as DaemonRequest
}
