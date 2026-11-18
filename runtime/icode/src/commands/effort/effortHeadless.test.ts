import { describe, it, expect, spyOn, afterAll, beforeEach } from 'bun:test'
import * as settingsModule from '../../utils/settings/settings.js'
import { call } from './effort.js'
import type { AppState } from '../../state/AppStateStore.js'
import type { DaemonRuntime } from '../../cli/appServerTurnRunner.js'
import { createThreadInitialState } from '../../cli/appServerTurnRunner.js'

/**
 * `/effort` 在无渲染面会话（app-server daemon = 三个 GUI 宿主 / legacy --print）里的端到端语义。
 *
 * 改造前这条命令在 GUI 里是**净负作用**：executeEffort() 在返回 Ink JSX 之前就把 effortLevel 写进了
 * userSettings，而 JSX 永远不会被渲染 —— 用户既没有回显、当前会话也没生效，却已经改了盘上的值；
 * 更糟的是 daemon 建 thread 时 effortValue 恒 undefined，那份落盘值连下次开会话都没人读，等于白写。
 *
 * 两端一起钉：命令侧要有无头路径（写会话状态 + 回显），daemon 侧要把落盘值 seed 回 thread 初始状态。
 *
 * 用 spyOn 拦 settings 读写：executeEffort 真跑会写用户机器上的 ~/.loom/settings.json。
 */

let persisted: Record<string, unknown> | undefined
let diskSettings: Record<string, unknown> = {}

const spies = [
  spyOn(settingsModule, 'updateSettingsForSource').mockImplementation(((
    _source: string,
    patch: Record<string, unknown>,
  ) => {
    persisted = patch
    return { error: null }
  }) as never),
  spyOn(settingsModule, 'getInitialSettings').mockImplementation((() => diskSettings) as never),
]

afterAll(() => {
  for (const s of spies) s.mockRestore()
})

beforeEach(() => {
  persisted = undefined
  diskSettings = {}
})

function makeContext(opts: { isNonInteractiveSession: boolean; effortValue?: AppState['effortValue'] }) {
  let state = { effortValue: opts.effortValue } as AppState
  const ctx = {
    options: {
      isNonInteractiveSession: opts.isNonInteractiveSession,
      mainLoopModel: 'claude-opus-5',
    },
    getAppState: () => state,
    setAppState: (f: (prev: AppState) => AppState) => {
      state = f(state)
    },
  }
  return { ctx, getState: () => state }
}

describe('/effort 无头路径（app-server daemon / --print）', () => {
  it('带参数：写会话状态 + 回显，且返回 null（不再指望 Ink 渲染）', async () => {
    const { ctx, getState } = makeContext({ isNonInteractiveSession: true })
    const messages: (string | undefined)[] = []

    const jsx = await call((m?: string) => messages.push(m), ctx as never, 'high')

    expect(jsx).toBeNull()
    expect(getState().effortValue).toBe('high')
    expect(messages.join('')).toContain('high')
    // 落盘仍然发生（与 TUI 同语义：userSettings 是用户全局设置），但现在有回显、当前会话也生效了
    expect(persisted).toEqual({ effortLevel: 'high' })
  })

  it('auto：清掉会话里的 effort 并回显', async () => {
    const { ctx, getState } = makeContext({ isNonInteractiveSession: true, effortValue: 'high' })
    const messages: (string | undefined)[] = []

    const jsx = await call((m?: string) => messages.push(m), ctx as never, 'auto')

    expect(jsx).toBeNull()
    expect(getState().effortValue).toBeUndefined()
    expect(messages.join('')).toContain('auto')
  })

  it('无参 / current：只回显当前值，不写状态也不落盘', async () => {
    const { ctx, getState } = makeContext({ isNonInteractiveSession: true, effortValue: 'medium' })
    const messages: (string | undefined)[] = []

    const jsx = await call((m?: string) => messages.push(m), ctx as never, '')

    expect(jsx).toBeNull()
    expect(messages.join('')).toContain('medium')
    expect(getState().effortValue).toBe('medium')
    expect(persisted).toBeUndefined()
  })

  it('非法参数：回显错误说明，不改状态、不落盘', async () => {
    const { ctx, getState } = makeContext({ isNonInteractiveSession: true, effortValue: 'low' })
    const messages: (string | undefined)[] = []

    const jsx = await call((m?: string) => messages.push(m), ctx as never, '不存在的档位')

    expect(jsx).toBeNull()
    expect(messages.join('')).toContain('Invalid argument')
    expect(getState().effortValue).toBe('low')
    expect(persisted).toBeUndefined()
  })

  it('TUI（有渲染面）仍走 Ink 组件，不被无头路径抢走', async () => {
    const { ctx } = makeContext({ isNonInteractiveSession: false })

    const withArgs = await call(() => {}, ctx as never, 'high')
    const noArgs = await call(() => {}, ctx as never, '')

    expect(withArgs).not.toBeNull()
    expect(noArgs).not.toBeNull()
  })
})

describe('daemon thread 初始状态 seed 落盘的 effort 设置', () => {
  const runtime = { toolPermissionContext: { mode: 'default' } } as unknown as DaemonRuntime

  it('userSettings 有 effortLevel → 新 thread 直接带上（否则落盘值无人读取）', () => {
    diskSettings = { effortLevel: 'high' }
    expect(createThreadInitialState(runtime).effortValue).toBe('high')
  })

  it('userSettings 没配 → 保持 undefined（auto）', () => {
    diskSettings = {}
    expect(createThreadInitialState(runtime).effortValue).toBeUndefined()
  })

  it('每个 thread 拿到独立的 toolPermissionContext 副本（不与 runtime 共享引用）', () => {
    const a = createThreadInitialState(runtime)
    expect(a.toolPermissionContext).not.toBe(runtime.toolPermissionContext)
    expect(a.toolPermissionContext.mode).toBe('default')
  })
})
