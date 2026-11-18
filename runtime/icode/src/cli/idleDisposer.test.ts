import { describe, it, expect } from 'bun:test'
import { createIdleDisposer } from './idleDisposer.js'

describe('createIdleDisposer', () => {
  it('空闲时 retire 立刻回收', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      disposed.push(v)
    })
    d.retire('pool-1')
    expect(disposed).toEqual(['pool-1'])
    expect(d.pendingCount).toBe(0)
  })

  it('有在途使用者时不回收，归零后一次性收掉全部', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      disposed.push(v)
    })

    d.beginUse()
    d.retire('pool-1')
    d.retire('pool-2')
    expect(disposed).toEqual([])
    expect(d.pendingCount).toBe(2)

    d.endUse()
    expect(disposed).toEqual(['pool-1', 'pool-2'])
    expect(d.pendingCount).toBe(0)
  })

  it('多个在途使用者：最后一个结束才回收', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      disposed.push(v)
    })

    d.beginUse()
    d.beginUse()
    d.retire('pool-1')
    d.endUse()
    expect(disposed).toEqual([])
    d.endUse()
    expect(disposed).toEqual(['pool-1'])
  })

  it('dispose 抛错不影响同批其它资源，也不冒泡', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      if (v === 'bad') throw new Error('boom')
      disposed.push(v)
    })

    d.beginUse()
    d.retire('bad')
    d.retire('good')
    expect(() => d.endUse()).not.toThrow()
    expect(disposed).toEqual(['good'])
  })

  it('异步 dispose 的 rejection 不产生 unhandled rejection', async () => {
    const d = createIdleDisposer<string>(() => Promise.reject(new Error('boom')))
    d.retire('pool-1')
    await new Promise(r => setTimeout(r, 0))
    expect(d.pendingCount).toBe(0)
  })

  it('多余的 endUse 不把计数打成负数（否则后续 beginUse 期间会误判空闲）', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      disposed.push(v)
    })

    d.endUse() // 下溢
    d.beginUse()
    d.retire('pool-1')
    expect(disposed).toEqual([])

    d.endUse()
    expect(disposed).toEqual(['pool-1'])
  })

  it('回收期间新 retire 的资源不被重复回收', () => {
    const disposed: string[] = []
    const d = createIdleDisposer<string>(v => {
      disposed.push(v)
      if (v === 'pool-1') d.retire('pool-2')
    })
    d.retire('pool-1')
    expect(disposed).toEqual(['pool-1', 'pool-2'])
  })
})
