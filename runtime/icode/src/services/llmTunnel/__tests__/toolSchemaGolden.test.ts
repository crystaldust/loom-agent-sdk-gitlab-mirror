import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { getAllBaseTools } from '../../../tools.js'
import { zodToJsonSchema } from '../../../utils/zodToJsonSchema.js'
import { normalizeToolSchema } from '../toolSchemaDialect.js'
import { BUILTIN_TOOLS_GOLDEN } from './fixtures/builtinToolsGolden.js'
import { productionBaseTools } from './fixtures/productionTools.js'

const GOLDEN_PATH = join(import.meta.dir, 'fixtures', 'builtinToolsGolden.ts')

/** 与 fixtures/builtinToolsGolden.ts 顶部的注释块保持一致（重生成时整体重写） */
const GOLDEN_HEADER = `/**
 * 29 个内置工具归一化后的 golden 产物。**生成物，不要手改。**
 *
 * 重生成：\`LOOM_UPDATE_GOLDEN=1 <bun> test src/services/llmTunnel/__tests__/toolSchemaGolden.test.ts\`
 * （cwd 为 resources/icode，bun 用 resources/bin/<platform>/bun）
 *
 * 为什么用提交进仓的常量而不是 toMatchSnapshot()：全内核零处使用 bun 快照，引入它等于新开一套
 * 需要维护的 __snapshots__ 产物；而 golden 的全部价值在于**规则改动时的 diff 能在 MR 里被 review**，
 * 快照文件在 review 时通常被划过去。
 *
 * 这份钉的是「归一化后」的产物。「归一化前」的形态漂移由 toolSchemaRealTools.test.ts 的
 * 命中分布断言与反证闸负责。
 */
export const BUILTIN_TOOLS_GOLDEN: Record<string, unknown> = `

function currentGolden(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const tool of productionBaseTools()) {
    out[(tool as { name: string }).name] = normalizeToolSchema(
      zodToJsonSchema((tool as { inputSchema: never }).inputSchema),
    ).schema
  }
  return out
}

describe('内置工具归一化产物 golden', () => {
  test('与提交进仓的 golden 逐字节一致', () => {
    const current = currentGolden()

    if (process.env.LOOM_UPDATE_GOLDEN === '1') {
      writeFileSync(GOLDEN_PATH, `${GOLDEN_HEADER}${JSON.stringify(current, null, 2)}\n`, 'utf8')
      return
    }

    // 断 JSON 字节而不只断深等：键序漂移打不红深等断言，却会击穿 prompt caching
    expect(JSON.stringify(current, null, 2)).toBe(JSON.stringify(BUILTIN_TOOLS_GOLDEN, null, 2))
  })

  /**
   * 断**工具名集合**而不是只断个数：个数不等时 `expect(28).toBe(26)` 什么线索都不给，而
   * 「工具集漂移」最常见的两个原因（新增了工具 / 某个门控在本机是关的）看一眼名字就能分辨。
   * 后者的处置写在 fixtures/productionTools.ts 的模块注释里 —— 加一条 pin，别放宽断言。
   */
  test('golden 覆盖全部工具（防生成时工具集被过滤后钉了个残缺基线）', () => {
    const current = productionBaseTools().map((t) => (t as { name: string }).name).sort()
    expect(current).toEqual(Object.keys(BUILTIN_TOOLS_GOLDEN).sort())
  })

  /**
   * 钉住 productionBaseTools() 存在的理由：bun test 下 NODE_ENV=test，`tools.ts:237` 会额外挂
   * TestingPermissionTool。哪天这条门控没了，这个过滤就是多余的死代码，应当连同 fixture 一起删。
   */
  test('过滤器的前提仍成立：测试环境下 TestingPermission 确实存在且已被剔除', () => {
    expect(getAllBaseTools().map((t) => (t as { name: string }).name)).toContain('TestingPermission')
    expect(productionBaseTools().map((t) => (t as { name: string }).name)).not.toContain(
      'TestingPermission',
    )
  })

  /**
   * 钉住门控 pin 真的在起作用（否则 fixture 里那套 env 保存/还原是死代码，而 golden 会在
   * 「恰好本机开了 agent teams」时继续假绿）。
   *
   * 判据选 TeamCreate：它是 2026-08-05 真实踩过的那条 —— golden 在开了 teams 的机器上生成，
   * 在没开的机器上三条断言一起红。
   */
  test('门控 pin 生效：没开 agent teams 的机器上 TeamCreate 也在集合里', () => {
    const saved = process.env.LOOM_EXPERIMENTAL_AGENT_TEAMS
    const savedUserType = process.env.USER_TYPE
    delete process.env.LOOM_EXPERIMENTAL_AGENT_TEAMS
    delete process.env.USER_TYPE
    try {
      expect(productionBaseTools().map((t) => (t as { name: string }).name)).toContain('TeamCreate')
    } finally {
      if (saved === undefined) delete process.env.LOOM_EXPERIMENTAL_AGENT_TEAMS
      else process.env.LOOM_EXPERIMENTAL_AGENT_TEAMS = saved
      if (savedUserType === undefined) delete process.env.USER_TYPE
      else process.env.USER_TYPE = savedUserType
    }
  })
})
