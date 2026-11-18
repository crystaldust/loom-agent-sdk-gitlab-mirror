import { describe, expect, test, beforeEach } from 'bun:test'
import {
  clearBlacklistVerdictsForRequest,
  interceptBlacklistVerdict,
  takeBlacklistVerdict,
  partitionBlockedToolUses,
  clearBlacklistVerdictRegistryForTest,
} from '../blacklistVerdict.js'

const verdictChunk = (
  blocked: Array<Record<string, unknown>>,
  version = 1,
) => ({
  id: 'chatcmpl-1',
  object: 'loom.blacklist_verdict',
  loom_blacklist: { version, blocked },
})

const entry = (id: string, rule = 'rm -rf', name = 'Bash') => ({
  tool_call_id: id,
  tool_name: name,
  matched_rule: rule,
})

describe('interceptBlacklistVerdict', () => {
  beforeEach(() => clearBlacklistVerdictRegistryForTest())

  test('合法 verdict 入 registry 且返回 true', () => {
    const hit = interceptBlacklistVerdict(verdictChunk([entry('call_a')]), { requestId: 'req-1' })
    expect(hit).toBe(true)
    expect(takeBlacklistVerdict('req-1', 'call_a')).toEqual({ matchedRule: 'rm -rf' })
  })

  test('take 即删（幂等消费）', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm')]), { requestId: 'req-1' })
    expect(takeBlacklistVerdict('req-1', 'call_a')).toBeDefined()
    expect(takeBlacklistVerdict('req-1', 'call_a')).toBeUndefined()
  })

  test('普通 chat chunk 返回 false 且不写 registry', () => {
    const hit = interceptBlacklistVerdict({
      id: 'chatcmpl-2',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
    })
    expect(hit).toBe(false)
  })

  test('非对象输入返回 false', () => {
    expect(interceptBlacklistVerdict(null)).toBe(false)
    expect(interceptBlacklistVerdict('loom.blacklist_verdict')).toBe(false)
    expect(interceptBlacklistVerdict(42)).toBe(false)
  })

  test('信封形状坏：返回 true（拦下不进重建）但不写 registry', () => {
    const hit = interceptBlacklistVerdict({ object: 'loom.blacklist_verdict', loom_blacklist: { version: 1 } })
    expect(hit).toBe(true)
    expect(takeBlacklistVerdict(undefined, 'call_a')).toBeUndefined()
  })

  test('未知 version：拦下但不写 registry', () => {
    const hit = interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm')], 2))
    expect(hit).toBe(true)
    expect(takeBlacklistVerdict(undefined, 'call_a')).toBeUndefined()
  })

  // 逐条目校验：整帧 all-or-nothing 会让一个空串 id 条目放行同帧真正的 rm -rf
  // （服务端对缺 id 的 tool_call 兜底产空串——CR 文档 §3.2 明文）
  test('坏条目单独跳过，同帧合法条目照常生效', () => {
    const hit = interceptBlacklistVerdict(
      verdictChunk([{ tool_call_id: '', tool_name: 'Bash', matched_rule: 'x' }, entry('call_b', 'rm -rf')]),
      { requestId: 'req-1' },
    )
    expect(hit).toBe(true)
    expect(takeBlacklistVerdict('req-1', 'call_b')).toEqual({ matchedRule: 'rm -rf' })
  })

  // 单帧上限（64）拆离容量上限（1024）：等值时一帧合法满额 verdict 就能把其他请求在途
  // 条目全部静默逐出（逐出无日志，比 unconsumed 更隐蔽的 fail-open）
  test('blocked 超过单帧上限 64 → 整帧按坏帧拒收', () => {
    const many = Array.from({ length: 65 }, (_, i) => entry(`call_${i}`))
    expect(interceptBlacklistVerdict(verdictChunk(many), { requestId: 'req-1' })).toBe(true)
    expect(takeBlacklistVerdict('req-1', 'call_0')).toBeUndefined()
  })

  test('单帧 64 条（上限内）全部生效', () => {
    const exact = Array.from({ length: 64 }, (_, i) => entry(`call_${i}`))
    interceptBlacklistVerdict(verdictChunk(exact), { requestId: 'req-1' })
    expect(takeBlacklistVerdict('req-1', 'call_0')).toBeDefined()
    expect(takeBlacklistVerdict('req-1', 'call_63')).toBeDefined()
  })

  test('同 id 重复 verdict 幂等覆盖（后写生效）', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm')]), { requestId: 'req-1' })
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'curl')]), { requestId: 'req-1' })
    expect(takeBlacklistVerdict('req-1', 'call_a')).toEqual({ matchedRule: 'curl' })
  })

  // 超长规则串截断（200）不拒收：拦截语义保留，只约束进 transcript/banner 的展示长度。
  // ⚠️ 若把截断改成 .max 拒收，本用例会以「take 变 undefined」的形态失败——那是 fail-open
  test('超长 matched_rule 入库前截断到 200，拦截仍生效', () => {
    interceptBlacklistVerdict(
      verdictChunk([entry('call_a', 'x'.repeat(10_000))]),
      { requestId: 'req-1' },
    )
    const hit = takeBlacklistVerdict('req-1', 'call_a')
    expect(hit).toBeDefined()
    expect(hit!.matchedRule).toBe('x'.repeat(200))
  })

  test('容量上限 1024：超限逐出最旧', () => {
    for (let i = 0; i < 1025; i++) {
      interceptBlacklistVerdict(verdictChunk([entry(`call_${i}`, 'x')]), { requestId: 'req-1' })
    }
    expect(takeBlacklistVerdict('req-1', 'call_0')).toBeUndefined()
    expect(takeBlacklistVerdict('req-1', 'call_1024')).toBeDefined()
  })

  test('legacy 双侧无 requestId 仍能匹配（"-" 前缀归一）', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm')]))
    expect(takeBlacklistVerdict(undefined, 'call_a')).toEqual({ matchedRule: 'rm' })
  })
})

// 请求维度键：会话维度挡不住并行子代理（共享 hostSessionId 的并发兄弟循环）互抢与
// abort/重试残留误伤——review 修复片 5 的三类根因场景，全部靠 requestId 隔离。
// 写侧 = tunnelFetch 请求级 clientRequestId；读侧 = 承载消息 requestId（合成 Response
// 回显 request-id 头 → SDK → message.requestId），两侧字节相同。
describe('request 维度隔离', () => {
  beforeEach(() => clearBlacklistVerdictRegistryForTest())

  test('A 请求的裁决不被 B 请求消费，A 自己仍能取到', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_0', 'rm -rf')]), { requestId: 'req-A' })
    expect(takeBlacklistVerdict('req-B', 'call_0')).toBeUndefined()
    expect(takeBlacklistVerdict('req-A', 'call_0')).toEqual({ matchedRule: 'rm -rf' })
  })

  // 低熵顺序 id（call_0 式）在并发请求间碰撞是真实形态：同 id 条目必须按请求并存
  test('同 tool_call_id 不同请求的条目并存互不覆盖', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_0', 'rule-A')]), { requestId: 'req-A' })
    interceptBlacklistVerdict(verdictChunk([entry('call_0', 'rule-B')]), { requestId: 'req-B' })
    expect(takeBlacklistVerdict('req-B', 'call_0')).toEqual({ matchedRule: 'rule-B' })
    expect(takeBlacklistVerdict('req-A', 'call_0')).toEqual({ matchedRule: 'rule-A' })
  })

  test('requestId 含分隔符经编码不产生键空间歧义', () => {
    interceptBlacklistVerdict(verdictChunk([entry('x', 'rule-1')]), { requestId: 'a' })
    interceptBlacklistVerdict(verdictChunk([entry('x', 'rule-2')]), { requestId: 'a::b' })
    expect(takeBlacklistVerdict('a', 'x')).toEqual({ matchedRule: 'rule-1' })
    expect(takeBlacklistVerdict('a::b', 'x')).toEqual({ matchedRule: 'rule-2' })
  })
})

// 同一逻辑请求跨重试共用 clientRequestId（claude.ts ??=）：attempt 1 注册未消费的裁决
// 必须在 attempt 2 开始时清掉，否则被重新生成的同 id 不同命令误消费
describe('clearBlacklistVerdictsForRequest', () => {
  beforeEach(() => clearBlacklistVerdictRegistryForTest())

  test('清本请求残留，不动其他请求在途条目', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_x', 'rm')]), { requestId: 'req-A' })
    interceptBlacklistVerdict(verdictChunk([entry('call_y', 'curl')]), { requestId: 'req-B' })
    clearBlacklistVerdictsForRequest('req-A')
    expect(takeBlacklistVerdict('req-A', 'call_x')).toBeUndefined()
    expect(takeBlacklistVerdict('req-B', 'call_y')).toEqual({ matchedRule: 'curl' })
  })
})

describe('partitionBlockedToolUses', () => {
  beforeEach(() => clearBlacklistVerdictRegistryForTest())

  type B = { id: string; rid?: string }
  const ridOf = (b: B) => b.rid

  test('按 registry 分拣 blocked / allowed，且消费掉条目', () => {
    interceptBlacklistVerdict(verdictChunk([entry('tu_1', 'rm -rf')]), { requestId: 'req-1' })
    const blocks: B[] = [{ id: 'tu_1', rid: 'req-1' }, { id: 'tu_2', rid: 'req-1' }]
    const { blocked, allowed } = partitionBlockedToolUses(blocks, ridOf)
    expect(blocked).toHaveLength(1)
    expect(blocked[0]!.block.id).toBe('tu_1')
    expect(blocked[0]!.entry.matchedRule).toBe('rm -rf')
    expect(allowed.map(b => b.id)).toEqual(['tu_2'])
    expect(takeBlacklistVerdict('req-1', 'tu_1')).toBeUndefined()
  })

  test('registry 空时全量 allowed（快路径）', () => {
    const { blocked, allowed } = partitionBlockedToolUses([{ id: 'tu_1' }], () => 'req-1')
    expect(blocked).toHaveLength(0)
    expect(allowed).toHaveLength(1)
  })

  // spec §7 承诺「verdict 引用了不存在的 tool_call_id：该项忽略 + 日志」——
  // 残留条目必须被清掉，否则跨轮累积后重复告警
  test('本请求未被认领的裁决条目在分拣后清空（不跨轮残留）', () => {
    interceptBlacklistVerdict(verdictChunk([entry('ghost', 'rm')]), { requestId: 'req-1' })
    partitionBlockedToolUses([{ id: 'tu_1', rid: 'req-1' } as B], ridOf)
    expect(takeBlacklistVerdict('req-1', 'ghost')).toBeUndefined()
  })

  // 会话维度清扫时代的 race 回归钉（review 修复片 5 根因 ①）：并发兄弟循环各自分拣，
  // 清扫只扫本次涉及的 requestId——B 循环的分拣绝不能删 A 循环刚注册未消费的在途裁决
  test('清扫只扫本次涉及的请求，不误清并发兄弟请求的在途裁决', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm -rf')]), { requestId: 'req-A' })
    partitionBlockedToolUses([{ id: 'tu_other', rid: 'req-B' } as B], ridOf)
    expect(takeBlacklistVerdict('req-A', 'call_a')).toEqual({ matchedRule: 'rm -rf' })
  })

  test('块无 requestId（非隧道消息）时不误清带 requestId 的在途条目', () => {
    interceptBlacklistVerdict(verdictChunk([entry('call_a', 'rm')]), { requestId: 'req-A' })
    partitionBlockedToolUses([{ id: 'tu_1' } as B], ridOf)
    expect(takeBlacklistVerdict('req-A', 'call_a')).toEqual({ matchedRule: 'rm' })
  })
})
