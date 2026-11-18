import { describe, it, expect } from "bun:test"
import { createSemaphore } from "./semaphore.js"

describe("createSemaphore", () => {
  it("cap=2 时第三个 acquire 要等到 release", async () => {
    const sema = createSemaphore(2)
    const r1 = await sema.acquire()
    const r2 = await sema.acquire()
    let third = false
    const p = sema.acquire().then(r => { third = true; return r })
    await Promise.resolve()
    expect(third).toBe(false)
    r1()
    await p
    expect(third).toBe(true)
    r2()
  })

  it("cap<=0 视为不限（acquire 立即返回 noop release）", async () => {
    const sema = createSemaphore(0)
    const r = await sema.acquire()
    expect(typeof r).toBe("function")
    r()
  })

  it("release 幂等：重复调用不把 available 加超 max", async () => {
    const sema = createSemaphore(1)
    const r1 = await sema.acquire()
    r1()
    r1() // 第二次 release 应为 no-op，不应额外放行一个槽位
    // 此时 available 应回到 1（而非被加到 2）。连开两个 acquire：第一个立即拿到，第二个必须排队。
    const a = await sema.acquire()
    let secondGranted = false
    const p = sema.acquire().then(rel => { secondGranted = true; return rel })
    await Promise.resolve()
    expect(secondGranted).toBe(false) // 若幂等失效 available=2，这里会立即放行
    a()
    const r = await p
    expect(secondGranted).toBe(true)
    r()
  })
})
