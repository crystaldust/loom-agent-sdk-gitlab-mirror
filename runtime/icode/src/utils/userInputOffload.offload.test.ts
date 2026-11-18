import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import * as autoCompactModule from '../services/compact/autoCompact.js'
import * as logModule from './log.js'
import * as tokensModule from './tokens.js'
import * as userInputStorageModule from './userInputStorage.js'
import {
  offloadOversizedUserInput,
  shouldOffloadUserInput,
} from './userInputOffload.js'

// spyOn + afterAll mockRestore，不用 mock.module：mock.module 是进程级生效且永不还原，
// autoCompact.js / tokens.js / userInputStorage.js 在别的测试文件里也被真实测试，会污染
// 同进程后续测试文件。spyOn 走 ESM live binding 只拦截具名导出、mockRestore 干净还原——
// 先例见 userInputOffload.threshold.test.ts / userInputStorage.test.ts。
//
// mockWindow / mockUsed 用可变闭包变量（而不是固定返回值）：短内容守卫那条用例需要把
// shouldOffloadUserInput 逼到真的判 offload:true，再验证守卫仍然拦下——固定 200_000 /
// 0 时 1,500 字符本来就判 false，守卫删不删测试都绿，测不出东西。
let persistResult: unknown = { filepath: '/tmp/x.txt' }
let mockWindow = 200_000
let mockUsed = 0

const spies = [
  spyOn(autoCompactModule, 'getEffectiveContextWindowSize').mockImplementation(
    (() => mockWindow) as never,
  ),
  spyOn(tokensModule, 'tokenCountWithEstimation').mockImplementation((() => mockUsed) as never),
  spyOn(userInputStorageModule, 'persistUserInput').mockImplementation(
    // persistResult 可以是一个永不 resolve 的 Promise（abort 用例），故直接返回它
    ((): unknown =>
      persistResult instanceof Promise ? persistResult : Promise.resolve(persistResult)) as never,
  ),
]

afterAll(() => {
  spies.forEach((s) => s.mockRestore())
})

describe('offloadOversizedUserInput', () => {
  it('returns the input untouched when under threshold', async () => {
    mockWindow = 200_000
    mockUsed = 0
    const out = await offloadOversizedUserInput('short', 'u1', 'm', [])
    expect(out).toBe('short')
  })

  it('replaces the body with a reference when over threshold', async () => {
    mockWindow = 200_000
    mockUsed = 0
    persistResult = { filepath: '/tmp/x.txt' }
    const out = await offloadOversizedUserInput('y'.repeat(60_000), 'u2', 'm', [])
    expect(out).toContain('/tmp/x.txt')
    expect(out.length).toBeLessThan(60_000)
  })

  it('degrades to truncation when persisting fails, and says so', async () => {
    mockWindow = 200_000
    mockUsed = 0
    persistResult = { error: 'ENOSPC: no space left on device' }
    const out = await offloadOversizedUserInput('z'.repeat(60_000), 'u3', 'm', [])
    expect(out.length).toBeLessThan(60_000)
    expect(out).toContain('could not be saved')
    expect(out).toContain('truncated')
  })

  // 短内容守卫：相对阈值在剩余窗口很小时会对几百字符的输入判 offload，
  // 但那时落盘净负收益（正文变长）且引用块会谎称「还有更多」。
  it('never offloads content that fits in a single preview, even when the decision says to', async () => {
    persistResult = { filepath: '/tmp/x.txt' }
    // 窗口 4000、已用 3900 → 剩余 100 token，40% = 40 token = 160 字符。
    // 1500 字符（375 token）远超预算，shouldOffloadUserInput 必判 offload:true。
    mockWindow = 4_000
    mockUsed = 3_900
    const short = 'y'.repeat(1_500) // < PREVIEW_SIZE_BYTES(2000)

    // 前提自证：不加守卫的话这条确实会被判要 offload —— 没有这行，守卫被删掉后
    // 测试依然会绿，等于没测到守卫本身。
    expect(shouldOffloadUserInput(short, 'm', []).offload).toBe(true)

    // 守卫仍然拦下，原样返回
    const out = await offloadOversizedUserInput(short, 'u4', 'm', [])
    expect(out).toBe(short)
  })

  // 守卫的阈值必须把引用块开销也算进去，不能只比预览预算：预览预算(2000) 与
  // 预览预算 + 引用块开销 之间那一段，offload 之后 token 反而增加（实测最多
  // +177 token），且引用块还会对模型宣称「你看到的只是开头，必须去读文件」——
  // 为一条几乎已被完整预览的消息强行多一次工具往返。
  it('does not offload content in the net-negative band just above the preview budget', async () => {
    persistResult = { filepath: '/tmp/x.txt' }
    mockWindow = 4_000
    mockUsed = 3_900
    const band = 'y'.repeat(2_500) // > PREVIEW_SIZE_BYTES(2000)，但落盘后更长

    expect(shouldOffloadUserInput(band, 'm', []).offload).toBe(true)

    const out = await offloadOversizedUserInput(band, 'u5', 'm', [])
    expect(out).toBe(band)
  })

  // 守卫必须按**字节**判净收益，不能拿一个 ASCII 字符数常量去减 content.length。
  // 1,200 中文字符 = 3,600 字节；替换后 = 预览 666 字符(1,998 字节) + 约 500 字节
  // 引用块 ≈ 2,500 字节，落盘净省约 275 token。用「previewCharBudget + 1200 字符」
  // 估开销的实现会放行到 1,866 中文字符，把这一段该落盘的内容漏掉——那正好重新引入
  // 了同一处代码在修的字节/字符混用（实测中文最坏漏 691 token）。
  it('offloads CJK content that a char-count overhead estimate would wrongly pass through', async () => {
    persistResult = { filepath: '/tmp/x.txt' }
    mockWindow = 4_000
    mockUsed = 3_900
    const cjk = '中'.repeat(1_200)

    expect(shouldOffloadUserInput(cjk, 'm', []).offload).toBe(true)

    const out = await offloadOversizedUserInput(cjk, 'u7', 'm', [])
    expect(out).not.toBe(cjk)
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThan(
      Buffer.byteLength(cjk, 'utf8'),
    )
  })

  // 反向边界：确认守卫没有把闸抬到把真正该落盘的内容也放行了
  it('still offloads once the content is genuinely larger than preview + reference', async () => {
    persistResult = { filepath: '/tmp/x.txt' }
    mockWindow = 4_000
    mockUsed = 3_900
    const out = await offloadOversizedUserInput('y'.repeat(8_000), 'u6', 'm', [])
    expect(out).not.toBe('y'.repeat(8_000))
    expect(out).toContain('/tmp/x.txt')
  })

  // 按 Stop 时不再把 5s 落盘等待干等完。返回值有三条约束：
  //  - **不能返回原文**：调用方拿到后无条件继续 processUserInput、把它 push 进
  //    mutableMessages 并写 transcript，daemon 下一轮复用同一份历史 —— Stop 只取消了
  //    本次请求，那条超大原文却留在了上下文里（review 判为 P1）
  //  - **不能走截断降级**：那条正文说「内容已丢失且不可找回」，中断时原文没丢，是假话
  //  - 故返回与落盘成功同一份引用块：路径由内容哈希确定、上面已算好，在途 writeFile
  //    不被取消会自己写完
  describe('abort signal', () => {
    it('已 abort 时立即返回引用块，既不是原文也不是截断降级', async () => {
      mockWindow = 1_000_000
      mockUsed = 0
      // persist 永不 resolve：没有 abort 出口就只能等满 5s 超时
      persistResult = new Promise(() => {}) as never
      const content = 'z'.repeat(60_000)
      const ac = new AbortController()
      ac.abort()

      const started = Date.now()
      const out = await offloadOversizedUserInput(
        content,
        'u-abort',
        'm',
        [],
        0,
        ac.signal,
      )
      expect(out).not.toBe(content) // 原文不得进历史
      expect(out).not.toContain('could not be saved') // 也不是截断降级那套说辞
      expect(out).toContain('persisted-output')
      expect(Buffer.byteLength(out, 'utf8')).toBeLessThan(
        Buffer.byteLength(content, 'utf8'),
      )
      expect(Date.now() - started).toBeLessThan(1_000)
    })

    // 批量场景（seed 一次灌 K 条历史）把总预算摊完后，剩下那几条拿到 persistTimeoutMs=0。
    //
    // 这一支必须返回**引用块**，不是截断降级。「不再等」≠「落盘失败」：在途 writeFile
    // 不被取消，慢盘（NFS / ADE 远端挂载 / 杀软扫大文件——正是超时为之而设的场景）上它
    // 通常紧接着就写成了。截断正文写死「内容已丢失且不可找回，请用户重发」，在那种情形
    // 下既是假话又把一条**还能恢复**的路径主动丢掉；review 实测「persist 120ms 后成功」
    // 时正文仍是 unrecoverable，是这条判断的直接反证。截断只留给 persist **确实**返回
    // error 的那一支（见下一条用例）。
    it('预算耗尽（persistTimeoutMs=0）返回引用块，不是「内容已丢失」那套说辞', async () => {
      mockWindow = 1_000_000
      mockUsed = 0
      persistResult = new Promise(() => {}) as never
      const content = 'z'.repeat(60_000)

      const started = Date.now()
      const out = await offloadOversizedUserInput(
        content,
        'u-budget',
        'm',
        [],
        0,
        undefined,
        0,
      )
      expect(out).toContain('persisted-output')
      expect(out).not.toContain('could not be saved')
      expect(out).not.toContain('unrecoverable')
      expect(out).not.toBe(content)
      expect(Date.now() - started).toBeLessThan(1_000)
    })

    // 「不再等了」返回的引用块对模型断言「全文已保存在 <path>」，而在途写的结果此刻未知
    // （spec 未闭环 L）。盘挂死时 persistPromise 永不 settle、挂在它上面的回调一次都不跑
    // ——所以真的等过（persistTimeoutMs > 0）就必须**当场**记。
    // 预算已被摊成 0 的那些不在这里逐条记：批量场景一次 thread/start 灌 K 条历史会刷 K 行
    // 同一句话、把错误环形缓冲挤爆，改由编排方（seedInitialMessages）汇总记一条。
    it('真的等过却没等到时当场记一条；预算已摊成 0 的不逐条记', async () => {
      mockWindow = 1_000_000
      mockUsed = 0
      persistResult = new Promise(() => {}) as never
      const logged: string[] = []
      const spy = spyOn(logModule, 'logError').mockImplementation(((
        e: unknown,
      ) => {
        logged.push(String((e as Error)?.message ?? e))
      }) as never)
      try {
        // 只等 10ms，够短不拖慢用例，但 > 0
        await offloadOversizedUserInput(
          'z'.repeat(60_000),
          'u-log-waited',
          'm',
          [],
          0,
          undefined,
          10,
        )
        expect(
          logged.filter(e => e.includes('stopped waiting for persist')),
        ).toHaveLength(1)

        logged.length = 0
        await offloadOversizedUserInput(
          'z'.repeat(60_000),
          'u-log-0',
          'm',
          [],
          0,
          undefined,
          0,
        )
        expect(
          logged.filter(e => e.includes('stopped waiting for persist')),
        ).toEqual([])
      } finally {
        spy.mockRestore()
      }
    })

    it('落盘确实失败时才走截断降级（那时「不可找回」是真话）', async () => {
      mockWindow = 1_000_000
      mockUsed = 0
      persistResult = { error: 'ENOSPC: no space left on device' }
      const content = 'z'.repeat(60_000)

      const out = await offloadOversizedUserInput(content, 'u-enospc', 'm', [])
      expect(out).toContain('could not be saved')
      expect(out).toContain('unrecoverable')
      expect(out).not.toContain('has been saved to')
    })

    it('中途 abort 同样立即让出', async () => {
      mockWindow = 1_000_000
      mockUsed = 0
      persistResult = new Promise(() => {}) as never
      const content = 'z'.repeat(60_000)
      const ac = new AbortController()
      setTimeout(() => ac.abort(), 50)

      const started = Date.now()
      const out = await offloadOversizedUserInput(content, 'u-abort2', 'm', [], 0, ac.signal)
      expect(out).not.toBe(content)
      expect(out).toContain('persisted-output')
      expect(Date.now() - started).toBeLessThan(2_000)
    })
  })
})
