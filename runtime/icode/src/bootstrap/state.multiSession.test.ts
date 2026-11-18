import { describe, it, expect } from 'bun:test'
import { runInThread } from './threadContext.js'
import {
  createThreadState,
  disposeThreadState,
  getSessionId,
  getCwdState,
  setCwdState,
  getOriginalCwd,
  getProjectRoot,
  getStrictToolResultPairing,
  setStrictToolResultPairing,
  snapshotOutputTokensForTurn,
  getCurrentTurnTokenBudget,
} from './state.js'
import type { SessionId } from '../types/ids.js'
import { getMemoryFiles } from '../utils/claudemd.js'
import { getUserContext, getSystemContext } from '../context.js'

/**
 * Phase 2b/2c 守护：真实 state.ts 的 per-thread 隔离（北极星 daemon 核心）。
 * 这是把 2a 的 ALS 机制 + 2b 的 activeState() 路由 + createThreadState 在**真实内核 state 模块**上端到端验证——
 * 不是 spike 的独立 demo。证明 daemon 多会话时 sessionId/cwd 按 thread 隔离、真全局字段继承、legacy 回落、写隔离。
 */
describe('state.ts per-thread 隔离 (Phase 2b/2c)', () => {
  it('createThreadState + runInThread：sessionId / cwd / 项目身份按 thread 隔离（不串错项目）', () => {
    createThreadState('t-A', { sessionId: 'sess-A' as SessionId, cwd: '/repo/a' })
    createThreadState('t-B', { sessionId: 'sess-B' as SessionId, cwd: '/repo/b' })
    try {
      const a = runInThread({ threadId: 't-A' }, () => ({ sid: getSessionId(), cwd: getCwdState() }))
      const b = runInThread({ threadId: 't-B' }, () => ({ sid: getSessionId(), cwd: getCwdState() }))
      expect(a.sid).toBe('sess-A' as SessionId)
      expect(a.cwd).toBe('/repo/a')
      expect(b.sid).toBe('sess-B' as SessionId)
      expect(b.cwd).toBe('/repo/b')
      // 项目身份（originalCwd/projectRoot）按 thread 锚定到本 thread cwd——daemon 跨 cwd 复用时绝不串错项目
      // （否则第二个 thread 从首个 daemon cwd 加载 LOOM/CLAUDE.md / settings / sessionStorage / hooks，Codex !303）。
      const aId = runInThread({ threadId: 't-A' }, () => ({ orig: getOriginalCwd(), root: getProjectRoot() }))
      const bId = runInThread({ threadId: 't-B' }, () => ({ orig: getOriginalCwd(), root: getProjectRoot() }))
      expect(aId.orig).toBe('/repo/a')
      expect(aId.root).toBe('/repo/a')
      expect(bId.orig).toBe('/repo/b')
      expect(bId.root).toBe('/repo/b')
      expect(aId.orig).not.toBe(bId.orig)
    } finally {
      disposeThreadState('t-A')
      disposeThreadState('t-B')
    }
  })

  it('真全局字段（strictToolResultPairing）跨 thread 继承 GLOBAL 值', () => {
    setStrictToolResultPairing(true) // 无 ALS context → 写 GLOBAL_STATE
    createThreadState('t-g', { cwd: '/repo/g' })
    try {
      // createThreadState 从 GLOBAL_STATE 继承真全局字段（GLOBAL_FIELD_KEYS）
      expect(runInThread({ threadId: 't-g' }, () => getStrictToolResultPairing())).toBe(true)
    } finally {
      disposeThreadState('t-g')
      setStrictToolResultPairing(false) // 还原默认，避免泄漏到后续测试
    }
  })

  it('legacy（als 外）回落 GLOBAL_STATE，不被 thread 槽污染', () => {
    createThreadState('t-X', { sessionId: 'sess-X' as SessionId })
    try {
      // 无 runInThread 包裹 → activeState()=GLOBAL_STATE → 不是 thread 的 sessionId
      expect(getSessionId()).not.toBe('sess-X' as SessionId)
    } finally {
      disposeThreadState('t-X')
    }
  })

  it('thread 内写隔离：setCwdState 只改本 thread，不污染 GLOBAL', () => {
    const globalCwdBefore = getCwdState()
    createThreadState('t-W', { cwd: '/w' })
    try {
      runInThread({ threadId: 't-W' }, () => setCwdState('/w-changed'))
      expect(runInThread({ threadId: 't-W' }, () => getCwdState())).toBe('/w-changed')
      // GLOBAL（legacy）未被 thread 写污染
      expect(getCwdState()).toBe(globalCwdBefore)
    } finally {
      disposeThreadState('t-W')
    }
  })

  it('per-turn token budget 按 thread 隔离（从模块级 let 迁入 State）', () => {
    createThreadState('t-budget-1', {})
    createThreadState('t-budget-2', {})
    try {
      runInThread({ threadId: 't-budget-1' }, () => snapshotOutputTokensForTurn(1000))
      runInThread({ threadId: 't-budget-2' }, () => snapshotOutputTokensForTurn(2000))
      expect(runInThread({ threadId: 't-budget-1' }, () => getCurrentTurnTokenBudget())).toBe(1000)
      expect(runInThread({ threadId: 't-budget-2' }, () => getCurrentTurnTokenBudget())).toBe(2000)
    } finally {
      disposeThreadState('t-budget-1')
      disposeThreadState('t-budget-2')
    }
  })

  it('上下文/记忆缓存按 originalCwd 隔离：daemon 多 cwd thread 不串项目记忆（修 context memoize 短路）', async () => {
    // per-thread originalCwd 隔离若止步于 state 层，下游进程级 memoize（getUserContext / getMemoryFiles 无参缓存）
    // 仍会让第二个不同 cwd 的 thread 命中首 thread 缓存 → 拿到错误项目的 CLAUDE.md/LOOM.md。修复=缓存按
    // getOriginalCwd() 键控。此测把不变式穿透到 memoize 层（state.ts 隔离测试不覆盖此处）。
    getMemoryFiles.cache?.clear?.()
    getUserContext.cache?.clear?.()
    createThreadState('t-mem-a', { cwd: '/repo/mem-iso-a' })
    createThreadState('t-mem-b', { cwd: '/repo/mem-iso-b' })
    try {
      const memA1 = await runInThread({ threadId: 't-mem-a' }, () => getMemoryFiles())
      const memA2 = await runInThread({ threadId: 't-mem-a' }, () => getMemoryFiles())
      const memB = await runInThread({ threadId: 't-mem-b' }, () => getMemoryFiles())
      expect(memA1).toBe(memA2) // 同 cwd → 命中同缓存条目（perf 不破）
      expect(memB).not.toBe(memA1) // 不同 cwd → 独立缓存条目（修复前无参 memoize 会让 B 串 A 的项目记忆）

      const ucA = await runInThread({ threadId: 't-mem-a' }, () => getUserContext())
      const ucB = await runInThread({ threadId: 't-mem-b' }, () => getUserContext())
      expect(ucB).not.toBe(ucA)
    } finally {
      disposeThreadState('t-mem-a')
      disposeThreadState('t-mem-b')
    }
  })

  it('getSystemContext 缓存按 originalCwd 隔离：daemon 多 cwd thread 不串首项目 git status', async () => {
    // 对偶面：getSystemContext（含 git status）此前是无参 memoize，第二个不同 cwd 的 thread 命中首 thread
    // 缓存 → 拿到首项目的 branch/git status。修复=按 getOriginalCwd() 键控（与 getUserContext/getMemoryFiles 同根治）。
    // NODE_ENV=test 下 getGitStatus return null → getSystemContext 返回 {}，但 cwd 键控让两 cwd 各跑一次 → 两个
    // distinct {} 实例（不同 cwd 不串）；同 cwd 命中同实例（缓存命中不破）。
    getSystemContext.cache?.clear?.()
    createThreadState('t-sys-a', { cwd: '/repo/sys-iso-a' })
    createThreadState('t-sys-b', { cwd: '/repo/sys-iso-b' })
    try {
      const a1 = await runInThread({ threadId: 't-sys-a' }, () => getSystemContext())
      const a2 = await runInThread({ threadId: 't-sys-a' }, () => getSystemContext())
      const b = await runInThread({ threadId: 't-sys-b' }, () => getSystemContext())
      expect(a1).toBe(a2) // 同 cwd → 命中同缓存条目（perf 不破）
      expect(b).not.toBe(a1) // 不同 cwd → 独立条目（修复前无键 memoize 让 B 串 A 的首项目 git status）
    } finally {
      disposeThreadState('t-sys-a')
      disposeThreadState('t-sys-b')
    }
  })

  it('并发交错的两 thread 跨 async 边界 sessionId 不串', async () => {
    createThreadState('t-1', { sessionId: 'sess-1' as SessionId })
    createThreadState('t-2', { sessionId: 'sess-2' as SessionId })
    try {
      const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
      const run = (tid: string, expected: string, stagger: number) =>
        runInThread({ threadId: tid }, async () => {
          const before = getSessionId()
          await delay(stagger)
          await Promise.all([delay(2), delay(stagger + 1)])
          return before === expected && getSessionId() === expected
        })
      const [ok1, ok2] = await Promise.all([run('t-1', 'sess-1', 3), run('t-2', 'sess-2', 5)])
      expect(ok1).toBe(true)
      expect(ok2).toBe(true)
    } finally {
      disposeThreadState('t-1')
      disposeThreadState('t-2')
    }
  })
})
