import { describe, it, expect, afterEach } from 'bun:test'
import { isRootWithoutSandbox } from './permissionSetup'

/**
 * S1：daemon per-thread 权限热切的 bypass fail-closed 守卫 —— root 且未标记 sandbox 时
 * isRootWithoutSandbox() 为 true → setThreadPermissionMode 把 bypassPermissions 降级为 default。
 * 此测钉守卫的 fail-closed 逻辑（守卫被绕过 = 安全回归）。
 */
describe('S1 isRootWithoutSandbox — fail-closed bypass 守卫', () => {
  const origGetuid = process.getuid
  const snapshot: Record<string, string | undefined> = {
    IS_SANDBOX: process.env.IS_SANDBOX,
    LOOM_BUBBLEWRAP: process.env.LOOM_BUBBLEWRAP,
    LOOM_ASSUME_SANDBOX: process.env.LOOM_ASSUME_SANDBOX,
  }
  const setUid = (uid: number | undefined): void => {
    if (uid === undefined) (process as { getuid?: () => number }).getuid = undefined
    else process.getuid = (() => uid) as typeof process.getuid
  }
  const clearSandboxEnv = (): void => {
    delete process.env.IS_SANDBOX
    delete process.env.LOOM_BUBBLEWRAP
    delete process.env.LOOM_ASSUME_SANDBOX
  }
  afterEach(() => {
    process.getuid = origGetuid
    for (const [k, v] of Object.entries(snapshot)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const skipOnWin = process.platform === 'win32'

  it('root + 无任何 sandbox 标记 → true（守卫激活，bypass 将被降级）', () => {
    if (skipOnWin) return
    setUid(0)
    clearSandboxEnv()
    expect(isRootWithoutSandbox()).toBe(true)
  })

  it('root + IS_SANDBOX=1 → false（标准沙箱逃生口）', () => {
    if (skipOnWin) return
    setUid(0)
    clearSandboxEnv()
    process.env.IS_SANDBOX = '1'
    expect(isRootWithoutSandbox()).toBe(false)
  })

  it('root + LOOM_BUBBLEWRAP=1 → false（bubblewrap 逃生口）', () => {
    if (skipOnWin) return
    setUid(0)
    clearSandboxEnv()
    process.env.LOOM_BUBBLEWRAP = '1'
    expect(isRootWithoutSandbox()).toBe(false)
  })

  it('root + LOOM_ASSUME_SANDBOX=1 → false（trusted root 容器逃生口）', () => {
    if (skipOnWin) return
    setUid(0)
    clearSandboxEnv()
    process.env.LOOM_ASSUME_SANDBOX = '1'
    expect(isRootWithoutSandbox()).toBe(false)
  })

  it('非 root（uid != 0）→ false', () => {
    if (skipOnWin) return
    setUid(1000)
    clearSandboxEnv()
    expect(isRootWithoutSandbox()).toBe(false)
  })

  it('getuid 不可用（Windows 语义）→ false', () => {
    setUid(undefined)
    clearSandboxEnv()
    expect(isRootWithoutSandbox()).toBe(false)
  })
})
