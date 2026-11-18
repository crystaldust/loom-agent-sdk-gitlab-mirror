import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import { USER_INPUT_OFFLOAD_BYTES } from '../constants/toolLimits.js'
import * as autoCompactModule from '../services/compact/autoCompact.js'
import * as tokensModule from './tokens.js'
import { previewCharBudget } from './toolResultStorage.js'
import { shouldOffloadUserInput } from './userInputOffload.js'

// spyOn + afterAll mockRestore，不用 mock.module：mock.module 是进程级生效且永不还原，
// autoCompact.js / tokens.js 在别的测试文件里也被真实测试（autoCompact.threshold.test.ts /
// tokens.contextEstimation.test.ts），会污染同进程后续测试文件。spyOn 走 ESM live binding
// 只拦截具名导出、mockRestore 干净还原——先例见 appServerNormalizer.subactivity-failclosed.test.ts。
let mockWindow = 200_000
let mockUsed = 0

const spies = [
  spyOn(autoCompactModule, 'getEffectiveContextWindowSize').mockImplementation(
    (() => mockWindow) as never,
  ),
  spyOn(tokensModule, 'tokenCountWithEstimation').mockImplementation((() => mockUsed) as never),
]

afterAll(() => {
  spies.forEach((s) => s.mockRestore())
})

describe('shouldOffloadUserInput', () => {
  it('does not offload ordinary input', () => {
    mockWindow = 200_000
    mockUsed = 0
    expect(shouldOffloadUserInput('hi', 'm', []).offload).toBe(false)
  })

  it('offloads on the absolute threshold regardless of remaining budget', () => {
    mockWindow = 1_000_000
    mockUsed = 0
    const result = shouldOffloadUserInput('x'.repeat(50_001), 'm', [])
    expect(result).toEqual({ offload: true, reason: 'absolute' })
  })

  // 阈值本身是 >=，与共享包 composerInput.test.ts 的 50_000 用例对齐——客户端提示
  // 文案与内核落盘判定必须在同一个**字节数**上触发，差一个都会出现「客户端说要转
  // 文件引用，内核却没落盘」或反过来的分裂。ASCII 下字节数即字符数。
  it('offloads at exactly the absolute threshold (50,000 bytes)', () => {
    mockWindow = 1_000_000
    mockUsed = 0
    const result = shouldOffloadUserInput('x'.repeat(50_000), 'm', [])
    expect(result).toEqual({ offload: true, reason: 'absolute' })
  })

  it('does not offload one char below the absolute threshold on a large window', () => {
    mockWindow = 1_000_000
    mockUsed = 0
    expect(shouldOffloadUserInput('x'.repeat(49_999), 'm', []).offload).toBe(false)
  })

  it('offloads on the relative threshold in a small window', () => {
    // 窗口 32,768、已用 0 → 剩余 32,768，40% = 13,107 token = 52,428 字符
    // 取 40,000 字符（10,000 token）不触发；下面这条 60,000 字符先撞绝对阈值，
    // 因此用 30,000 字符 + 已用 28,000 token 制造纯相对触发：
    mockWindow = 32_768
    mockUsed = 28_000
    // 剩余 4,768 token，40% = 1,907 token = 7,628 字符；30,000 字符远超
    const result = shouldOffloadUserInput('x'.repeat(30_000), 'm', [])
    expect(result).toEqual({ offload: true, reason: 'relative' })
  })

  it('does not offload the same input on a large window with plenty left', () => {
    mockWindow = 1_000_000
    mockUsed = 0
    expect(shouldOffloadUserInput('x'.repeat(30_000), 'm', []).offload).toBe(false)
  })

  it('offloads when remaining budget is zero', () => {
    mockWindow = 32_768
    mockUsed = 32_768
    expect(shouldOffloadUserInput('x'.repeat(10_000), 'm', []).offload).toBe(true)
  })

  // spec 错误路径表「代理不返回 input_tokens」那条：LBS / openai-compatible 代理
  // 不返回 usage.input_tokens 时 tokenCountWithEstimation 走完整 messages 估算，
  // 偏差可能很大甚至为 0。绝对阈值必须独立于这个数生效，否则那种通道下就裸奔了。
  it('still offloads on the absolute threshold when the used count is unreliable', () => {
    mockWindow = 1_000_000
    mockUsed = 0 // 估算失灵，看起来还剩满窗口
    const result = shouldOffloadUserInput('x'.repeat(200_000), 'm', [])
    expect(result).toEqual({ offload: true, reason: 'absolute' })
  })

  it('falls back to absolute-only when the window is misconfigured', () => {
    mockWindow = 0
    mockUsed = 0
    expect(shouldOffloadUserInput('x'.repeat(10_000), 'm', []).offload).toBe(false)
    expect(shouldOffloadUserInput('x'.repeat(60_000), 'm', []).offload).toBe(true)
  })

  // 跨包闸门：客户端 @loom/chat-helpers 的 OVERSIZED_INPUT_BYTES 是硬编码 50_000，
  // 内核这侧是派生值（= DEFAULT_MAX_RESULT_SIZE_CHARS）。改动派生源不会让客户端报错，
  // 这条断言就是那道闸——它红了说明两侧已分叉，必须同步改客户端常量。
  it('keeps the absolute threshold at the value the client hardcodes', () => {
    expect(USER_INPUT_OFFLOAD_BYTES).toBe(50_000)
  })

  // token 估算必须按 UTF-8 字节而非 content.length：中文 1 字符 = 3 字节，
  // 按字符除以 BYTES_PER_TOKEN(4) 会低估 3-4 倍，让中文内容下相对阈值大范围失效。
  it('offloads Chinese text that byte-wise blows the budget but char-wise looks safe', () => {
    // 量级刻意压在绝对闸（50,000 字节）之下，否则会被它先接住、测不到相对路径：
    // 16,000 中文字符 = 48,000 字节。
    // 窗口 120,000、已用 95,000 → 剩余 25,000 token，40% = 10,000 token 预算
    mockWindow = 120_000
    mockUsed = 95_000
    const chinese = '配'.repeat(16_000)

    // 按字节估：48,000 / 4 = 12,000 token > 10,000 → 落盘
    expect(shouldOffloadUserInput(chinese, 'm', [])).toEqual({
      offload: true,
      reason: 'relative',
    })
    // 对照：同样字符数的 ASCII 只有 16,000 字节 = 4,000 token < 10,000 → 不落盘。
    // 两者结论不同，正说明判据真的看了字节宽度而不是字符数。
    expect(shouldOffloadUserInput('x'.repeat(16_000), 'm', []).offload).toBe(false)
  })

  // 绝对阈值同样是字节口径。它是「估算失灵」通道（LBS / openai-compatible 代理不返回
  // usage.input_tokens）下唯一可靠的闸，而它要兜的成本随字节走：按字符判会对中文放宽
  // 3 倍，恰好在 Loom 的核心场景上最松。
  describe('绝对阈值按 UTF-8 字节而非字符', () => {
    // 窗口给足，确保相对阈值不会插手，测到的只能是绝对闸
    const roomy = () => {
      mockWindow = 1_000_000
      mockUsed = 0
    }

    it('ASCII 的触发点不因改口径而变（长度即字节数）', () => {
      roomy()
      expect(shouldOffloadUserInput('x'.repeat(50_000), 'm', [])).toEqual({
        offload: true,
        reason: 'absolute',
      })
      expect(shouldOffloadUserInput('x'.repeat(49_999), 'm', []).offload).toBe(false)
    })

    it('中文在约 16,667 字符处触发——与 50,000 ASCII 字符同等 token 成本', () => {
      roomy()
      // 16,667 字符 = 50,001 字节 ≥ 50,000
      expect(shouldOffloadUserInput('配'.repeat(16_667), 'm', [])).toEqual({
        offload: true,
        reason: 'absolute',
      })
      // 16,666 字符 = 49,998 字节 < 50,000
      expect(shouldOffloadUserInput('配'.repeat(16_666), 'm', []).offload).toBe(false)
    })

    // 旧口径下 40,000 中文字符（120,000 字节 ≈ 30,000 token）连绝对闸都过不了，
    // 要等到 50,000 字符（150,000 字节 ≈ 37,500 token）——这条钉住那个窟窿已被堵上。
    it('40,000 中文字符现在被绝对闸接住（旧的字符口径会放行）', () => {
      roomy()
      expect(shouldOffloadUserInput('配'.repeat(40_000), 'm', [])).toEqual({
        offload: true,
        reason: 'absolute',
      })
    })
  })

  // 图片同样吃输入预算，不能当零成本
  it('counts non-text block tokens toward the budget', () => {
    mockWindow = 120_000
    mockUsed = 90_000 // 剩余 30,000，预算 12,000 token
    const text = 'x'.repeat(40_000) // 10,000 token，单独不触发
    expect(shouldOffloadUserInput(text, 'm', []).offload).toBe(false)
    // 加上 6 张图（6 × NON_TEXT_BLOCK_TOKEN_ESTIMATE(2000) = 12,000 token）后
    // 合计 22,000 > 12,000
    expect(shouldOffloadUserInput(text, 'm', [], 12_000)).toEqual({
      offload: true,
      reason: 'relative',
    })
  })
})

describe('previewCharBudget', () => {
  // PREVIEW_SIZE_BYTES 是字节预算，直接当字符预算传给 generatePreview 会让中文
  // 预览占约 4 倍于预期的 token。
  it('shrinks the char budget for multi-byte content', () => {
    expect(previewCharBudget('x'.repeat(5_000))).toBe(2_000)
    // 中文 3 字节/字符 → 2000 字节预算约合 666 字符
    expect(previewCharBudget('配'.repeat(5_000))).toBe(666)
  })

  // ⚠️ 这里曾经是一条「keeps a floor so the preview still carries intent」，断言
  // `>= 200`。代码里那句 Math.max(200, ...) 已经删掉了（它本来就是永不生效的死代码），
  // 而 `>= 200` 在任何截断输入上都不可能红——截断分支的真实下界是 666（3 字节 BMP
  // 字符）。用例名声称的守卫不存在，断言也测不到任何东西，是条假护栏。
  // 改成钉真实边界：4 字节 / 2 code unit 的星平面字符恰好得 1000。
  it('4 字节字符（2 code unit）按 code point 整体计入，得 1000', () => {
    expect(previewCharBudget('🀄'.repeat(5_000))).toBe(1_000)
  })

  it('3 字节 BMP 字符是最坏比值，下界就是 666', () => {
    expect(previewCharBudget('配'.repeat(5_000))).toBe(666)
    expect(previewCharBudget('あ'.repeat(5_000))).toBe(666)
  })

  it('handles empty content without dividing by zero', () => {
    expect(previewCharBudget('')).toBe(2_000)
  })
})

// 历史重放（seedInitialMessages）只走绝对阈值。相对阈值的前提是「有一个正在进行的 turn，
// 剩余窗口是给它的」，而 seed 是一次性灌一批、remaining 逐条缩小：灌到后面每条几 KB 的
// 普通历史都会被判超预算，只省几十字节却给早已答完的历史消息挂上「必须先 Read 再回答」
// 的祈使句，resume 长会话时模型一次收到几十条。
describe('absoluteThresholdOnly（历史重放）', () => {
  it('剩余窗口耗尽时，普通长度历史不再被相对阈值判成要落盘', () => {
    // 窗口 100,000、已用 100,000 ⇒ remaining 0，任何非空内容都过相对阈值
    mockWindow = 100_000
    mockUsed = 100_000
    const content = 'a'.repeat(3_000)
    expect(shouldOffloadUserInput(content, 'm', []).reason).toBe('relative')
    expect(
      shouldOffloadUserInput(content, 'm', [], 0, true).offload,
    ).toBe(false)
  })

  it('事故形态（超绝对阈值）照样落盘，不受影响', () => {
    mockWindow = 1_000_000
    mockUsed = 0
    const huge = 'a'.repeat(200_000)
    expect(shouldOffloadUserInput(huge, 'm', [], 0, true)).toEqual({
      offload: true,
      reason: 'absolute',
    })
  })
})
