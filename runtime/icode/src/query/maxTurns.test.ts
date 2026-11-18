import { describe, expect, it } from 'bun:test'

import { maxTurnsStop } from './maxTurns.js'

// bugs#1230：maxTurns=1 只跑了 1 轮，错误文案却说「运行 2 轮后达到上限」。
// 截停判定一直是对的，错的是上报数字——这里同时钉死两侧。
describe('maxTurnsStop', () => {
  it('maxTurns=1：第 1 轮跑完即截停，上报「已完成 1 轮」而不是 2', () => {
    expect(maxTurnsStop(1, 1)).toEqual({ maxTurns: 1, turnCount: 1 })
  })

  it('maxTurns=N：前 N-1 轮放行，第 N 轮跑完截停且上报 N', () => {
    for (const max of [2, 3, 80]) {
      for (let turn = 1; turn < max; turn++) {
        expect(maxTurnsStop(turn, max)).toBeNull()
      }
      expect(maxTurnsStop(max, max)).toEqual({ maxTurns: max, turnCount: max })
    }
  })

  it('上报轮数永远不超过上限（文案不再出现「运行 N+1 轮」）', () => {
    for (const max of [1, 2, 5, 50]) {
      const stop = maxTurnsStop(max, max)
      expect(stop!.turnCount).toBeLessThanOrEqual(max)
    }
  })

  it('maxTurns=0 / undefined = 不限，任何轮数都不截停', () => {
    for (const turn of [1, 2, 1000]) {
      expect(maxTurnsStop(turn, 0)).toBeNull()
      expect(maxTurnsStop(turn, undefined)).toBeNull()
    }
  })
})
