import { describe, expect, it } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 守护（spec 2026-07-28-stream-timeout-server-alignment §5.3）：
 * 所有 `messages.create(` 调用点必须显式带 `stream: true` 或 `stream: false`。
 *
 * 为什么：Anthropic API 语义下缺省 stream = 非流式，但 fail-open 网关
 * （adeworker `payload.get("stream", True)`）会把缺省当流式处理并返回 SSE，
 * SDK 对非 JSON content-type 静默返回字符串（见 .claude/rules/icode-kernel.md
 * 「非 JSON content-type 会静默返回字符串」节）——错误全链隐身。请求侧显式化
 * 与响应侧 nonStreamingSseFallback 构成双向防御。
 *
 * 新增 create 调用点若命中本测试：给参数对象加显式 `stream: false`（或流式加
 * `stream: true`），不要扩大 skip 名单。
 */

const SRC_ROOT = join(import.meta.dir, '..', '..')

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      collectSourceFiles(p, out)
    } else if (
      /\.(ts|tsx)$/.test(name) &&
      !/\.test\.(ts|tsx)$/.test(name) &&
      !name.endsWith('.d.ts')
    ) {
      out.push(p)
    }
  }
  return out
}

function isCommentLine(line: string): boolean {
  const t = line.trim()
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
}

// 跨行写法（`.messages\n  .create(`）也要抓到——主流式调用点就是这么写的
const CREATE_CALL = /\.messages\s*\.\s*create\(/g

function findCallSites(content: string): number[] {
  const offsets: number[] = []
  for (const m of content.matchAll(CREATE_CALL)) {
    const lineStart = content.lastIndexOf('\n', m.index) + 1
    const line = content.slice(lineStart, content.indexOf('\n', m.index!))
    if (isCommentLine(line)) continue
    offsets.push(m.index!)
  }
  return offsets
}

/** 窗口内剥掉注释行再匹配：各散点的说明注释里含「stream:false」字面量，不剥会让
 *  守护被注释自满足——删掉真属性、留下注释时测试仍绿（review 2026-07-28 实验
 *  CONFIRMED：删 sideQuery 的 stream:false 属性守护不红）。 */
function stripCommentLines(window: string): string {
  return window
    .split('\n')
    .filter(line => !isCommentLine(line))
    .join('\n')
}

describe('messages.create 调用点显式 stream 语义', () => {
  it('every messages.create( call site declares stream: true|false explicitly', () => {
    const offenders: string[] = []
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const content = readFileSync(file, 'utf-8')
      for (const offset of findCallSites(content)) {
        // create 参数对象通常在 2500 字符内出现 stream 字面量（当前最大散点 ~700 字符）
        const window = stripCommentLines(content.slice(offset, offset + 2_500))
        if (!/\bstream:\s*(true|false)\b/.test(window)) {
          const lineNo = content.slice(0, offset).split('\n').length
          offenders.push(`${file.replace(SRC_ROOT, 'src')}:${lineNo}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('guard is not comment-satisfiable: property deleted + comment kept must flag', () => {
    // 自防回归：构造「注释在、属性没了」的样本，守护必须报 offender
    const sample = [
      'const r = await client.beta.messages.create(',
      '  {',
      '    model,',
      '    // LOOM PATCH：显式 stream:false，防 fail-open 网关按流式处理',
      '    max_tokens: 1,',
      '  },',
      ')',
    ].join('\n')
    const window = stripCommentLines(sample)
    expect(/\bstream:\s*(true|false)\b/.test(window)).toBe(false)
  })

  it('sanity: the scan actually sees the known call sites (guard is not vacuous)', () => {
    // 扫描器失效（路径漂移 / 规则改写）时本断言先红，防守护静默变空转。
    // 已知散点：sideQuery / tokenEstimation / claude.ts verify_api_key /
    // claude.ts 非流式回落 / claude.ts 主流式（跨行写法）= 5 处
    let hits = 0
    for (const file of collectSourceFiles(SRC_ROOT)) {
      hits += findCallSites(readFileSync(file, 'utf-8')).length
    }
    expect(hits).toBeGreaterThanOrEqual(5)
  })
})
