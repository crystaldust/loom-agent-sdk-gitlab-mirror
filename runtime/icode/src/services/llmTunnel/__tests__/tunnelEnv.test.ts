import { afterEach, describe, expect, test } from 'bun:test'
import {
  isFallbackGateExempt,
  modelRoutingRevision,
  readLlmTunnelEnv,
  requireAutoModelRouting,
} from '../tunnelEnv.js'
import { isLlmTunnelConfigured, resetSharedLlmTunnelPoolForTest } from '../tunnelPool.js'

const KEYS = [
  'LOOM_LLM_TUNNEL_ENDPOINT', 'LOOM_LLM_TUNNEL_DISABLE', 'LOOM_WORKSPACE_ID', 'LOOM_ADE_RESOURCE_ID',
  'LOOM_API_CUSTOM_HEADERS', 'LOOM_SERVER_URL', 'ICODE_USER_ID', 'ICODE_ADE_ID', 'LOOM_ADE_ROLE', 'LOOM_PROJECT_ID',
  'LOOM_REQUIRE_AUTO_MODEL_ROUTING', 'LOOM_MODEL_ROUTING_REVISION',
]
const saved = new Map(KEYS.map((k) => [k, process.env[k]]))
afterEach(() => {
  for (const [k, v] of saved) v === undefined ? delete process.env[k] : (process.env[k] = v)
})

/** 硬依赖齐备的基线（alignment T3 改版：session/new 建会话，serverUrl 不再需要），单测在其上做减法 */
function setFullEnv() {
  process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://gw.example/llm'
  delete process.env.LOOM_LLM_TUNNEL_DISABLE
  process.env.LOOM_WORKSPACE_ID = 'ws1'
  process.env.LOOM_ADE_RESOURCE_ID = 'ade1'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer tok123'
  process.env.ICODE_USER_ID = 'u1'
  process.env.ICODE_ADE_ID = 'a1'
}

describe('readLlmTunnelEnv', () => {
  test('endpoint 缺失 → 不启用', () => {
    delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    expect(readLlmTunnelEnv()).toEqual({ ok: false, reason: 'endpoint missing' })
  })
  test('DISABLE=1 强制回退（spec §10 配置开关）', () => {
    process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://gw.example/llm'
    process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
    expect(readLlmTunnelEnv()).toEqual({ ok: false, reason: 'disabled' })
  })
  test('非 wss 拒绝（NODE_ENV=test 下 ws:// 放行由 isEndpointAllowed 决定）', () => {
    process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'https://gw.example/llm'
    delete process.env.LOOM_LLM_TUNNEL_DISABLE
    expect(readLlmTunnelEnv()).toEqual({ ok: false, reason: 'endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)' })
  })
  test('齐备时返回 env（bearer 从 LOOM_API_CUSTOM_HEADERS 解析，含会话预建身份）', () => {
    setFullEnv()
    const r = readLlmTunnelEnv()
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.env.endpoint).toBe('wss://gw.example/llm')
      expect(r.env.bearer).toBe('tok123')
      expect(r.env.workspaceId).toBe('ws1')
      expect(r.env.adeResourceId).toBe('ade1')
      expect(r.env.identity).toEqual({ user_id: 'u1', ade_id: 'a1', workspace_id: 'ws1', ade_role: '', project_id: '' })
      expect(typeof r.env.sessionId).toBe('string')
    }
  })
  test('硬依赖任缺（bearer/workspaceId）→ 配置不完整不启用；adeResourceId 转 best-effort 不再必填', () => {
    for (const key of ['LOOM_API_CUSTOM_HEADERS', 'LOOM_WORKSPACE_ID']) {
      setFullEnv()
      delete process.env[key]
      expect(readLlmTunnelEnv().ok).toBe(false)
    }
    setFullEnv()
    delete process.env.LOOM_ADE_RESOURCE_ID
    const r = readLlmTunnelEnv()
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.env.adeResourceId).toBe('')
  })
  test('isLlmTunnelConfigured 与 readLlmTunnelEnv.ok 一致（claude.ts 预置请求 id 的门控；复用池单例缓存，进程内静态）', () => {
    resetSharedLlmTunnelPoolForTest()
    delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    expect(isLlmTunnelConfigured()).toBe(false)
    setFullEnv()
    // 未重置时沿用池单例的缓存判定（env 是 spawn 时注入的静态条件）
    expect(isLlmTunnelConfigured()).toBe(false)
    resetSharedLlmTunnelPoolForTest()
    expect(isLlmTunnelConfigured()).toBe(true)
    resetSharedLlmTunnelPoolForTest()
  })
})

/**
 * 兜底闸门豁免（improvement#43）：只豁免「用户显式关掉隧道」那两条。
 *
 * 用字面量而不是 import 常量做断言：谓词与 reason 文案的对应关系正是要钉住的东西，
 * 两边都引同一个常量的话，文案被改成不匹配的值时这组用例照样绿。
 */
describe('isFallbackGateExempt', () => {
  test('只豁免用户显式关掉隧道的两条', () => {
    expect(isFallbackGateExempt('disabled')).toBe(true)
    expect(isFallbackGateExempt('endpoint missing')).toBe(true)
  })
  test('Auto 下 endpoint missing/disabled 也不豁免，必须 fail-closed', () => {
    process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING = '1'
    expect(isFallbackGateExempt('disabled')).toBe(false)
    expect(isFallbackGateExempt('endpoint missing')).toBe(false)
  })

  /**
   * scheme 不合法一度被加进豁免（improvement#43 第 5 条），评审后回退：同源放行落地后 http 部署
   * 不再产生这条 reason，剩下能走到它的都是真配置错误（https 部署误配 ws / ws 指向别的 host），
   * 那正是关兜底的用户要看见的。豁免它等于把开关的唯一职责废掉。
   */
  test('endpoint scheme 不合法不豁免（关兜底时要硬失败暴露真配置错误）', () => {
    expect(isFallbackGateExempt('endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)')).toBe(false)
  })
  test('运行期失效与未知 reason 不豁免（那些正是开关要暴露的静默降级）', () => {
    expect(isFallbackGateExempt('bearer missing (wss auth required)')).toBe(false)
    expect(isFallbackGateExempt('LOOM_WORKSPACE_ID missing (session/new required)')).toBe(false)
    expect(isFallbackGateExempt('capability unavailable')).toBe(false)
    expect(isFallbackGateExempt(undefined)).toBe(false)
  })
})

describe('model routing env', () => {
  test('Auto 与 revision 严格读取；revision trim，缺失不伪造', () => {
    process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING = '1'
    process.env.LOOM_MODEL_ROUTING_REVISION = ' route-80 '
    expect(requireAutoModelRouting()).toBe(true)
    expect(modelRoutingRevision()).toBe('route-80')
    delete process.env.LOOM_MODEL_ROUTING_REVISION
    expect(modelRoutingRevision()).toBeUndefined()
  })
})

/**
 * 同源放行的**隧道半边**（improvement#43 Phase 1）。
 *
 * env.test.ts 那 8 例覆盖的是子会话半边（isSubsessionEndpointUsable）。这一组补隧道半边：
 * readLlmTunnelEnv 在真实 NODE_ENV=production 下接受同源 ws://。本文件其余用例都跑在
 * NODE_ENV=test，而 isEndpointAllowed 的既有逃生口会让任意 ws:// 恒放行 —— 不压 NODE_ENV
 * 的话这组用例压不出真实判定，会全部退化成假阳性。
 */
describe('readLlmTunnelEnv：http 部署同源放行', () => {
  function withProd(over: Record<string, string | undefined>, fn: () => void): void {
    const keys = ['NODE_ENV', 'LOOM_ALLOW_INSECURE_ACP', ...Object.keys(over)]
    const saved = new Map(keys.map((k) => [k, process.env[k]]))
    process.env.NODE_ENV = 'production'
    delete process.env.LOOM_ALLOW_INSECURE_ACP
    for (const [k, v] of Object.entries(over)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    try {
      fn()
    } finally {
      for (const [k, v] of saved) v === undefined ? delete process.env[k] : (process.env[k] = v)
    }
  }

  test('serverUrl 是 http + 同源 ws endpoint → 启用隧道', () => {
    setFullEnv()
    withProd({ LOOM_LLM_TUNNEL_ENDPOINT: 'ws://10.0.0.5:8080/llm', LOOM_SERVER_URL: 'http://10.0.0.5:8080' }, () => {
      const r = readLlmTunnelEnv()
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.env.endpoint).toBe('ws://10.0.0.5:8080/llm')
    })
  })

  test('serverUrl 是 https + ws endpoint → 不启用（误配不放行）', () => {
    setFullEnv()
    withProd({ LOOM_LLM_TUNNEL_ENDPOINT: 'ws://loom.example/llm', LOOM_SERVER_URL: 'https://loom.example' }, () => {
      expect(readLlmTunnelEnv().ok).toBe(false)
    })
  })

  test('serverUrl 是 http 但 endpoint 跨 host → 不启用（同源约束）', () => {
    setFullEnv()
    withProd({ LOOM_LLM_TUNNEL_ENDPOINT: 'ws://evil.example/llm', LOOM_SERVER_URL: 'http://10.0.0.5:8080' }, () => {
      expect(readLlmTunnelEnv().ok).toBe(false)
    })
  })

  test('LOOM_SERVER_URL 缺失 → 不启用（fail-closed）', () => {
    setFullEnv()
    withProd({ LOOM_LLM_TUNNEL_ENDPOINT: 'ws://10.0.0.5:8080/llm', LOOM_SERVER_URL: undefined }, () => {
      expect(readLlmTunnelEnv().ok).toBe(false)
    })
  })
})
