import { describe, expect, it } from 'bun:test'

import {
  clearStreamTransportActivity,
  getStreamTransportActivity,
  noteStreamTransportActivity,
} from './streamTransportActivity.js'

describe('streamTransportActivity registry', () => {
  it('unknown key returns undefined (SSE 直连 / 非流式路径的语义基础)', () => {
    expect(getStreamTransportActivity('never-seen')).toBeUndefined()
  })

  it('note records a recent timestamp and get returns it', () => {
    const before = Date.now()
    noteStreamTransportActivity('req-1', 'content')
    const entry = getStreamTransportActivity('req-1')!
    expect(entry.lastFrameAt).toBeGreaterThanOrEqual(before)
    expect(entry.lastFrameAt).toBeLessThanOrEqual(Date.now())
    clearStreamTransportActivity('req-1')
  })

  it('note overwrites monotonically; entries are keyed per clientRequestId', () => {
    noteStreamTransportActivity('req-a', 'content')
    const first = getStreamTransportActivity('req-a')!.lastFrameAt
    noteStreamTransportActivity('req-a', 'content')
    expect(getStreamTransportActivity('req-a')!.lastFrameAt).toBeGreaterThanOrEqual(first)
    // 邻请求互不可见（spec §5 不变式 4 的存储前提）
    expect(getStreamTransportActivity('req-b')).toBeUndefined()
    clearStreamTransportActivity('req-a')
  })

  it('clear removes the entry and is idempotent', () => {
    noteStreamTransportActivity('req-c', 'content')
    clearStreamTransportActivity('req-c')
    expect(getStreamTransportActivity('req-c')).toBeUndefined()
    expect(() => clearStreamTransportActivity('req-c')).not.toThrow()
  })

  // ---- kind 分记（2026-07-31 spec §2.2）----

  it('保活帧只推进 lastFrameAt，不推进 lastContentAt', async () => {
    noteStreamTransportActivity('req-k1', 'content')
    const afterContent = getStreamTransportActivity('req-k1')!
    const contentAt = afterContent.lastContentAt
    await Bun.sleep(2)
    noteStreamTransportActivity('req-k1', 'keepalive')
    const afterKeepalive = getStreamTransportActivity('req-k1')!
    expect(afterKeepalive.lastFrameAt).toBeGreaterThan(contentAt)
    // 预算判据的全部意义：保活帧不得刷新它，否则保活帧自己给自己续命
    expect(afterKeepalive.lastContentAt).toBe(contentAt)
    clearStreamTransportActivity('req-k1')
  })

  it('内容帧同时推进两者', async () => {
    noteStreamTransportActivity('req-k2', 'keepalive')
    const first = getStreamTransportActivity('req-k2')!.lastContentAt
    await Bun.sleep(2)
    noteStreamTransportActivity('req-k2', 'content')
    const entry = getStreamTransportActivity('req-k2')!
    expect(entry.lastContentAt).toBeGreaterThan(first)
    expect(entry.lastContentAt).toBe(entry.lastFrameAt)
    clearStreamTransportActivity('req-k2')
  })

  it('首帧是保活帧时 lastContentAt 也初始化为该时刻（预算从流开始计时，不豁免）', () => {
    const before = Date.now()
    noteStreamTransportActivity('req-k3', 'keepalive')
    const entry = getStreamTransportActivity('req-k3')!
    expect(entry.lastContentAt).toBeGreaterThanOrEqual(before)
    expect(entry.lastContentAt).toBe(entry.lastFrameAt)
    clearStreamTransportActivity('req-k3')
  })
})
