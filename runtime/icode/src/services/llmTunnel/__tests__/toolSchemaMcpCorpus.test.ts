import { describe, expect, test } from 'bun:test'
import { findLws1Violations, normalizeToolSchema } from '../toolSchemaDialect.js'

/**
 * 第三方 MCP server 的 `inputSchema` 语料。
 *
 * 为什么必须单列：MCP 工具的 schema 是第三方写的，draft 版本与写法风格全不可控，走的是
 * `utils/api.ts:158` 的 `tool.inputJSONSchema` 直传（不经 zod），会出现内置工具永远产不出的形态。
 * kimi 官方 issue 里报的主要就是这个场景。
 *
 * 语料内联而不落 JSON 文件：bun test 读同目录 JSON 要额外配置，且内联能给每份写清「取自哪类
 * server / 复现哪种方言」。
 */
const CORPUS: Array<{ name: string; schema: unknown }> = [
  {
    name: 'draft-07 + #/definitions/（TypeScript json-schema 生成器的典型产物）',
    schema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        query: { $ref: '#/definitions/Query' },
        limit: { type: 'integer', default: 10 },
      },
      required: ['query'],
      definitions: {
        Query: {
          type: 'object',
          properties: { text: { type: 'string' }, nested: { $ref: '#/definitions/Query' } },
          required: ['text'],
        },
      },
    },
  },
  {
    name: 'type 数组形式（TS 的 string | null 直译）',
    schema: {
      type: 'object',
      properties: {
        cursor: { type: ['string', 'null'], description: '分页游标', minLength: 1 },
        flags: { type: ['array', 'null'], items: { type: 'string' } },
      },
    },
  },
  {
    name: '布尔 schema 节点（additionalProperties:true + 属性置 false）',
    schema: {
      type: 'object',
      properties: { keep: { type: 'string' }, banned: false },
      required: ['keep', 'banned'],
      additionalProperties: true,
    },
  },
  {
    name: 'allOf 组合（OpenAPI 风格的 schema 复用）',
    schema: {
      type: 'object',
      properties: {
        payload: {
          allOf: [
            { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
            { type: 'object', properties: { ts: { type: 'number' } }, additionalProperties: false },
          ],
        },
      },
    },
  },
  {
    name: '外部 $ref（跨文档引用，客户端无从解析）',
    schema: {
      type: 'object',
      properties: { cfg: { $ref: 'https://example.com/schemas/config.json#/Config' } },
    },
  },
  {
    name: 'OpenAPI 风格 #/components/schemas/',
    schema: {
      type: 'object',
      properties: { item: { $ref: '#/components/schemas/Item', description: '条目' } },
      components: { schemas: { Item: { type: 'object', properties: { sku: { type: 'string' } } } } },
    },
  },
  {
    name: '根缺 type（只写了 properties）',
    schema: { properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: '无约束字段（z.any() 等价物）与条件关键字',
    schema: {
      type: 'object',
      properties: {
        payload: {},
        mode: { enum: ['fast', 1, null] },
        guarded: { type: 'string', not: { const: 'forbidden' } },
      },
      if: { properties: { mode: { const: 'fast' } } },
      then: { required: ['payload'] },
    },
  },
  {
    name: 'record 形态（无 properties 的 object）+ patternProperties',
    schema: {
      type: 'object',
      properties: {
        env: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { type: 'string' } },
        headers: { type: 'object', patternProperties: { '^X-': { type: 'string' } } },
      },
    },
  },
  {
    name: 'tuple（prefixItems）与嵌套 $defs 指针',
    schema: {
      type: 'object',
      properties: {
        range: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }] },
        node: { $ref: '#/properties/tree/$defs/Node' },
        tree: {
          type: 'object',
          properties: {},
          $defs: { Node: { type: 'object', properties: { child: { $ref: '#/properties/tree/$defs/Node' } } } },
        },
      },
    },
  },
]

describe('第三方 MCP schema 语料', () => {
  for (const { name, schema } of CORPUS) {
    test(`${name} → 归一化后零违规`, () => {
      const { schema: out } = normalizeToolSchema(schema)
      expect(findLws1Violations(out)).toEqual([])
    })

    test(`${name} → 幂等`, () => {
      const once = normalizeToolSchema(schema).schema
      expect(JSON.stringify(normalizeToolSchema(once).schema)).toBe(JSON.stringify(once))
    })

    test(`${name} → 不修改入参`, () => {
      const before = JSON.stringify(schema)
      normalizeToolSchema(schema)
      expect(JSON.stringify(schema)).toBe(before)
    })
  }

  test('覆盖度闸：语料至少覆盖内置工具产不出的 8 类形态', () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(8)
  })

  /** 反证闸：每份语料原始态都必须违规，否则「归一化后零违规」是空转（同 toolSchemaRealTools 的那条） */
  test('反证闸：每份语料的原始态都确实违规', () => {
    for (const { name, schema } of CORPUS) {
      expect(
        findLws1Violations(schema).length,
        `语料「${name}」原始态零违规 —— 它没在测任何东西，换一份能复现目标方言的`,
      ).toBeGreaterThan(0)
    }
  })

  test('draft-07 递归引用：definitions 被提升到 $defs 且递归保 $ref', () => {
    const out = normalizeToolSchema(CORPUS[0]!.schema).schema
    expect('definitions' in out).toBe(false)
    expect((out.properties as Record<string, { $ref: string }>).query.$ref).toBe('#/$defs/Query')
    expect(out.$defs).toHaveProperty('Query')
  })

  test('外部 $ref 走 ANY_SCHEMA 兜底而不是把整个工具废掉', () => {
    const { schema, hits } = normalizeToolSchema(CORPUS[4]!.schema)
    expect(hits['r6.unresolvable']).toBe(1)
    expect((schema.properties as Record<string, { anyOf?: unknown[] }>).cfg.anyOf).toHaveLength(6)
  })

  test('#/components/schemas/ 能解析、不被当外部引用丢弃', () => {
    const { schema, hits } = normalizeToolSchema(CORPUS[5]!.schema)
    expect(hits['r6.unresolvable']).toBeUndefined()
    // 非递归 + 带 description 兄弟键 → 内联展开，产物无 $ref
    const item = (schema.properties as Record<string, Record<string, unknown>>).item
    expect(item.$ref).toBeUndefined()
    expect(item.description).toBe('条目')
    expect(item.type).toBe('object')
  })

  test('布尔节点：属性 false 被删且 required 同步剔除，additionalProperties:true 被删', () => {
    const out = normalizeToolSchema(CORPUS[2]!.schema).schema
    expect(Object.keys(out.properties as object)).toEqual(['keep'])
    expect(out.required).toEqual(['keep'])
    expect('additionalProperties' in out).toBe(false)
  })
})
