import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import {
  shouldSkipTlsHostnameCheck,
  skipHostnameCheckServerIdentity,
  getWebSocketTLSOptions,
  getTLSFetchOptions,
  getMTLSAgent,
  clearMTLSCache,
} from './mtls.js'
import { clearCACertsCache } from './caCerts.js'

/**
 * 守护 LOOM_INSECURE_TLS_SKIP_HOSTNAME 的内核消费（跨宿主治理 follow-up）。
 *
 * 注入侧（buildIcodeEnv / IntelliJ / VS reader）早有，对偶面是内核必须真正读这个 env 并在所有
 * 出站 TLS 构造点挂 checkServerIdentity。fail-closed：默认（unset/空/非 "1"）一律不放宽。
 * 语义：只跳 hostname identity，不关 rejectUnauthorized（CA chain 仍校验）。
 */
describe('LOOM_INSECURE_TLS_SKIP_HOSTNAME 内核消费', () => {
  // 与本测试相关的所有 TLS 输入 env：skip 开关 + 会让 CA/mTLS 非空的 env（隔离它们以测「仅 skip」维度）。
  const TOUCHED = [
    'LOOM_INSECURE_TLS_SKIP_HOSTNAME',
    'NODE_EXTRA_CA_CERTS',
    'LOOM_CLIENT_CERT',
    'LOOM_CLIENT_KEY',
    'LOOM_CLIENT_KEY_PASSPHRASE',
  ]
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const k of TOUCHED) {
      saved[k] = process.env[k]
      delete process.env[k]
    }
    clearMTLSCache()
    clearCACertsCache()
  })

  afterEach(() => {
    for (const k of TOUCHED) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    clearMTLSCache()
    clearCACertsCache()
  })

  describe('shouldSkipTlsHostnameCheck — fail-closed', () => {
    it('默认（unset）为 false', () => {
      expect(shouldSkipTlsHostnameCheck()).toBe(false)
    })

    it('空字符串（buildIcodeEnv 中和值）为 false', () => {
      process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = ''
      expect(shouldSkipTlsHostnameCheck()).toBe(false)
    })

    it('"1"（注入侧 opt-in 值）为 true', () => {
      process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = '1'
      expect(shouldSkipTlsHostnameCheck()).toBe(true)
    })
  })

  describe('checkServerIdentity 语义', () => {
    it('接受任意 hostname（返回 undefined，不报错）', () => {
      expect(skipHostnameCheckServerIdentity()).toBeUndefined()
    })
  })

  describe('getWebSocketTLSOptions', () => {
    it('skip off + 无 CA/mTLS → undefined（不放宽）', () => {
      expect(getWebSocketTLSOptions()).toBeUndefined()
    })

    it('skip on → 返回带 checkServerIdentity 的 options', () => {
      process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = '1'
      const opts = getWebSocketTLSOptions()
      expect(opts).toBeDefined()
      expect(opts?.checkServerIdentity).toBe(skipHostnameCheckServerIdentity)
    })
  })

  describe('getTLSFetchOptions (Bun 分支)', () => {
    it('skip off + 无 CA/mTLS → {}（不放宽）', () => {
      expect(getTLSFetchOptions()).toEqual({})
    })

    it('skip on → tls.checkServerIdentity 已挂', () => {
      process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = '1'
      const opts = getTLSFetchOptions()
      // 测试在 bun 下跑 → 走 { tls } 分支
      expect(opts.tls?.checkServerIdentity).toBe(skipHostnameCheckServerIdentity)
    })
  })

  describe('getMTLSAgent', () => {
    it('skip off + 无 CA/mTLS → undefined', () => {
      expect(getMTLSAgent()).toBeUndefined()
    })

    it('skip on → 建出 agent（即便没配 CA/mTLS，独立维度）', () => {
      process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = '1'
      clearMTLSCache()
      expect(getMTLSAgent()).toBeDefined()
    })
  })
})
