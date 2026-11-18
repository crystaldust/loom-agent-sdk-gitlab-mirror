import { describe, it, expect } from "bun:test"
import { createSemaphore } from "../../utils/semaphore.js"

// 行为级验证：信号量把"同时持有"的数量限制在 cap。
describe("subagent 限流不变式", () => {
  it("并发 acquire 时同时持有数不超过 cap", async () => {
    const cap = 2
    const sema = createSemaphore(cap)
    let held = 0, peak = 0
    await Promise.all(
      Array.from({ length: 6 }, () =>
        sema.acquire().then(async release => {
          held++; peak = Math.max(peak, held)
          await new Promise(r => setTimeout(r, 5))
          held--; release()
        }),
      ),
    )
    expect(peak).toBeLessThanOrEqual(cap)
  })
})
