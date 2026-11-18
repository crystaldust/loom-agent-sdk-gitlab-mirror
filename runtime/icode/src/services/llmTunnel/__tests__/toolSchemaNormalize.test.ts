import { describe, expect, test } from 'bun:test'
import {
  ANY_SCHEMA,
  ANNOTATION_KEYS_NORMALIZER,
  ANNOTATION_KEYS_VALIDATOR,
  findLws1Violations,
  normalizeToolSchema,
  SCHEMA_SLOTS,
} from '../toolSchemaDialect.js'

/** 每个用例都走这条：产物必须零违规——Phase 1 先做校验器就是为了这一行 */
function norm(input: unknown): Record<string, unknown> {
  const { schema } = normalizeToolSchema(input)
  expect(findLws1Violations(schema)).toEqual([])
  return schema
}

function hitsOf(input: unknown): Record<string, number> {
  return { ...normalizeToolSchema(input).hits }
}

/** SendMessage 的 zod v4 实测产物（嵌套 union），字段裁到能复现形状 */
const SEND_MESSAGE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    target: { type: 'string', description: 'Recipient' },
    message: {
      anyOf: [
        { type: 'string', description: 'Plain text' },
        {
          oneOf: [
            {
              type: 'object',
              properties: { type: { type: 'string', const: 'question' }, text: { type: 'string' } },
              required: ['type', 'text'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: { type: { type: 'string', const: 'answer' }, text: { type: 'string' } },
              required: ['type', 'text'],
              additionalProperties: false,
            },
          ],
        },
      ],
    },
  },
  required: ['target', 'message'],
  additionalProperties: false,
}

/** ExitPlanMode 的 zod v4 实测产物（strictObject().passthrough()） */
const EXIT_PLAN_MODE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    allowedPrompts: {
      type: 'array',
      items: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'], additionalProperties: false },
    },
  },
  additionalProperties: {},
}

describe('R1 元关键字', () => {
  test('删 $schema / $comment，任意层', () => {
    const out = norm({
      $schema: 'x',
      type: 'object',
      properties: { a: { $comment: 'c', type: 'string' } },
    })
    expect(out.$schema).toBeUndefined()
    expect((out.properties as any).a.$comment).toBeUndefined()
    expect((out.properties as any).a.type).toBe('string')
  })
})

describe('R2 布尔 schema 节点', () => {
  test('true → ANY_SCHEMA', () => {
    const out = norm({ type: 'object', properties: { a: true } })
    expect((out.properties as any).a).toEqual(ANY_SCHEMA)
  })

  test('false 在 properties 位：删属性且从 required 同步剔除', () => {
    const out = norm({ type: 'object', properties: { a: { type: 'string' }, b: false }, required: ['a', 'b'] })
    expect(Object.keys(out.properties as object)).toEqual(['a'])
    expect(out.required).toEqual(['a'])
  })

  test('false 在 items 位：删 items 键', () => {
    const out = norm({ type: 'object', properties: { a: { type: 'array', items: false } } })
    expect((out.properties as any).a).toEqual({ type: 'array' })
  })

  test('false 在 anyOf 分支位：删该分支（剩余多分支时保持 anyOf）', () => {
    const out = norm({
      type: 'object',
      properties: { a: { anyOf: [{ type: 'string' }, false, { type: 'number' }] } },
    })
    expect((out.properties as any).a).toEqual({
      anyOf: [{ type: 'string' }, { type: 'number' }],
    } as any)
  })

  test('删到只剩一支时按 R4.5 塌缩（string ∨ never = string）', () => {
    const out = norm({ type: 'object', properties: { a: { anyOf: [{ type: 'string' }, false] } } })
    expect((out.properties as any).a).toEqual({ type: 'string' } as any)
  })

  test('anyOf 分支被删空：整节点 ANY_SCHEMA', () => {
    const out = norm({ type: 'object', properties: { a: { anyOf: [false, false] } } })
    expect((out.properties as any).a).toEqual(ANY_SCHEMA)
  })

  test('additionalProperties:false 不被当布尔节点误伤', () => {
    const out = norm({ type: 'object', properties: {}, additionalProperties: false })
    expect(out.additionalProperties).toBe(false)
  })
})

describe('R3a 补 type', () => {
  test.each([
    [{ properties: { x: { type: 'string' } } }, 'object'],
    [{ required: ['x'] }, 'object'],
    [{ items: { type: 'string' } }, 'array'],
    [{ prefixItems: [{ type: 'string' }] }, 'array'],
    [{ minLength: 1 }, 'string'],
    [{ pattern: '^a' }, 'string'],
    [{ minimum: 0 }, 'number'],
    [{ const: 42 }, 'number'],
    [{ const: 'x' }, 'string'],
    [{ enum: ['a', 'b'] }, 'string'],
    [{ enum: [1, 2] }, 'number'],
  ])('%p 推出 %s', (node, expected) => {
    const out = norm({ type: 'object', properties: { a: node } })
    expect((out.properties as any).a.type).toBe(expected)
  })

  test('混合类型 enum 按值类型分组展开，枚举值一个不丢', () => {
    const out = norm({ type: 'object', properties: { a: { enum: ['x', 1, null] } } })
    expect((out.properties as any).a).toEqual({
      anyOf: [{ type: 'string', enum: ['x'] }, { type: 'number', enum: [1] }, { type: 'null' }],
    } as any)
  })

  test('组合器节点不补 type，非注解兄弟键改为下沉进各分支（补 type 会踩条款 5）', () => {
    const out = norm({
      type: 'object',
      properties: { a: { anyOf: [{ type: 'string' }, { type: 'number' }], minLength: 1 } },
    })
    const a = (out.properties as any).a
    expect(a.type).toBeUndefined()
    // 语义等价改写：(A∨B)∧C = (A∧C)∨(B∧C)
    expect(a.anyOf).toEqual([
      { minLength: 1, type: 'string' },
      { minLength: 1, type: 'number' },
    ])
  })
})

describe('R3b type 为数组', () => {
  test('展开为 anyOf，校验关键字分发进适用分支，注解留父级', () => {
    const out = norm({
      type: 'object',
      properties: { a: { type: ['string', 'null'], description: 'd', minLength: 1 } },
    })
    expect((out.properties as any).a).toEqual({
      description: 'd',
      anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }],
    } as any)
  })
})

describe('R4 组合器', () => {
  test('oneOf 重写为 anyOf', () => {
    const out = norm({ type: 'object', properties: { a: { oneOf: [{ type: 'string' }, { type: 'number' }] } } })
    expect((out.properties as any).a).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }] } as any)
  })

  test('父级非注解键（含 type）下沉进各分支', () => {
    const out = norm({
      type: 'object',
      properties: { a: { type: 'string', description: 'd', anyOf: [{ minLength: 1 }, { maxLength: 5 }] } },
    })
    expect((out.properties as any).a).toEqual({
      description: 'd',
      anyOf: [{ minLength: 1, type: 'string' }, { maxLength: 5, type: 'string' }],
    } as any)
  })

  test('SendMessage 实测形态：oneOf 中间层被拍平，三分支各带 type，父级无 type', () => {
    const out = norm(SEND_MESSAGE_SCHEMA)
    const message = (out.properties as any).message
    expect(message.type).toBeUndefined()
    expect(message.anyOf).toHaveLength(3)
    expect(message.anyOf.map((b: any) => b.type)).toEqual(['string', 'object', 'object'])
    // 拍平不能丢内容：两个 discriminated 分支的 const 仍在
    expect(message.anyOf[1].properties.type.const).toBe('question')
    expect(message.anyOf[2].properties.type.const).toBe('answer')
    // additionalProperties:false 不被误伤
    expect(message.anyOf[1].additionalProperties).toBe(false)
  })

  test('结构等价分支去重', () => {
    const out = norm({
      type: 'object',
      properties: { a: { anyOf: [{ type: 'string' }, { type: 'string' }, { type: 'number' }] } },
    })
    expect((out.properties as any).a.anyOf).toHaveLength(2)
  })

  test('单分支塌缩，父级注解合并', () => {
    const out = norm({
      type: 'object',
      properties: { a: { description: 'd', anyOf: [{ type: 'string' }] } },
    })
    expect((out.properties as any).a).toEqual({ description: 'd', type: 'string' } as any)
  })

  test('allOf 全 object：浅合并，required 取并集，additionalProperties 取最严', () => {
    const out = norm({
      type: 'object',
      properties: {
        a: {
          allOf: [
            { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] },
            { type: 'object', properties: { y: { type: 'number' } }, required: ['y'], additionalProperties: false },
          ],
        },
      },
    })
    const a = (out.properties as any).a
    expect(a.type).toBe('object')
    expect(Object.keys(a.properties).sort()).toEqual(['x', 'y'])
    expect(a.required.sort()).toEqual(['x', 'y'])
    expect(a.additionalProperties).toBe(false)
  })

  test('allOf 含非 object：取第一分支 + 降级计数', () => {
    const input = {
      type: 'object',
      properties: { a: { allOf: [{ type: 'string', minLength: 1 }, { type: 'number' }] } },
    }
    expect((norm(input).properties as any).a).toEqual({ type: 'string', minLength: 1 } as any)
    expect(hitsOf(input)['r4.allof-non-object']).toBe(1)
  })

  test.each(['not', 'if', 'then', 'else', 'dependentSchemas', 'dependentRequired'])(
    '%s 被删除并计数',
    (key) => {
      const input = { type: 'object', properties: { a: { type: 'string', [key]: { type: 'null' } } } }
      expect((norm(input).properties as any).a).toEqual({ type: 'string' } as any)
      expect(hitsOf(input)['r4.drop-conditional']).toBe(1)
    },
  )
})

describe('R5 additionalProperties', () => {
  test('空 schema 被删（ExitPlanMode 实测形态）', () => {
    const out = norm(EXIT_PLAN_MODE_SCHEMA)
    expect('additionalProperties' in out).toBe(false)
    // 其余不动
    expect((out.properties as any).allowedPrompts.items.additionalProperties).toBe(false)
  })

  test('true 被删', () => {
    const out = norm({ type: 'object', properties: {}, additionalProperties: true })
    expect('additionalProperties' in out).toBe(false)
  })

  test('对象 schema 保留并递归，父节点补出 properties（AskUserQuestion record 形态）', () => {
    const out = norm({
      type: 'object',
      properties: {
        answers: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { minLength: 1 } },
      },
    })
    const answers = (out.properties as any).answers
    expect(answers.properties).toEqual({})
    expect(answers.additionalProperties).toEqual({ minLength: 1, type: 'string' })
  })
})

describe('R6 $ref', () => {
  test('#/definitions/x 重写为 #/$defs/x 并提升到根（递归引用，保 $ref）', () => {
    const out = norm({
      type: 'object',
      properties: { n: { $ref: '#/definitions/node' } },
      definitions: {
        node: { type: 'object', properties: { kid: { $ref: '#/definitions/node' } } },
      },
    })
    expect((out.properties as any).n).toEqual({ $ref: '#/$defs/node' } as any)
    expect('definitions' in out).toBe(false)
    expect((out.$defs as any).node.properties.kid).toEqual({ $ref: '#/$defs/node' } as any)
  })

  test('嵌套指针 #/properties/foo/$defs/bar 能解析、提升、重命名', () => {
    const out = norm({
      type: 'object',
      properties: {
        foo: {
          type: 'object',
          properties: { v: { $ref: '#/properties/foo/$defs/bar' } },
          $defs: { bar: { type: 'object', properties: { z: { $ref: '#/properties/foo/$defs/bar' } } } },
        },
      },
    })
    const ref = (out.properties as any).foo.properties.v.$ref
    expect(ref).toBe('#/$defs/properties_foo_bar')
    expect(out.$defs).toHaveProperty('properties_foo_bar')
  })

  test('$ref 键名冲突加后缀，两个引用各指各的', () => {
    const out = norm({
      type: 'object',
      properties: {
        a: { $ref: '#/$defs/x' },
        b: { $ref: '#/definitions/x' },
      },
      $defs: { x: { type: 'object', properties: { p: { $ref: '#/$defs/x' } } } },
      definitions: { x: { type: 'object', properties: { q: { $ref: '#/definitions/x' } } } },
    })
    const refA = (out.properties as any).a.$ref
    const refB = (out.properties as any).b.$ref
    expect(refA).not.toBe(refB)
    expect(out.$defs).toHaveProperty(refA.replace('#/$defs/', ''))
    expect(out.$defs).toHaveProperty(refB.replace('#/$defs/', ''))
  })

  test('非递归 $ref 带 description：内联展开并合并，产物无 $ref', () => {
    const out = norm({
      type: 'object',
      properties: { a: { $ref: '#/$defs/s', description: 'mine' } },
      $defs: { s: { type: 'string', description: 'theirs', minLength: 2 } },
    })
    expect((out.properties as any).a).toEqual({ type: 'string', description: 'mine', minLength: 2 } as any)
    expect(out.$defs).toBeUndefined()
  })

  test('递归 $ref 带 description：保 $ref 并剥掉全部兄弟键含 description', () => {
    const out = norm({
      type: 'object',
      properties: { a: { $ref: '#/$defs/n', description: 'd' } },
      $defs: { n: { type: 'object', properties: { kid: { $ref: '#/$defs/n' } } } },
    })
    expect((out.properties as any).a).toEqual({ $ref: '#/$defs/n' } as any)
  })

  test('zod z.lazy 自引用产物不栈溢出', () => {
    const out = norm({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { root: { $ref: '#/$defs/__schema0' } },
      required: ['root'],
      $defs: {
        __schema0: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            children: { type: 'array', items: { $ref: '#/$defs/__schema0' } },
          },
          required: ['name'],
        },
      },
    })
    expect((out.properties as any).root).toEqual({ $ref: '#/$defs/__schema0' } as any)
    expect((out.$defs as any).__schema0.properties.children.items).toEqual({ $ref: '#/$defs/__schema0' } as any)
  })

  test.each(['https://example.com/s.json', '/local/file.json', '#/nope/missing'])(
    '不可解析 $ref %s → ANY_SCHEMA + 计数',
    (ref) => {
      const input = { type: 'object', properties: { a: { $ref: ref } } }
      expect((norm(input).properties as any).a).toEqual(ANY_SCHEMA)
      expect(hitsOf(input)['r6.unresolvable']).toBe(1)
    },
  )
})

describe('R7 守卫', () => {
  test('超深嵌套：超限子树替换 ANY_SCHEMA，不抛错', () => {
    let node: Record<string, unknown> = { type: 'string' }
    for (let i = 0; i < 80; i++) node = { type: 'object', properties: { n: node } }
    const out = norm(node)
    expect(hitsOf(node)['r7.max-depth']).toBeGreaterThan(0)
    expect(JSON.stringify(out)).toContain('anyOf')
  })

  test('超大文档：停止归一化返回原 schema + error 计数，不卡死', () => {
    const properties: Record<string, unknown> = {}
    for (let i = 0; i < 25000; i++) properties[`p${i}`] = { type: 'string' }
    const input = { $schema: 'x', type: 'object', properties }
    const { schema, hits } = normalizeToolSchema(input)
    expect(hits['r7.max-nodes']).toBe(1)
    expect(schema).toBe(input as unknown as Record<string, unknown>)
  })

  test('对象自引用（JS 循环，非 $ref）不死循环', () => {
    const node: Record<string, unknown> = { type: 'object' }
    node.properties = { self: node }
    const { schema, hits } = normalizeToolSchema(node)
    expect(hits['r7.object-cycle']).toBeGreaterThan(0)
    expect((schema.properties as any).self).toEqual(ANY_SCHEMA)
  })
})

describe('R0 根节点', () => {
  test('空对象根 → type object + properties', () => {
    expect(norm({})).toEqual({ type: 'object', properties: {} })
  })

  test('根无 type 但有 properties：强制 object，保留 properties / required', () => {
    const out = norm({ properties: { a: { type: 'string' } }, required: ['a'] })
    expect(out.type).toBe('object')
    expect(out.required).toEqual(['a'])
    expect((out.properties as any).a).toEqual({ type: 'string' } as any)
  })

  test('根是组合器 → 降级为无参对象 + 计数', () => {
    const input = { anyOf: [{ type: 'string' }] }
    expect(norm(input)).toEqual({ type: 'object', properties: {} })
    expect(hitsOf(input)['r0.root-replaced']).toBe(1)
  })

  test.each([[{ v: true }], [{ v: false }], [{ v: null }], [{ v: 'x' }], [{ v: 42 }], [{ v: [] }]])(
    '非对象根 %p 归一化为合法根对象且不抛',
    ({ v }) => {
      expect(norm(v)).toEqual({ type: 'object', properties: {} })
    },
  )
})

describe('R10 纯度与稳定性', () => {
  const CORPUS: unknown[] = [
    SEND_MESSAGE_SCHEMA,
    EXIT_PLAN_MODE_SCHEMA,
    {},
    true,
    { type: 'object', properties: { a: { enum: ['x', 1, null] }, b: { type: ['string', 'null'] } } },
    {
      type: 'object',
      properties: { a: { $ref: '#/definitions/n' } },
      definitions: { n: { type: 'object', properties: { k: { $ref: '#/definitions/n' } } } },
    },
    { type: 'object', properties: { a: { allOf: [{ type: 'object', properties: {} }, { type: 'object', properties: { z: true } }] } } },
  ]

  test('幂等：二次归一化 JSON 字节相同', () => {
    for (const input of CORPUS) {
      const once = normalizeToolSchema(input).schema
      const twice = normalizeToolSchema(once).schema
      expect(JSON.stringify(twice)).toBe(JSON.stringify(once))
    }
  })

  test('不修改入参', () => {
    for (const input of CORPUS) {
      const before = JSON.stringify(input)
      normalizeToolSchema(input)
      expect(JSON.stringify(input)).toBe(before)
    }
  })

  test('已合规输入原样返回同一引用（clean）', () => {
    const already = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false }
    const r = normalizeToolSchema(already)
    expect(r.clean).toBe(true)
    expect(r.schema).toBe(already as unknown as Record<string, unknown>)
    expect(r.hits).toEqual({})
  })

  test('有改动时 clean 为 false 且 hits 非空', () => {
    const r = normalizeToolSchema(EXIT_PLAN_MODE_SCHEMA)
    expect(r.clean).toBe(false)
    expect(Object.keys(r.hits).length).toBeGreaterThan(0)
  })
})

describe('注解关键字两侧常量', () => {
  test('归一化器侧与校验器侧相等（防单侧漂移）', () => {
    expect([...ANNOTATION_KEYS_NORMALIZER].sort()).toEqual([...ANNOTATION_KEYS_VALIDATOR].sort())
  })
})

describe('槽位覆盖（防归一化器漏槽位 → 静默的违规通道）', () => {
  /**
   * 行为式覆盖检查，而不是「维护一份 handled 列表再断言它等于 SCHEMA_SLOTS」——
   * 后者只能钉住两份常量相等，钉不住 normObject 的 switch 真的处理了它们。
   *
   * 判据：往每个槽位塞一个带 $schema 的子节点。归一化后整份产物里不该再有 $schema，
   * 无论该槽位是被递归（子节点被清洗）还是被整体删除（R4.8 / R6.2）。
   */
  const POLLUTED_CHILD = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' }
  const allSlots = [...SCHEMA_SLOTS.map, ...SCHEMA_SLOTS.single, ...SCHEMA_SLOTS.list]

  test.each(allSlots.map((s) => [s]))('槽位 %s 里的 $schema 不会残留到产物', (slot) => {
    const container = (SCHEMA_SLOTS.map as readonly string[]).includes(slot)
      ? { child: POLLUTED_CHILD }
      : (SCHEMA_SLOTS.list as readonly string[]).includes(slot)
        ? [POLLUTED_CHILD]
        : POLLUTED_CHILD
    const input = {
      type: 'object',
      properties: { holder: { type: 'object', properties: {}, [slot]: container } },
    }
    const { schema } = normalizeToolSchema(input)
    expect(JSON.stringify(schema)).not.toContain('$schema')
    expect(findLws1Violations(schema)).toEqual([])
  })

  test('覆盖度闸：槽位表非空且覆盖三类', () => {
    expect(SCHEMA_SLOTS.map.length).toBeGreaterThan(0)
    expect(SCHEMA_SLOTS.single.length).toBeGreaterThan(0)
    expect(SCHEMA_SLOTS.list.length).toBeGreaterThan(0)
  })
})

describe('$ref 与组合器并存（病态输入，必须显式处置不静默产坏 schema）', () => {
  test('$ref 并列 anyOf：占位空 anyOf 不得泄进产物，且要记账', () => {
    const input = {
      type: 'object',
      properties: { a: { $ref: '#/$defs/s', anyOf: [{ type: 'number' }] } },
      $defs: { s: { type: 'string' } },
    }
    const { schema, hits } = normalizeToolSchema(input)
    expect(hits['r6.ref-with-combinator']).toBe(1)
    expect(JSON.stringify(schema)).not.toContain('"anyOf":[]')
    expect(findLws1Violations(schema)).toEqual([])
  })
})

describe('anyOf 与 allOf 并存（allOf 曾被静默丢弃）', () => {
  test('allOf 先合进父级再下沉进各分支，约束不丢', () => {
    const input = {
      type: 'object',
      properties: {
        a: {
          anyOf: [
            { type: 'object', properties: { x: { type: 'string' } } },
            { type: 'object', properties: { y: { type: 'string' } } },
          ],
          allOf: [{ type: 'object', properties: { shared: { type: 'number' } }, required: ['shared'] }],
        },
      },
    }
    const { schema } = normalizeToolSchema(input)
    const branches = ((schema.properties as any).a as any).anyOf
    expect(branches).toHaveLength(2)
    for (const b of branches) expect(b.required).toEqual(['shared'])
    expect(findLws1Violations(schema)).toEqual([])
  })
})

describe('入参极端值', () => {
  test.each([[{ v: undefined }], [{ v: Number.NaN }]])('%p 不抛且产出合法根', ({ v }) => {
    expect(() => normalizeToolSchema(v)).not.toThrow()
    expect(norm(v)).toEqual({ type: 'object', properties: {} })
  })
})
