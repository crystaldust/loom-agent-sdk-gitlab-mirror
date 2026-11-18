import { describe, expect, test } from 'bun:test'
import {
  createBaseModelFirstContext,
  isInBaseModelFirstRequest,
  isInParseRequest,
  markBaseModelFirstOutbound,
  recordMultimodalError,
  runInBaseModelFirstRequest,
  runInParseRequest,
  takeMultimodalError,
  wrapGeneratorInBaseModelFirstRequest,
} from '../parseRequestContext.js'

const info = (reason: string) => ({ reason, message: `msg:${reason}` })

describe('parseRequestContext（阶段一的结构化错误槽，spec 2026-08-05 §4.4）', () => {
  test('作用域内 record → take 拿到同一条', async () => {
    await runInParseRequest(async () => {
      recordMultimodalError(info('not_configured'))
      expect(takeMultimodalError()).toEqual(info('not_configured'))
    })
  })

  test('同一作用域多次 record 取首条（首条离服务端最近）', async () => {
    await runInParseRequest(async () => {
      recordMultimodalError(info('not_configured'))
      recordMultimodalError(info('something_else'))
      expect(takeMultimodalError()?.reason).toBe('not_configured')
    })
  })

  test('take 读后即清（避免跨重试残留：首次失败在重试成功后已作废）', async () => {
    await runInParseRequest(async () => {
      recordMultimodalError(info('not_configured'))
      takeMultimodalError()
      expect(takeMultimodalError()).toBeUndefined()
    })
  })

  test('作用域外 record 是 no-op、take 恒 undefined（主链路请求不该有多模态错误）', () => {
    expect(isInParseRequest()).toBe(false)
    expect(() => recordMultimodalError(info('not_configured'))).not.toThrow()
    expect(takeMultimodalError()).toBeUndefined()
  })

  test('并发作用域互不串味（多 thread 同时解析时不能互相污染）', async () => {
    const seen: Array<string | undefined> = []
    const one = runInParseRequest(async () => {
      recordMultimodalError(info('A'))
      // 让出事件循环，确保两个作用域真正交错
      await new Promise((r) => setTimeout(r, 5))
      seen.push(takeMultimodalError()?.reason)
    })
    const two = runInParseRequest(async () => {
      recordMultimodalError(info('B'))
      await new Promise((r) => setTimeout(r, 1))
      seen.push(takeMultimodalError()?.reason)
    })
    await Promise.all([one, two])
    expect(seen.sort()).toEqual(['A', 'B'])
  })

  test('await 链贯通：嵌套异步里 record 仍落在同一作用域', async () => {
    await runInParseRequest(async () => {
      await (async () => {
        await new Promise((r) => setTimeout(r, 1))
        recordMultimodalError(info('deep'))
      })()
      expect(takeMultimodalError()?.reason).toBe('deep')
    })
  })
})

describe('baseModelFirstStorage（基座直发上下文与出站图片标记，spec 2026-11-09 §4.1）', () => {
  test('runInBaseModelFirstRequest 作用域内可读并更新 carriedImages', async () => {
    expect(isInBaseModelFirstRequest()).toBe(false)
    const ctx = createBaseModelFirstContext()
    await runInBaseModelFirstRequest(async () => {
      expect(isInBaseModelFirstRequest()).toBe(true)
      markBaseModelFirstOutbound(true)
    }, ctx)
    expect(isInBaseModelFirstRequest()).toBe(false)
    expect(ctx.carriedImages).toBe(true)
  })

  test('wrapGeneratorInBaseModelFirstRequest：只在每次 next() 推进步内进入上下文，外层 yield 恢复后不泄漏', async () => {
    const ctx = createBaseModelFirstContext()
    const seenInside: boolean[] = []
    const seenOutside: boolean[] = []

    async function* fakeModelGen() {
      seenInside.push(isInBaseModelFirstRequest())
      await new Promise((r) => setTimeout(r, 1))
      seenInside.push(isInBaseModelFirstRequest())
      markBaseModelFirstOutbound(true)
      yield 'chunk-1'
      seenInside.push(isInBaseModelFirstRequest())
      yield 'chunk-2'
      return 'done'
    }

    const gen = wrapGeneratorInBaseModelFirstRequest(() => fakeModelGen(), ctx)
    for await (const _item of gen) {
      // 外层 for-await 循环体（例如 StreamingToolExecutor.getCompletedResults）不在 baseModelFirst 作用域内
      seenOutside.push(isInBaseModelFirstRequest())
    }
    expect(seenInside).toEqual([true, true, true])
    expect(seenOutside).toEqual([false, false])
    expect(ctx.carriedImages).toBe(true)
  })
})
