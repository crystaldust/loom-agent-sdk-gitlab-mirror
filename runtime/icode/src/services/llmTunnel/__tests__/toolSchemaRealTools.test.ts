import { describe, expect, test } from 'bun:test'
import { zodToJsonSchema } from '../../../utils/zodToJsonSchema.js'
import { __resetToolSchemaDialectCacheForTest, anthropicToOpenAiRequest } from '../outbound.js'
import { findLws1Violations, normalizeToolSchema } from '../toolSchemaDialect.js'
import { pinnedBaseTools } from './fixtures/productionTools.js'

/**
 * 真实内置工具集的合规断言 —— 不靠手写 fixture。
 *
 * 用全量工具集而不是 `getTools(permissionContext)`：后者按权限与 feature flag 过滤，
 * 会漏掉当前部署没开、别的部署会开的工具，而那些工具在别的部署里就是线上 400。
 *
 * 走 `pinnedBaseTools()` 而不是裸 `getAllBaseTools()`：后者的返回依赖 env 与进程状态，
 * 下面那个下界断言会在没开 agent teams 的开发机上恒红（见 fixture 的模块注释）。
 * 这里要的是**含** TestingPermission 的版本 —— 合规断言应当覆盖它。
 *
 * 产物形状与真实上 wire 的完全一致：`utils/api.ts:160` 与 `entrypoints/mcp.ts:90` 走的都是
 * 同一个 `zodToJsonSchema(tool.inputSchema)`。
 */
const TOOLS = pinnedBaseTools()

/**
 * 2026-08-05 实测基线。低于它说明工具被意外过滤掉了，测试会空转成假绿。
 *
 * 用下界而不是等值：新增工具是常态，不该每次都来改这个数；「少了」才是要抓的。
 * 门控输入已由 `pinnedBaseTools()` 钉死，所以这个下界在所有开发机上口径一致。
 */
const MIN_EXPECTED_TOOLS = 28

describe('内置工具集 LWS-1 合规', () => {
  test(`覆盖度闸：至少 ${MIN_EXPECTED_TOOLS} 个工具（防 getAllBaseTools 返回空数组时测试空转假绿）`, () => {
    expect(TOOLS.length).toBeGreaterThanOrEqual(MIN_EXPECTED_TOOLS)
  })

  /**
   * 反证闸：原始产物必须**确实违规**。
   *
   * 没有这条的话，「归一化后零违规」在归一化器被改成恒等函数、或 zod 换成直接产 LWS-1 的
   * 版本时依然全绿 —— 全绿但什么都没验证。2026-08-05 实测：28/28 全违规，SendMessage 命中
   * 条款 2/4/5/9（无 type 的中间层 / oneOf / 组合器嵌组合器 / $schema）。
   */
  test('反证闸：归一化前的原始产物确实违规（否则上面的零违规断言是空转）', () => {
    const violating = TOOLS.filter(
      (t) => findLws1Violations(zodToJsonSchema((t as { inputSchema: never }).inputSchema)).length > 0,
    )
    expect(violating.length).toBe(TOOLS.length)

    const sendMessage = TOOLS.find((t) => (t as { name: string }).name === 'SendMessage')
    expect(sendMessage).toBeDefined()
    const clauses = findLws1Violations(
      zodToJsonSchema((sendMessage as { inputSchema: never }).inputSchema),
    ).map((v) => v.clause)
    expect(new Set(clauses)).toEqual(new Set([2, 4, 5, 9]))
  })

  // 逐工具单独 assert（不在 for 循环里塞一个总 expect）：失败时直接看出是哪个工具
  for (const tool of TOOLS) {
    const name = (tool as { name: string }).name

    test(`${name} 归一化后零违规`, () => {
      const raw = zodToJsonSchema((tool as { inputSchema: never }).inputSchema)
      const { schema } = normalizeToolSchema(raw)
      expect(findLws1Violations(schema)).toEqual([])
    })

    test(`${name} 幂等`, () => {
      const raw = zodToJsonSchema((tool as { inputSchema: never }).inputSchema)
      const once = normalizeToolSchema(raw).schema
      expect(JSON.stringify(normalizeToolSchema(once).schema)).toBe(JSON.stringify(once))
    })
  }
})

describe('内置工具集规则命中分布', () => {
  /**
   * 与设计 §2.3 的实测违规分布对账。这条会在 zod 升级导致产物形态漂移时第一时间打红 ——
   * 比「归一化后零违规」更敏感：后者在 zod 不再产出 oneOf 时依然全绿，而那意味着
   * 我们对 SendMessage 那条路径的覆盖已经悄悄失效了。
   */
  test('分布与设计 §2.3 实测表一致', () => {
    const agg: Record<string, number> = {}
    for (const tool of TOOLS) {
      const raw = zodToJsonSchema((tool as { inputSchema: never }).inputSchema)
      for (const [rule, count] of Object.entries(normalizeToolSchema(raw).hits)) {
        agg[rule] = (agg[rule] ?? 0) + count
      }
    }
    expect(agg['r1.meta']).toBe(TOOLS.length) // 28/28 工具都带 $schema
    expect(agg['r5.drop-empty']).toBe(1) // ExitPlanMode 的 .passthrough()
    expect(agg['r7.add-properties']).toBe(2) // AskUserQuestion 的两个 record 字段
    expect(agg['r4.oneof-to-anyof']).toBe(1) // SendMessage 的嵌套 union
    expect(agg['r4.flatten']).toBe(1) // 同上，中间层被拍平

    // 语义有损的规则在内置工具上必须一条都不命中 —— 命中即说明我们在给自己的工具丢约束
    for (const lossy of [
      'r0.root-replaced',
      'r2.bool-false-prop',
      'r4.drop-conditional',
      'r4.allof-non-object',
      'r6.unresolvable',
      'r6.strip-siblings',
      'r8.any-fallback',
      'r7.max-depth',
      'r7.max-nodes',
    ]) {
      expect(agg[lossy] ?? 0).toBe(0)
    }
  })

  test('R9 保留项没被误删：const / format / default / propertyNames 仍在产物里', () => {
    const byName = new Map(TOOLS.map((t) => [(t as { name: string }).name, t]))
    const dump = (name: string): string => {
      const tool = byName.get(name)
      if (!tool) return ''
      return JSON.stringify(normalizeToolSchema(zodToJsonSchema((tool as { inputSchema: never }).inputSchema)).schema)
    }
    expect(dump('SendMessage')).toContain('"const"')
    expect(dump('WebFetch')).toContain('"format"')
    expect(dump('Edit')).toContain('"default"')
    expect(dump('AskUserQuestion')).toContain('"propertyNames"')
    // additionalProperties:false 是 OpenAI strict 常规写法，必须原样保留
    expect(dump('Bash')).toContain('"additionalProperties":false')
  })
})

/**
 * 端到端 wire 形状：真实工具集**经完整出向转换**后的 `tools[].function.parameters` 必须全部合规。
 *
 * 与上面那组的区别：上面测的是 `normalizeToolSchema` 这个纯函数，这里测的是
 * `anthropicToOpenAiRequest` 实际产出的报文体 —— 接线漏了、逃生口默认值反了、记忆化返回了
 * 未归一化的旧值，只有这一组能抓到。这是不依赖真机的最贴近 wire 的验证。
 */
describe('出向转换产物的 wire 形状', () => {
  const REQ = {
    model: 'kimi-k3',
    messages: [{ role: 'user', content: 'hi' }],
    tools: TOOLS.map((t) => ({
      name: (t as { name: string }).name,
      description: 'd',
      input_schema: zodToJsonSchema((t as { inputSchema: never }).inputSchema),
    })),
  }

  test('每个工具的 function.parameters 都零违规', () => {
    const out = anthropicToOpenAiRequest(REQ)
    const tools = out.tools as Array<{ function: { name: string; parameters: unknown } }>
    expect(tools).toHaveLength(TOOLS.length)
    for (const t of tools) {
      expect(findLws1Violations(t.function.parameters), `工具 ${t.function.name} 上 wire 的 parameters 不合规`).toEqual([])
    }
  })

  test('整份报文里不残留 $schema / oneOf / definitions（moonshot 的三个直接触发点）', () => {
    const wire = JSON.stringify(anthropicToOpenAiRequest(REQ).tools)
    expect(wire).not.toContain('"$schema"')
    expect(wire).not.toContain('"oneOf"')
    expect(wire).not.toContain('"definitions"')
  })

  test('字节稳定：同一份 tools 两次转换全等（prompt caching 依赖这条）', () => {
    expect(JSON.stringify(anthropicToOpenAiRequest(REQ))).toBe(JSON.stringify(anthropicToOpenAiRequest(REQ)))
  })

  test('反证：关掉方言开关后，同一份报文确实带着违规上 wire', () => {
    const prev = process.env.LOOM_TOOL_SCHEMA_DIALECT
    process.env.LOOM_TOOL_SCHEMA_DIALECT = 'off'
    __resetToolSchemaDialectCacheForTest()
    try {
      const tools = anthropicToOpenAiRequest(REQ).tools as Array<{ function: { parameters: unknown } }>
      const violating = tools.filter((t) => findLws1Violations(t.function.parameters).length > 0)
      expect(violating.length).toBe(TOOLS.length)
    } finally {
      if (prev === undefined) delete process.env.LOOM_TOOL_SCHEMA_DIALECT
      else process.env.LOOM_TOOL_SCHEMA_DIALECT = prev
      __resetToolSchemaDialectCacheForTest()
    }
  })
})
