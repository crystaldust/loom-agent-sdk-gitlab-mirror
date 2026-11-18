import { describe, expect, it } from 'bun:test'
import { getDefaultFileReadingLimits } from '../tools/FileReadTool/limits.js'
import { previewCharBudget } from './toolResultStorage.js'
import { buildOffloadedUserInputContent } from './userInputOffload.js'

describe('previewCharBudget 按前缀实际字节宽度算', () => {
  // 全文平均字节宽度与「前缀有多宽」是正交属性，混合宽度内容下差 3 倍。
  // 纯 ASCII / 纯中文两种算法结果一致，所以单一宽度的用例发现不了这个偏差。
  it('ASCII 前缀 + 中文正文：预算按 ASCII 前缀算，不被正文压窄', () => {
    const asciiHeadCjkTail = 'a'.repeat(3_000) + '中'.repeat(100_000)
    // 前 2000 字节全是 ASCII → 预算应接近 2000 字符；按全文平均算只有约 680
    expect(previewCharBudget(asciiHeadCjkTail)).toBeGreaterThan(1_500)
  })

  it('中文前缀 + ASCII 正文：预算按中文前缀算，不被正文放宽', () => {
    const cjkHeadAsciiTail = '中'.repeat(3_000) + 'a'.repeat(300_000)
    // 前 2000 字节是 3 字节/字的中文 → 预算应接近 667 字符；按全文平均算约 5,880
    expect(previewCharBudget(cjkHeadAsciiTail)).toBeLessThan(1_000)
  })

  it('纯 ASCII 与纯中文仍与设计意图一致', () => {
    expect(previewCharBudget('a'.repeat(200_000))).toBe(2_000)
    expect(previewCharBudget('中'.repeat(60_000))).toBe(666)
  })

  // 切点必须落在 code point 边界上。纯 emoji（对齐的）测不出问题——前一版逐 code
  // unit 累加 + 在溢出点打补丁的实现，只在**溢出恰好落在低位代理**时才切出半个代理，
  // 需要用 ASCII 填充把星形字符推到预算边界的每一种对齐上才能命中。
  it('不切在代理对中间——穷举星形字符跨越预算边界的每一种对齐', () => {
    for (let pad = 1_994; pad <= 2_002; pad++) {
      const content = 'a'.repeat(pad) + '😀'.repeat(6_000)
      const budget = previewCharBudget(content)
      const preview = content.slice(0, budget)
      const last = preview.charCodeAt(preview.length - 1)
      expect({
        pad,
        loneHighSurrogate: last >= 0xd800 && last <= 0xdbff,
      }).toEqual({ pad, loneHighSurrogate: false })
      // UTF-8 往返不得产生替换字符
      expect(Buffer.from(preview, 'utf8').toString('utf8')).toBe(preview)
    }
  })

  it('永不超出字节预算', () => {
    for (const content of [
      'a'.repeat(5_000),
      '中'.repeat(5_000),
      '😀'.repeat(5_000),
      'a'.repeat(1_999) + '中'.repeat(5_000),
    ]) {
      const preview = content.slice(0, previewCharBudget(content))
      expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(2_000)
    }
  })
})

describe('buildOffloadedUserInputContent', () => {
  const long = 'HEAD-MARKER\n' + 'x'.repeat(60_000) + '\nTAIL-MARKER'

  it('keeps the head preview so intent is not lost', () => {
    expect(buildOffloadedUserInputContent(long, '/tmp/a.txt')).toContain('HEAD-MARKER')
  })

  it('drops the tail from the inline body', () => {
    expect(buildOffloadedUserInputContent(long, '/tmp/a.txt')).not.toContain('TAIL-MARKER')
  })

  it('states the filepath', () => {
    expect(buildOffloadedUserInputContent(long, '/tmp/a.txt')).toContain('/tmp/a.txt')
  })

  it('tells the model the preview is partial and it must read the file', () => {
    const out = buildOffloadedUserInputContent(long, '/tmp/a.txt')
    expect(out).toContain('only the beginning')
    expect(out).toContain('before answering')
  })

  it('wraps the reference in the persisted-output tag', () => {
    const out = buildOffloadedUserInputContent(long, '/tmp/a.txt')
    expect(out).toContain('<persisted-output>')
    expect(out).toContain('</persisted-output>')
  })

  // FileReadTool 按行切片且无字符级截断，单行过不了 token 闸时任何 offset/limit 都
  // 取不回来（offset 指到它抛 MaxFileReadTokenExceededError，越过它返回空）。此时
  // 照发「用 offset/limit 分页」会让模型反复重试到 maxTurns——它每次拿到的报错文案
  // 恰恰又建议 offset/limit。
  describe('when the content has a line too long for the Read tool', () => {
    const singleLine = 'HEAD-MARKER' + 'z'.repeat(150_000)

    it('warns that Read cannot return it and tells the model not to retry', () => {
      const out = buildOffloadedUserInputContent(singleLine, '/tmp/a.txt')
      expect(out).toContain('Do not retry Read with different')
      expect(out).not.toContain('use offset and limit to page through it')
    })

    // 路径必须单引号包起来：这是超长单行内容唯一的恢复路径，路径含空格
    // （macOS 的 ~/Library/Application Support）不加引号会被 shell 拆成两个参数。
    it('gives a Bash byte-range fallback with a shell-quoted path', () => {
      const out = buildOffloadedUserInputContent(singleLine, '/tmp/a.txt')
      expect(out).toContain("head -c 40000 '/tmp/a.txt'")
      expect(out).toContain("tail -c +40001 '/tmp/a.txt'")
    })

    it('quotes a path containing spaces so the shell does not split it', () => {
      const out = buildOffloadedUserInputContent(
        singleLine,
        '/Users/me/Library/Application Support/loom/x.txt',
      )
      expect(out).toContain(
        "head -c 40000 '/Users/me/Library/Application Support/loom/x.txt'",
      )
    })

    // Windows 的 C:\Users\... 在 Git Bash（内核 spawn 的实际 shell 形态）里不可用
    it('converts a Windows path to the posix form Git Bash accepts', () => {
      const out = buildOffloadedUserInputContent(
        singleLine,
        'C:\\Users\\me\\.loom\\x.txt',
      )
      expect(out).toContain("head -c 40000 '/c/Users/me/.loom/x.txt'")
      // 只有 Bash 命令需要 posix 形式；「saved to」那行仍给原生路径——Read 与其他
      // 工具在 Windows 上收的就是 C:\ 形式，一并转掉反而是错的
      expect(out).toContain('saved to C:\\Users\\me\\.loom\\x.txt')
    })

    it('still requires the model to state how much it read', () => {
      const out = buildOffloadedUserInputContent(singleLine, '/tmp/a.txt')
      expect(out).toContain('explicitly state what portion of the file you have read')
      expect(out).toContain('only the beginning')
    })

    // 判据是「最长的那一行」，不是「整段有多长」：200,000 字符但每行 80 字符的
    // 内容 Read 分页完全读得回来，误报会把模型推到没必要的 Bash 路径上。
    it('does not warn when the content is long but line-wrapped', () => {
      const wrapped = ('w'.repeat(80) + '\n').repeat(2_500) // 202,500 chars
      const out = buildOffloadedUserInputContent(wrapped, '/tmp/a.txt')
      expect(out).toContain('use offset and limit to page through it')
      expect(out).not.toContain('Do not retry Read')
    })

    // 最长行在末尾且不带结尾换行——按 '\n' 循环切的实现最容易在这里漏掉尾行。
    it('detects the longest line when it is the unterminated last line', () => {
      const tailLongest = 'short\n' + 'q'.repeat(150_000)
      const out = buildOffloadedUserInputContent(tailLongest, '/tmp/a.txt')
      expect(out).toContain('Do not retry Read with different')
    })

    // CRLF 的 \r 不属于 readFileInRangeFast 读出来的行内容，算进去会让判据比真实
    // 边界宽一格。**输入必须恰好卡在边界上**：行内容 100,001 字符时真实 Read 成功
    // （Math.round(100001/4) = 25000，不大于 25000），带上 \r 变 100,002 就翻成拒。
    // 前一版这条用例用的是两行各 60,000 字符——离边界差 40,000，删掉 \r 剥离逻辑
    // 照样绿，是空跑的。
    it('does not count the CR of a CRLF line ending', () => {
      const crlf = 'a'.repeat(100_001) + '\r\n' + 'b'
      const out = buildOffloadedUserInputContent(crlf, '/tmp/a.txt')
      expect(out).toContain('use offset and limit to page through it')
      expect(out).not.toContain('Do not retry Read')
    })

    // readFileInRangeFast 读出来的内容不含文件开头的 BOM，判据也不能算它。
    // 实测：不剥 BOM 时判据说「Read 取不回来」，而真实 Read 成功返回 100,001 字符。
    it('does not count a leading BOM', () => {
      const bom = '﻿' + 'a'.repeat(100_001)
      const out = buildOffloadedUserInputContent(bom, '/tmp/a.txt')
      expect(out).toContain('use offset and limit to page through it')
      expect(out).not.toContain('Do not retry Read')
    })

    // 与上面两条对位的反向边界：真的过了闸就必须报 Bash 兜底，
    // 免得「剥这剥那」把判据整体往宽了推。
    it('still warns one char past the real boundary', () => {
      const out = buildOffloadedUserInputContent('a'.repeat(100_002), '/tmp/a.txt')
      expect(out).toContain('Do not retry Read')
    })
  })

  // 判据必须跟着 FileReadTool 的**生效**上限走，而不是它的硬编码兜底默认值。
  // env LOOM_FILE_READ_MAX_OUTPUT_TOKENS（只校验 > 0，可以调低）与
  // GrowthBook 都能把 maxTokens 压下来；锁死在 DEFAULT_MAX_OUTPUT_TOKENS 的实现会在
  // 调低后继续说「用 offset/limit 分页」，而 Read 实际每次都拒 —— 正是这个分支要
  // 消灭的重试循环，只是换了个阈值。
  describe('when the effective Read token limit is lowered', () => {
    it('warns about Bash byte ranges for a line the lowered limit rejects', () => {
      const before = process.env.LOOM_FILE_READ_MAX_OUTPUT_TOKENS
      process.env.LOOM_FILE_READ_MAX_OUTPUT_TOKENS = '5000'
      // getDefaultFileReadingLimits 是 memoize 的（生产上 env 在进程启动前就定了，
      // 所以这不是缺陷——反而保证了本文件与 FileReadTool 拿到的是同一个值）。
      // 测试里要让新 env 生效必须清缓存。
      getDefaultFileReadingLimits.cache.clear?.()
      try {
        expect(getDefaultFileReadingLimits().maxTokens).toBe(5_000)
        // 20,000 字符 → Math.round(20000/4) = 5000，不大于 5000，仍可读
        expect(
          buildOffloadedUserInputContent('m'.repeat(20_000), '/tmp/a.txt'),
        ).toContain('use offset and limit to page through it')
        // 60,000 字符 → 15,000 > 5,000，Read 必拒；默认档下它远低于 100,000，
        // 旧实现在这里会给出错误指引
        expect(
          buildOffloadedUserInputContent('m'.repeat(60_000), '/tmp/a.txt'),
        ).toContain('Do not retry Read with different')
      } finally {
        if (before === undefined) {
          delete process.env.LOOM_FILE_READ_MAX_OUTPUT_TOKENS
        } else {
          process.env.LOOM_FILE_READ_MAX_OUTPUT_TOKENS = before
        }
        getDefaultFileReadingLimits.cache.clear?.()
      }
    })
  })

  describe('when the content already fits entirely within the preview window', () => {
    // 相对阈值判定路径不看内容绝对大小,短内容也可能被 offload。generatePreview
    // 此时返回 hasMore: false——预览即全文,不该再声称"这只是开头"。
    const short = 'SHORT-CONTENT-MARKER'

    it('does not claim the preview is partial', () => {
      const out = buildOffloadedUserInputContent(short, '/tmp/a.txt')
      expect(out).not.toContain('only the beginning')
      expect(out).not.toContain('before answering')
    })

    it('still states the filepath and wraps it in the persisted-output tag', () => {
      const out = buildOffloadedUserInputContent(short, '/tmp/a.txt')
      expect(out).toContain('/tmp/a.txt')
      expect(out).toContain('<persisted-output>')
      expect(out).toContain('</persisted-output>')
    })
  })
})
