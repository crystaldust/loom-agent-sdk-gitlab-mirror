import { describe, expect, test } from 'bun:test'
import {
  ANNOTATION_KEYS_VALIDATOR,
  findLws1Violations,
} from '../toolSchemaDialect.js'

/** 只取条款号，断言更稳（message 文案可改） */
function clauses(schema: unknown): number[] {
  return findLws1Violations(schema).map((v) => v.clause)
}

function paths(schema: unknown, clause: number): string[] {
  return findLws1Violations(schema)
    .filter((v) => v.clause === clause)
    .map((v) => v.path)
}

/** 合规基线：后续用例在它上面改一处，确保反例只差那一处 */
const OK = { type: 'object', properties: {}, additionalProperties: false }

describe('findLws1Violations 条款 1 布尔 schema 节点', () => {
  test('properties 下的布尔节点违规', () => {
    expect(clauses({ type: 'object', properties: { a: true } })).toContain(1)
  })

  test('items 位的布尔节点违规', () => {
    expect(
      clauses({ type: 'object', properties: { a: { type: 'array', items: false } } }),
    ).toContain(1)
  })

  test('additionalProperties: false 豁免（R5 / R9 要求原样保留）', () => {
    expect(findLws1Violations(OK)).toEqual([])
  })

  test('additionalProperties: true 不豁免（R5 要求删键）', () => {
    expect(clauses({ type: 'object', properties: {}, additionalProperties: true })).toContain(1)
  })
})

describe('findLws1Violations 条款 2 节点必有承载', () => {
  test('空节点违规', () => {
    expect(clauses({ type: 'object', properties: { a: {} } })).toContain(2)
    expect(paths({ type: 'object', properties: { a: {} } }, 2)).toEqual(['/properties/a'])
  })

  test('只有校验关键字、无 type 违规', () => {
    expect(clauses({ type: 'object', properties: { a: { minLength: 1 } } })).toContain(2)
  })

  test('组合器 + 非注解兄弟键（不算纯组合器）违规', () => {
    expect(
      clauses({
        type: 'object',
        properties: { a: { anyOf: [{ type: 'string' }], minLength: 1 } },
      }),
    ).toContain(2)
  })

  test('纯组合器 + 注解键合规', () => {
    expect(
      findLws1Violations({
        type: 'object',
        properties: { a: { description: 'd', anyOf: [{ type: 'string' }, { type: 'null' }] } },
      }),
    ).toEqual([])
  })
})

describe('findLws1Violations 条款 3 type 单值', () => {
  test('type 为数组违规', () => {
    expect(clauses({ type: 'object', properties: { a: { type: ['string', 'null'] } } })).toContain(3)
  })
})

describe('findLws1Violations 条款 4 只用 anyOf', () => {
  test.each(['oneOf', 'allOf'])('%s 违规', (key) => {
    expect(
      clauses({ type: 'object', properties: { a: { [key]: [{ type: 'string' }] } } }),
    ).toContain(4)
  })

  test.each(['not', 'if', 'then', 'else'])('%s 违规', (key) => {
    expect(
      clauses({ type: 'object', properties: { a: { type: 'string', [key]: { type: 'null' } } } }),
    ).toContain(4)
  })

  test.each(['dependentSchemas', 'dependentRequired'])('%s 违规（与 R4.8 对齐）', (key) => {
    expect(clauses({ type: 'object', properties: {}, [key]: {} })).toContain(4)
  })
})

describe('findLws1Violations 条款 5 anyOf 形状', () => {
  test('父级并列 type 违规', () => {
    expect(
      clauses({ type: 'object', properties: { a: { type: 'string', anyOf: [{ type: 'string' }] } } }),
    ).toContain(5)
  })

  test('分支自身是纯组合器违规（SendMessage 实测形态）', () => {
    const v = findLws1Violations({
      type: 'object',
      properties: {
        message: { anyOf: [{ type: 'string' }, { oneOf: [{ type: 'object', properties: {} }] }] },
      },
    })
    expect(v.map((x) => x.clause)).toContain(5)
    expect(v.filter((x) => x.clause === 5).map((x) => x.path)).toEqual([
      '/properties/message/anyOf/1',
    ])
  })

  test('扁平的 anyOf 合规', () => {
    expect(
      findLws1Violations({
        type: 'object',
        properties: { a: { anyOf: [{ type: 'string' }, { type: 'number' }] } },
      }),
    ).toEqual([])
  })
})

describe('findLws1Violations 条款 6 $ref', () => {
  test('非 #/$defs/ 前缀违规', () => {
    expect(
      clauses({ type: 'object', properties: { a: { $ref: '#/definitions/x' } }, $defs: {} }),
    ).toContain(6)
  })

  test('$ref 带 description 兄弟键违规（注解键不豁免）', () => {
    expect(
      clauses({
        type: 'object',
        properties: { a: { $ref: '#/$defs/x', description: 'd' } },
        $defs: { x: { type: 'string' } },
      }),
    ).toContain(6)
  })

  test('纯 $ref 合规', () => {
    expect(
      findLws1Violations({
        type: 'object',
        properties: { a: { $ref: '#/$defs/x' } },
        $defs: { x: { type: 'string' } },
      }),
    ).toEqual([])
  })
})

describe('findLws1Violations 条款 7 object 必带 properties', () => {
  test('record 形态（无 properties）违规', () => {
    expect(
      clauses({
        type: 'object',
        properties: {
          answers: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { type: 'string' } },
        },
      }),
    ).toContain(7)
  })

  test('补上 properties 后合规', () => {
    expect(
      findLws1Violations({
        type: 'object',
        properties: {
          answers: {
            type: 'object',
            properties: {},
            propertyNames: { type: 'string' },
            additionalProperties: { type: 'string' },
          },
        },
      }),
    ).toEqual([])
  })
})

describe('findLws1Violations 条款 8 根节点', () => {
  // ⚠️ 值包一层：bun 的 test.each 遇到数组元素会展开成多参，裸传 [] 会让回调的形参被当成
  // done 回调，整条用例挂到超时（不是断言失败，很难看出根因）。
  test.each([[{ v: true }], [{ v: false }], [{ v: null }], [{ v: 'x' }], [{ v: 42 }], [{ v: [] }]])(
    '非对象根 %p 违规且不抛',
    ({ v }) => {
      expect(clauses(v)).toContain(8)
    },
  )

  test('根为布尔时条款 1 与条款 8 同时报（删无可删，必须整体替换）', () => {
    expect(new Set(clauses(true))).toEqual(new Set([1, 8]))
  })

  test('根是组合器违规', () => {
    expect(clauses({ anyOf: [{ type: 'object', properties: {} }] })).toContain(8)
  })

  test('根缺 type 违规', () => {
    expect(clauses({ properties: {} })).toContain(8)
  })
})

describe('findLws1Violations 条款 9 元关键字', () => {
  test.each(['$schema', '$comment'])('%s 违规', (key) => {
    expect(clauses({ type: 'object', properties: {}, [key]: 'x' })).toContain(9)
  })

  test('definitions 违规（定义须收敛到根 $defs）', () => {
    expect(clauses({ type: 'object', properties: {}, definitions: {} })).toContain(9)
  })
})

describe('findLws1Violations 通用行为', () => {
  test('深层违规 path 精确', () => {
    const v = findLws1Violations({
      type: 'object',
      properties: { a: { type: 'array', items: { anyOf: [{ type: 'string' }, {}] } } },
    })
    expect(v.filter((x) => x.clause === 2).map((x) => x.path)).toEqual([
      '/properties/a/items/anyOf/1',
    ])
  })

  test('多违规一次全报，不是报第一条就停', () => {
    const v = findLws1Violations({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { a: {}, b: { oneOf: [{ type: 'string' }] } },
    })
    expect(new Set(v.map((x) => x.clause))).toEqual(new Set([9, 2, 4]))
  })

  test('每条违规都带可解释 message（不只说 invalid）', () => {
    for (const v of findLws1Violations({ type: 'object', properties: { a: {} } })) {
      expect(v.message.length).toBeGreaterThan(10)
      expect(v.message).toContain('LWS-1')
    }
  })

  test('对象自引用不死循环', () => {
    const node: Record<string, unknown> = { type: 'object' }
    node.properties = { self: node }
    expect(() => findLws1Violations(node)).not.toThrow()
  })

  test('合规文档零违规（含 $defs 与嵌套）', () => {
    expect(
      findLws1Violations({
        type: 'object',
        properties: {
          a: { type: 'string', enum: ['x'], description: 'd' },
          b: { type: 'array', items: { $ref: '#/$defs/n' } },
          c: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
        required: ['a'],
        additionalProperties: false,
        $defs: {
          n: { type: 'object', properties: { k: { type: 'string' } }, additionalProperties: false },
        },
      }),
    ).toEqual([])
  })
})

describe('注解关键字常量', () => {
  test('校验器侧常量覆盖设计 §5 列出的七个', () => {
    expect([...ANNOTATION_KEYS_VALIDATOR].sort()).toEqual(
      ['default', 'deprecated', 'description', 'examples', 'readOnly', 'title', 'writeOnly'].sort(),
    )
  })
})
