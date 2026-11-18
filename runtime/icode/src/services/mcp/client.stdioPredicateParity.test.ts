import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import {
  UnsupportedExpression,
  lineOf,
  parseSource,
  isTrailingPropertyPath,
  subjectSplitsBranches,
  textOf,
  unwrapParens,
  walk,
} from '../../../../../test/shared/sourceScan.js'

/**
 * spec docs/specs/2026-08-13-process-lifecycle-orphan-leak-design.md K9 的防漂移 gate。
 *
 * `type` 在 MCP server schema 里是 optional（services/mcp/types.ts 的
 * `z.literal('stdio').optional()`），最常见的写法 {"command":"npx","args":[...]} 根本不带它。
 * 于是「是不是 stdio」这个判据在本文件里出现多次，一旦某处把缺省态判到「不是 stdio」那侧，
 * 那类 server 就会在该处被静默跳过 —— K9 的现场正是创建 transport 时认了缺省、终止时没认，
 * 导致最常见的配置写法跳过整套进程终止链。
 *
 * 这类漂移没有任何编译期或运行时拦截（两个分支都合法），只能靠静态断言钉住。
 *
 * ⚠️ 判据形态换过两轮，两轮都是被实测证伪后换的，别往回退：
 *
 * 第一版「逐行文本扫描」被三种构造骗过：①同行注释里出现 `!serverRef.type` 就豁免掉真缺陷
 * ②否定式 `type !== 'stdio'` 完全看不见 ③prettier 折行后正确实现反被判红。
 *
 * 第二版「正则剥注释 + 按括号取表达式」仍被骗过：①剥注释用的
 * `/\/\*[\s\S]*?\*\//` 会被行注释里的 `/project/*` 起一段假块注释，一路吃到下一个 `*​/`，
 * 真缺陷被藏住、正确代码被判红 ②把否定式收进扫描面却没给它留任何语义正确的写法 ——
 * 唯一能判绿的否定式拼法 `!== 'stdio' || !type` **恰好就是 K9 缺陷本身**，判据方向是反的
 * ③无外层括号的多行赋值式回落到按行取，第一版的老毛病原样复发。
 *
 * 现在这一版不再猜写法：解析成 AST，把条件表达式当谓词**符号求值** —— 直接问「type 缺省时
 * 这个条件成立吗」和「type='stdio' 时成立吗」，两者必须一致。等价写法（否定式、调换次序、
 * 多加子句、任意折行）自然得到同一答案，写法层面的花招全部失效。
 */

const here = dirname(fileURLToPath(import.meta.url))
const sourcePath = join(here, 'client.ts')
const source = parseSource(readFileSync(sourcePath, 'utf8'), sourcePath)

const SUBJECT = ['serverRef', 'type'] as const

/**
 * 已知且刻意豁免的裸判据。
 *
 * stdioCount 是 `tengu_mcp_server_connection_failed` 遥测事件的计数字段，不影响任何进程
 * 行为。它确实与同一个 logEvent 里的 `transportType: serverRef.type ?? 'stdio'` 口径不一致
 * （缺省 type 的 server 不被计入 stdioCount），属同根因散点，但修正它等于改遥测口径，
 * 需要先确认下游数据消费方，与本 spec 的进程泄漏主题无关，故留在此处显式记录而非顺手改。
 */
const EXEMPT_LINES_CONTAINING = ['stdioCount']

/** 把命中处往上撑到完整的布尔条件：`!`、`&&`、`||`、`??` 与括号都算同一个条件的一部分。 */
function fullCondition(node: ts.Node): ts.Expression {
  let current = node as ts.Expression
  for (;;) {
    const parent = current.parent
    if (parent === undefined) return current
    if (ts.isParenthesizedExpression(parent)) {
      current = parent
      continue
    }
    if (
      ts.isPrefixUnaryExpression(parent) &&
      parent.operator === ts.SyntaxKind.ExclamationToken
    ) {
      current = parent
      continue
    }
    // 三元也算同一个条件的一部分（2026-08-13 对抗式评审第三轮 F5）：
    // `type == null ? true : type === 'stdio'` 语义正确，只看比较那一半会误判成缺陷。
    if (ts.isConditionalExpression(parent)) {
      current = parent
      continue
    }
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        current = parent
        continue
      }
    }
    return current
  }
}

/** 找出所有把 serverRef.type 与 'stdio' 做相等比较的节点。 */
function stdioComparisons(root: ts.SourceFile): ts.BinaryExpression[] {
  const found: ts.BinaryExpression[] = []
  walk(root, node => {
    if (!ts.isBinaryExpression(node)) return
    const op = node.operatorToken.kind
    const isEquality =
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken
    if (!isEquality) return
    const sides = [unwrapParens(node.left), unwrapParens(node.right)]
    // 只收 serverRef.type 这一个主语；同文件里 c.type / config.type 是别的对象，另有归属。
    // 按**尾部**路径匹配，`this.serverRef.type` 也算（第三轮 F5：只认 Identifier 起头时，
    // 那种写法连比较都收集不到，漏判方向上比被替换的正则版还窄）。
    const mentionsSubject = sides.some(x => isTrailingPropertyPath(x, SUBJECT))
    const mentionsStdio = sides.some(x => ts.isStringLiteralLike(x) && x.text === 'stdio')
    if (!mentionsSubject || !mentionsStdio) return
    found.push(node)
  })
  return found
}

describe('stdio 判据一致性（K9 防漂移）', () => {
  // ⚠️ 承诺边界（2026-08-13 对抗式评审第四轮 A2，别把用例名读成比这更强的保证）：
  // 收集面只有「serverRef.type 与**字面量** 'stdio' 的相等比较」。以下形态**不在**扫描面内，
  // 它们同样能表达 K9 缺陷，要靠人工：
  //   switch (serverRef.type) { case 'stdio': … default: … }
  //   serverRef.type === STDIO_CONST（右侧不是字面量）
  //   STDIO_TYPES.includes(serverRef.type)（集合成员判断）
  //   经别名/解构：const ref = serverRef; ref.type === 'stdio'
  // 扩收集面要连带扩符号求值的表达式类型，收益不抵复杂度 —— 三轮实测下来，这类判据每加一层
  // 复杂度就多一次被证伪。这里选择把边界写清楚而不是继续加。
  it('每一处与字面量 stdio 的相等比较，都把「type 缺省」与「stdio」判到同一侧', () => {
    const offenders: string[] = []
    for (const comparison of stdioComparisons(source)) {
      const line = lineOf(source, comparison)
      const lineText = readFileSync(sourcePath, 'utf8').split('\n')[line - 1] ?? ''
      if (EXEMPT_LINES_CONTAINING.some(k => lineText.includes(k))) continue

      const condition = fullCondition(comparison)
      try {
        const split = subjectSplitsBranches(condition, SUBJECT, [undefined, 'stdio'])
        if (split !== null) {
          offenders.push(`${line}: ${split} → ${textOf(source, condition)}`)
        }
      } catch (e) {
        // fail-closed：看不懂的表达式一律报出来人工过一遍，不当成「没问题」。
        if (e instanceof UnsupportedExpression) {
          offenders.push(`${line}: 判据无法符号求值，需人工确认 → ${textOf(source, condition)}`)
          continue
        }
        throw e
      }
    }
    expect(offenders).toEqual([])
  })

  it('豁免名单本身不腐烂：名单里的条目必须真实存在', () => {
    const lines = readFileSync(sourcePath, 'utf8').split('\n')
    for (const key of EXEMPT_LINES_CONTAINING) {
      const found = stdioComparisons(source).some(c =>
        (lines[lineOf(source, c) - 1] ?? '').includes(key),
      )
      expect(found).toBe(true)
    }
  })

  /**
   * 「守卫的守卫」：判据自己被改坏时不会有任何东西变红，只能就地钉住它对各类构造的判定。
   *
   * 这些构造是两轮实测出来的 —— 每一条都真的骗过过某一版判据。
   */
  describe('判据本身对各类构造的判定（逐条都曾骗过某一版）', () => {
    const judge = (snippet: string): 'green' | 'red' => {
      const file = parseSource(snippet, 'scratch.ts')
      for (const comparison of stdioComparisons(file)) {
        const condition = fullCondition(comparison)
        try {
          if (subjectSplitsBranches(condition, SUBJECT, [undefined, 'stdio']) !== null) {
            return 'red'
          }
        } catch {
          return 'red'
        }
      }
      return 'green'
    }

    it.each([
      ["if (serverRef.type === 'stdio' || !serverRef.type) {}", 'green', '肯定式正确写法'],
      [
        "if (\n  serverRef.type === 'stdio' ||\n  !serverRef.type\n) {}",
        'green',
        '折行（第一版判红）',
      ],
      [
        "const ok =\n  serverRef.type === 'stdio' ||\n  !serverRef.type",
        'green',
        '无外层括号的多行赋值（第二版判红）',
      ],
      [
        "if (serverRef.type === 'stdio' || serverRef.type === undefined) {}",
        'green',
        '用 === undefined 表达缺省',
      ],
      [
        "if (!serverRef.type || serverRef.type === 'stdio') {}",
        'green',
        '次序调换',
      ],
      [
        "if (serverRef.type !== undefined && serverRef.type !== 'stdio') return",
        'green',
        '否定式正确写法（第二版判红，判据方向反了）',
      ],
      [
        "if (serverRef.type && serverRef.type !== 'stdio') return",
        'green',
        '否定式正确写法之二（第二版判红）',
      ],
      ["if (serverRef.type === 'stdio') {}", 'red', 'K9 缺陷原形'],
      [
        "if (serverRef.type === 'stdio') { // 无需再判 !serverRef.type\n}",
        'red',
        '同行注释冒充豁免（第一版判绿）',
      ],
      [
        "if (serverRef.type === 'stdio') { // 白名单 /project/* 下的 server\n}",
        'red',
        '路径 glob 起假块注释（第二版判绿）',
      ],
      ["if (serverRef.type !== 'stdio') return", 'red', '否定式等价缺陷（第一版判绿）'],
      [
        "if (serverRef.type !== 'stdio' || !serverRef.type) return",
        'red',
        '第二版下唯一能判绿的否定式拼法 —— 它本身就是 K9 缺陷',
      ],
      // 第三轮补的构造
      [
        "if ((serverRef.type === 'stdio' || !serverRef.type) && mode === 'pipe') {}",
        'green',
        '无关守卫写成等式（第三版判红，fail-closed 误报）',
      ],
      [
        "if ((serverRef.type === 'stdio' || !serverRef.type) && cfg.mode !== 'sse') {}",
        'green',
        '无关守卫写成属性等式（第三版判红）',
      ],
      [
        "const ok = serverRef.type == null ? true : serverRef.type === 'stdio'",
        'green',
        '三元表达的正确语义（第三版判红）',
      ],
      [
        "if (this.serverRef.type === 'stdio') {}",
        'red',
        'this. 前缀的真缺陷（第三版连比较都收集不到，判绿）',
      ],
      [
        "if ((serverRef.type === 'stdio' && enabled) || (!serverRef.type && allowImplicit)) {}",
        'red',
        '两个自由变量取值不同时缺省态分流（第三版共用一个 opaque，判绿）',
      ],
      // 第四轮补的构造
      [
        "if (enabled && strict && serverRef.type === 'stdio') {}",
        'red',
        '两个 && 守卫在前（第四版靠求值副作用收集自由变量，&& 短路漏收 strict，判绿）',
      ],
      [
        "if (enabled && serverRef.type === 'stdio') {}",
        'red',
        '单个 && 守卫在前，缺省态仍分流',
      ],
    ])('%s → %s（%s）', (snippet, expected) => {
      expect(judge(snippet as string)).toBe(expected)
    })
  })
})
