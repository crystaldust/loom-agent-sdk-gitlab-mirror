/**
 * LWS-1（Loom Wire Schema Profile v1）—— 工具入参 schema 的跨模型收敛方言，及其校验器 / 归一化器。
 *
 * 为什么需要：`outbound.ts` 的 `toOpenAiTool` 把 Anthropic 的 `input_schema` 原样搬进 OpenAI 的
 * `parameters`，而各厂商对这份 JSON Schema 的接受子集互不相同。moonshot（kimi）是目前已知唯一
 * 会**拒绝**的一家：无 `type` 的节点、父级带 `type` 的 `anyOf`、布尔 schema 节点、非 `#/$defs/`
 * 的 `$ref` 都会 400，且 400 的表现是**整个会话每条消息都失败**，不是「这个工具不可用」。
 *
 * 为什么无条件做、不按厂商选档：模型由服务端 LBS 选，litellm 侧还有 model group fallback，
 * 客户端拿得到模型名但它不权威 —— 按名选档在 fallback 触发时会静默选错，而选错的表现与本次
 * 事故同形态。而 LWS-1 本身是合法 JSON Schema 的子集，Claude / GPT / Gemini / qwen 全吃，
 * 无条件做零风险。
 *
 * 设计与依据（含 28 个内置工具的实测违规分布、各厂商约束核查、未验证假设清单）：
 * docs/specs/2026-08-05-tool-schema-dialect-normalization-design.md
 */

/**
 * JSON Schema 中所有承载子 schema 的槽位。校验器与归一化器**共用这一份**：
 * 漏一个槽位在两边都是「静默的违规通道」，各写一份只会让两处同时漏得不一样。
 */
export const SCHEMA_SLOTS = {
  /** 值为 `{ key: schema }` 映射 */
  map: ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'],
  /** 值为单个 schema */
  single: [
    'items',
    'additionalProperties',
    'propertyNames',
    'contains',
    'not',
    'if',
    'then',
    'else',
    'unevaluatedItems',
    'unevaluatedProperties',
  ],
  /** 值为 schema 数组 */
  list: ['anyOf', 'oneOf', 'allOf', 'prefixItems'],
} as const

/**
 * 注解关键字：不参与结构校验，各厂商要么消费要么忽略，一律保留（条款 6 的 `$ref` 场景除外）。
 *
 * ⚠️ 归一化器侧另有一份 `ANNOTATION_KEYS_NORMALIZER`，由测试断言两份相等。这是**有意的重复**：
 * 「什么算语义惰性」是判定而不是数据，两侧各自持有一份判定、再用测试钉住，才能在有人只改一侧
 * 时打红。真正的数据（上面的槽位表）不重复。
 */
export const ANNOTATION_KEYS_VALIDATOR: ReadonlySet<string> = new Set([
  'description',
  'title',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
])

/** 条款 4 禁止的组合 / 条件关键字（`anyOf` 是唯一放行的组合器） */
const FORBIDDEN_COMBINATORS = [
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'dependentSchemas',
  'dependentRequired',
]

/** 条款 9 禁止的元关键字（`definitions` 归此条：定义一律收敛到根 `$defs`） */
const FORBIDDEN_META_KEYS = ['$schema', '$comment', 'definitions']

export interface Lws1Violation {
  /** JSON Pointer 风格路径，如 `/properties/message/anyOf/1`；根为空串 */
  path: string
  /** LWS-1 条款号 1-9 */
  clause: number
  /** 可解释错误：说清违反了什么 + 怎么改，不只说 invalid */
  message: string
}

function isPlainSchemaObject(node: unknown): node is Record<string, unknown> {
  return node !== null && typeof node === 'object' && !Array.isArray(node)
}

/** 纯组合器（条款 2 的合法承载）：有 `anyOf`，其余键全是注解关键字 */
function isPureCombinator(node: Record<string, unknown>): boolean {
  if (!('anyOf' in node)) return false
  return Object.keys(node).every((k) => k === 'anyOf' || ANNOTATION_KEYS_VALIDATOR.has(k))
}

/**
 * 条款 5 判定「分支是不是一个组合器中间层」用的更宽谓词：`anyOf` **或** `oneOf` 都算。
 *
 * 不能复用 isPureCombinator：zod 的嵌套 union 产出的正是 `anyOf:[{type:string}, {oneOf:[…]}]`
 * （SendMessage 实测形态），那个 `oneOf` 分支若只由条款 4 报「oneOf 不许用」+ 条款 2 报「补 type」，
 * 给出的修复指引是错的 —— 正确修法是拍平进父级，而不是给中间层补一个 type。
 */
function isCombinatorBranch(node: Record<string, unknown>): boolean {
  const hasCombinator = 'anyOf' in node || 'oneOf' in node
  if (!hasCombinator) return false
  return Object.keys(node).every(
    (k) => k === 'anyOf' || k === 'oneOf' || ANNOTATION_KEYS_VALIDATOR.has(k),
  )
}

/** 纯 `$ref`：`$ref` 是唯一键（条款 6 不豁免注解键） */
function isPureRef(node: Record<string, unknown>): boolean {
  const keys = Object.keys(node)
  return keys.length === 1 && keys[0] === '$ref'
}

/**
 * LWS-1 合规校验。返回空数组 = 合规。
 *
 * ⚠️ 本函数**不复用**归一化器的任何内部判定：它是归一化器的验收标准，共用判定会让
 * 「归一化器判错、校验器同样判错」变成自证式假绿。两者只共享槽位表（纯数据）。
 */
export function findLws1Violations(schema: unknown): Lws1Violation[] {
  const out: Lws1Violation[] = []
  visit(schema, '', true, out, new WeakSet())
  return out
}

function visit(
  node: unknown,
  path: string,
  isRoot: boolean,
  out: Lws1Violation[],
  seen: WeakSet<object>,
): void {
  // 布尔 schema 节点（条款 1）。`additionalProperties: false` 的豁免在父节点侧判定 ——
  // 子节点自己看不到「我挂在哪个槽位」，只有父节点知道。
  if (typeof node === 'boolean') {
    out.push({
      path,
      clause: 1,
      message: `LWS-1 条款 1：布尔 schema 节点（${node}）不被 moonshot 方言接受。true 应改写为等价的 anyOf 全类型枚举，false 应按所在槽位删除。`,
    })
    // 根位置的布尔同时违反条款 8：只报条款 1 会让调用方以为「删掉这个布尔就行」，
    // 而根节点删无可删，必须替换成 `{type:"object",properties:{}}`。两条一起报才给得出正确修法。
    if (isRoot) {
      out.push({
        path,
        clause: 8,
        message: `LWS-1 条款 8：根节点必须是 type 为 object 的 schema，实际是布尔 schema（${node}）。整体替换为 {"type":"object","properties":{}}。`,
      })
    }
    return
  }

  if (!isPlainSchemaObject(node)) {
    // 根位置的非对象归条款 8（根必须是入参对象），其余位置归条款 2（不是合法 schema 节点）
    out.push(
      isRoot
        ? {
            path,
            clause: 8,
            message: `LWS-1 条款 8：根节点必须是 type 为 object 的 schema，实际是 ${node === null ? 'null' : Array.isArray(node) ? 'array' : typeof node}。`,
          }
        : {
            path,
            clause: 2,
            message: `LWS-1 条款 2：schema 节点必须是对象，实际是 ${node === null ? 'null' : Array.isArray(node) ? 'array' : typeof node}。`,
          },
    )
    return
  }

  // 对象自引用（MCP client 反序列化出的对象图，与文档内 $ref 循环是两回事）：不报违规，
  // 只是停止下探防死循环 —— 无限深的文档本身无法序列化上 wire，归一化器会另行处置。
  if (seen.has(node)) return
  seen.add(node)

  const keys = Object.keys(node)
  const type = node.type

  // 条款 9：元关键字
  for (const key of FORBIDDEN_META_KEYS) {
    if (key in node) {
      out.push({
        path,
        clause: 9,
        message: `LWS-1 条款 9：不得出现 ${key}。$schema / $comment 无语义应删除；definitions 里的定义应提升到根 $defs 并改写引用。`,
      })
    }
  }

  // 条款 6：$ref 形态
  if ('$ref' in node) {
    const ref = node.$ref
    if (typeof ref !== 'string' || !ref.startsWith('#/$defs/')) {
      out.push({
        path,
        clause: 6,
        message: `LWS-1 条款 6：$ref 必须以 #/$defs/ 开头，实际是 ${JSON.stringify(ref)}。把被引用的定义提升到根 $defs 并改写指针。`,
      })
    }
    if (!isPureRef(node)) {
      out.push({
        path,
        clause: 6,
        message: `LWS-1 条款 6：$ref 必须是节点唯一键，实际并列了 ${keys.filter((k) => k !== '$ref').join(' / ')}（注解键同样不豁免）。非递归引用应内联展开后合并，递归引用应剥掉全部兄弟键。`,
      })
    }
  }

  // 条款 3：type 单值
  if ('type' in node && typeof type !== 'string') {
    out.push({
      path,
      clause: 3,
      message: `LWS-1 条款 3：type 只能是单个字符串，实际是 ${JSON.stringify(type)}。数组形式应展开为 anyOf，各分支单 type。`,
    })
  }

  // 条款 4：组合与条件关键字
  for (const key of FORBIDDEN_COMBINATORS) {
    if (key in node) {
      out.push({
        path,
        clause: 4,
        message: `LWS-1 条款 4：不得出现 ${key}，组合只用 anyOf。oneOf 应重写为 anyOf；allOf 应浅合并；not / if-then-else / dependent* 无厂商承载应删除。`,
      })
    }
  }

  // 条款 5：anyOf 形状
  if ('anyOf' in node) {
    if (typeof type === 'string') {
      out.push({
        path,
        clause: 5,
        message: `LWS-1 条款 5：anyOf 的父节点不得带 type（moonshot 报「type should be defined in anyOf items instead of the parent schema」）。把 type 下沉到各分支。`,
      })
    }
    const branches = node.anyOf
    if (Array.isArray(branches)) {
      branches.forEach((branch, i) => {
        if (isPlainSchemaObject(branch) && isCombinatorBranch(branch)) {
          out.push({
            path: `${path}/anyOf/${i}`,
            clause: 5,
            message: `LWS-1 条款 5：anyOf 分支自身是纯组合器，产生了不带 type 的中间层。把它的分支拍平进父级列表。`,
          })
        }
      })
    }
  }

  // 条款 2：节点必有承载
  if (!(typeof type === 'string' || isPureCombinator(node) || isPureRef(node))) {
    out.push({
      path,
      clause: 2,
      message: `LWS-1 条款 2：节点既无单值 type、也不是纯 anyOf 组合器或纯 $ref（现有键：${keys.length > 0 ? keys.join(' / ') : '无'}）。按 properties / items / enum 等线索补 type，推不出则改写为等价的 anyOf 全类型枚举。`,
    })
  }

  // 条款 7：object 必带 properties
  if (type === 'object' && !('properties' in node)) {
    out.push({
      path,
      clause: 7,
      message: `LWS-1 条款 7：type 为 object 的节点必须带 properties（可为空对象）。record 形态（只有 propertyNames / additionalProperties）需补 properties: {}。`,
    })
  }

  // 条款 8：根节点
  if (isRoot && type !== 'object') {
    out.push({
      path,
      clause: 8,
      message: `LWS-1 条款 8：根节点 type 必须是 object（函数入参对象），实际是 ${JSON.stringify(type)}。`,
    })
  }

  // 递归。additionalProperties 的布尔豁免只在此处生效（父节点才知道槽位）。
  for (const key of SCHEMA_SLOTS.map) {
    const slot = node[key]
    if (!isPlainSchemaObject(slot)) continue
    for (const [childKey, child] of Object.entries(slot)) {
      visit(child, `${path}/${key}/${escapePointer(childKey)}`, false, out, seen)
    }
  }
  for (const key of SCHEMA_SLOTS.single) {
    if (!(key in node)) continue
    if (key === 'additionalProperties' && node[key] === false) continue // 条款 1 豁免
    visit(node[key], `${path}/${key}`, false, out, seen)
  }
  for (const key of SCHEMA_SLOTS.list) {
    const slot = node[key]
    if (!Array.isArray(slot)) continue
    slot.forEach((child, i) => visit(child, `${path}/${key}/${i}`, false, out, seen))
  }

  seen.delete(node)
}

/** JSON Pointer 转义（RFC 6901）：属性名里的 ~ 和 / 必须转义，否则 path 有歧义 */
function escapePointer(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1')
}

// ─────────────────────────────────────────────────────────────────────────────
// 归一化器：任意 JSON Schema → LWS-1
//
// ⚠️ 规则之间有真实的顺序依赖（设计 §6 R∅）。次序写错的表现不是报错，而是「跑一遍不收敛、
// 跑两遍结果不同」—— 直接击穿幂等要求，进而击穿 prompt caching 与 trace 报文一致性。
// 改动前先读那张次序表，别凭直觉调。
// ─────────────────────────────────────────────────────────────────────────────

/** 递归深度上限：超限子树替换为 ANY_SCHEMA */
const MAX_DEPTH = 64
/** 节点数上限：超限直接放弃归一化（宁可这一个工具 400，也不让进程卡在一份恶意 schema 上） */
const MAX_NODES = 20000

/**
 * 「任意 JSON 值」的方言合法承载。语义严格等价于空 schema `{}`，不是猜出来的类型。
 *
 * 两个分支的写法是刻意的：object 分支不带 `additionalProperties`（任意属性合法，`properties: {}`
 * 只为满足条款 7）；array 分支**不带 `items`** —— 任何具体的 items 都会把「任意数组」窄化成
 * 「某元素类型的数组」，而再套一层 ANY_SCHEMA 会让体积翻倍。
 */
export const ANY_SCHEMA: Readonly<Record<string, unknown>> = deepFreeze({
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'object', properties: {} },
    { type: 'array' },
    { type: 'null' },
  ],
})

/** 见 ANNOTATION_KEYS_VALIDATOR 的注释：有意重复的判定，由测试钉住两份相等 */
export const ANNOTATION_KEYS_NORMALIZER: ReadonlySet<string> = new Set([
  'description',
  'title',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
])

/** 校验关键字 → 适用的 type（R3b 分发用）。不在任何一档里的键在展开时丢弃并记账。 */
const KEYWORDS_BY_TYPE: Record<string, string[]> = {
  string: ['minLength', 'maxLength', 'pattern', 'format'],
  number: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'],
  integer: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'],
  array: ['items', 'prefixItems', 'minItems', 'maxItems', 'uniqueItems', 'contains', 'unevaluatedItems'],
  object: [
    'properties',
    'required',
    'additionalProperties',
    'propertyNames',
    'patternProperties',
    'minProperties',
    'maxProperties',
    'unevaluatedProperties',
  ],
}
/** 与 type 无关、任何分支都该带上的键 */
const TYPE_AGNOSTIC_KEYWORDS = ['enum', 'const']

export interface NormalizeResult {
  /** LWS-1 合规产物。输入本就合规时与入参**同引用**（见 clean） */
  schema: Record<string, unknown>
  /** 规则 id → 命中次数，供观测；不进 wire */
  hits: Readonly<Record<string, number>>
  /** true = 输入本就合规、schema 与入参同引用、hits 为空 */
  clean: boolean
}

interface RefEntry {
  key: string
  /** 目标子树里含任何 $ref —— 保守判定，宁可不内联也不冒无限展开的险 */
  recursive: boolean
  resolvable: boolean
}

interface NormalizeCtx {
  hits: Record<string, number>
  /** 原文档，JSON Pointer 按它解析（不能按归一化中的产物解析——那是移动靶） */
  root: unknown
  defs: Record<string, unknown>
  refs: Map<string, RefEntry>
  usedDefs: Set<string>
  nodeCount: number
  aborted: boolean
}

function hit(ctx: NormalizeCtx, rule: string): void {
  ctx.hits[rule] = (ctx.hits[rule] ?? 0) + 1
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

/** JSON 值的运行时类型（const / enum 推 type 用） */
function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  const t = typeof value
  return t === 'boolean' || t === 'number' || t === 'string' ? t : 'object'
}

/**
 * 任意 JSON Schema → LWS-1。纯函数、幂等、不修改入参。
 *
 * 内部任何异常都不该逃出去 —— 调用方（outbound）在此之上还有一层 try/catch 回落原 schema，
 * 因为归一化是改善性旁路：它失败时正确的行为是退回今天的行为，而不是让整个请求在客户端就挂掉。
 */
export function normalizeToolSchema(input: unknown): NormalizeResult {
  const ctx: NormalizeCtx = {
    hits: {},
    root: input,
    defs: {},
    refs: new Map(),
    usedDefs: new Set(),
    nodeCount: 0,
    aborted: false,
  }

  let schema = normNode(input, ctx, 0, new Set())

  if (ctx.aborted) {
    // 放弃归一化：返回原 schema。这条与 R8 的「能承载就承载」取向不同是有意的 ——
    // 20000 节点的入参 schema 本身就是异常输入，继续处理的收益不抵风险。
    return { schema: input as Record<string, unknown>, hits: ctx.hits, clean: false }
  }

  schema = settleRoot(schema, ctx)
  if (ctx.usedDefs.size > 0) {
    const defs: Record<string, unknown> = {}
    for (const key of ctx.usedDefs) defs[key] = ctx.defs[key]
    schema = { ...(schema as Record<string, unknown>), $defs: defs }
  }

  const out = schema as Record<string, unknown>
  // clean 判据取「零命中 **且** 字节相同」的合取：只看 hits 会在「记账漏了」时把改动
  // 悄悄丢掉（返回原引用等于撤销改动），只看字节会在「改了又改回来」时误报干净。
  if (Object.keys(ctx.hits).length === 0 && sameJson(input, out)) {
    return { schema: input as Record<string, unknown>, hits: {}, clean: true }
  }
  return { schema: out, hits: ctx.hits, clean: false }
}

function sameJson(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false // 循环引用等无法序列化的输入一律按「有改动」处理
  }
}

function normNode(node: unknown, ctx: NormalizeCtx, depth: number, seen: Set<object>): unknown {
  if (ctx.aborted) return node
  if (depth > MAX_DEPTH) {
    hit(ctx, 'r7.max-depth')
    return ANY_SCHEMA
  }
  // 布尔节点走到这里说明父节点没按位置表处置（例如它出现在 $defs 目标位）：true 语义等价
  // ANY_SCHEMA；false 无等价承载，只能放宽成 ANY_SCHEMA 并记账。
  if (typeof node === 'boolean') {
    hit(ctx, node ? 'r2.bool-true' : 'r2.bool-false-orphan')
    return ANY_SCHEMA
  }
  if (!isPlainSchemaObject(node)) {
    hit(ctx, 'r2.non-object')
    return ANY_SCHEMA
  }
  if (seen.has(node)) {
    // 对象图循环（MCP client 反序列化产物），与文档内 $ref 循环是两回事
    hit(ctx, 'r7.object-cycle')
    return ANY_SCHEMA
  }
  ctx.nodeCount++
  if (ctx.nodeCount > MAX_NODES) {
    ctx.aborted = true
    hit(ctx, 'r7.max-nodes')
    return node
  }
  seen.add(node)
  try {
    return normObject(node, ctx, depth, seen)
  } finally {
    seen.delete(node)
  }
}

function normObject(
  node: Record<string, unknown>,
  ctx: NormalizeCtx,
  depth: number,
  seen: Set<object>,
): unknown {
  let out: Record<string, unknown> = {}
  const droppedProps: string[] = []
  /** 组合器分支（anyOf 与 oneOf 合并到一处）；null = 本节点无组合器 */
  let branches: unknown[] | null = null
  let allOfBranches: unknown[] | null = null
  let allOfHadFalse = false

  // 按输入键序拷贝（R10 键序稳定：不排序，新增键追加在末尾）
  for (const key of Object.keys(node)) {
    const value = node[key]
    switch (key) {
      case '$schema':
      case '$comment':
        hit(ctx, 'r1.meta')
        break
      case '$defs':
      case 'definitions':
        // 定义统一由 ref registry 提升到根 $defs（R6.2），原位一律不留
        break
      case 'not':
      case 'if':
      case 'then':
      case 'else':
      case 'dependentSchemas':
      case 'dependentRequired':
        // 有意的约束放宽：无厂商承载，且保留会直接触发 moonshot 的「必须带 type」判定
        hit(ctx, 'r4.drop-conditional')
        break
      case 'properties': {
        if (!isPlainSchemaObject(value)) {
          hit(ctx, 'r2.non-object')
          out.properties = {}
          break
        }
        const props: Record<string, unknown> = {}
        for (const [propKey, propValue] of Object.entries(value)) {
          if (propValue === false) {
            // 等价改写：false 表示该属性永不可出现，删掉它与删掉约束同义
            hit(ctx, 'r2.bool-false-prop')
            droppedProps.push(propKey)
            continue
          }
          props[propKey] = normNode(propValue, ctx, depth + 1, seen)
        }
        out.properties = props
        break
      }
      case 'patternProperties': {
        if (!isPlainSchemaObject(value)) break
        const mapped: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(value)) {
          if (v === false) {
            hit(ctx, 'r2.bool-false-slot')
            continue
          }
          mapped[k] = normNode(v, ctx, depth + 1, seen)
        }
        out.patternProperties = mapped
        break
      }
      case 'items':
        if (value === false) {
          hit(ctx, 'r2.bool-false-items')
          break
        }
        out.items = normNode(value, ctx, depth + 1, seen)
        break
      case 'additionalProperties':
        if (value === false) {
          out.additionalProperties = false // R9：OpenAI strict 常规写法，不许误伤
          break
        }
        if (value === true) {
          hit(ctx, 'r5.drop-true')
          break
        }
        if (isPlainSchemaObject(value) && Object.keys(value).length === 0) {
          hit(ctx, 'r5.drop-empty')
          break
        }
        out.additionalProperties = normNode(value, ctx, depth + 1, seen)
        break
      case 'propertyNames':
      case 'contains':
      case 'unevaluatedItems':
      case 'unevaluatedProperties':
        if (value === false) {
          hit(ctx, 'r2.bool-false-slot')
          break
        }
        out[key] = normNode(value, ctx, depth + 1, seen)
        break
      case 'anyOf':
      case 'oneOf': {
        if (key === 'oneOf') hit(ctx, 'r4.oneof-to-anyof')
        const kept: unknown[] = []
        for (const branch of Array.isArray(value) ? value : []) {
          if (branch === false) {
            hit(ctx, 'r2.bool-false-branch')
            continue
          }
          kept.push(normNode(branch, ctx, depth + 1, seen))
        }
        branches = branches === null ? kept : branches.concat(kept)
        // 占位保住键序：分支内容在循环结束后统一算完再回填
        if (!('anyOf' in out)) out.anyOf = []
        break
      }
      case 'allOf':
        for (const branch of Array.isArray(value) ? value : []) {
          if (branch === false) allOfHadFalse = true
        }
        allOfBranches = (Array.isArray(value) ? value : [])
          .filter((b) => b !== false)
          .map((b) => normNode(b, ctx, depth + 1, seen))
        break
      case 'prefixItems':
        out.prefixItems = (Array.isArray(value) ? value : []).map((b) =>
          normNode(b, ctx, depth + 1, seen),
        )
        break
      default:
        out[key] = value
    }
  }

  // 删属性后同步剔除 required —— required 可能排在 properties 之前，只能等循环跑完再修
  if (droppedProps.length > 0 && Array.isArray(out.required)) {
    out.required = (out.required as unknown[]).filter((r) => !droppedProps.includes(String(r)))
  }

  // allOf 分支里出现 false（永不匹配）：无等价承载，整节点放宽
  if (allOfHadFalse) {
    hit(ctx, 'r4.allof-false')
    return ANY_SCHEMA
  }

  // R6 $ref —— 必须先于组合器规整：内联展开会引入新子树
  if ('$ref' in out) {
    // `$ref` 与组合器并存是病态输入（$ref 已经定死了整个节点）。此处必须显式处置：
    // 循环里为保键序放的 `out.anyOf = []` 占位若跟着 siblings 一起进内联结果，会产出一个
    // 空 anyOf —— 条款 5 违规，且没有任何记账，属于静默产坏 schema。
    if (branches !== null || allOfBranches !== null) {
      hit(ctx, 'r6.ref-with-combinator')
      delete out.anyOf
    }
    return resolveRefNode(out, ctx)
  }

  // R3b type 为数组 —— 产物是组合器，必须先于 R4 生成，否则 R4 看不到它
  if (Array.isArray(out.type)) {
    const expanded = expandTypeArray(out, ctx)
    out = expanded.node
    branches = expanded.branches
  }

  // R4.7 allOf 合并 —— 必须先于组合器规整。
  // 反过来（先 settleCombinator 再合 allOf）时，同时带 anyOf 与 allOf 的节点会在
  // settleCombinator 里直接 return，allOfBranches 算完即被丢弃且不记账 —— 静默丢约束。
  // 先合进父级再下沉进各分支，语义正确：(A∨B)∧(C∧D) = (A∧C∧D)∨(B∧C∧D)。
  if (allOfBranches !== null) {
    out = mergeAllOf(out, allOfBranches, ctx)
  }

  // R4 组合器规整
  if (branches !== null) {
    return settleCombinator(out, branches, ctx)
  }

  // R3a 补 type → R7 补 properties → R8 兜底
  return settle(out, ctx)
}

/** R3b：`type: ["string","null"]` → `anyOf`，校验键按适用类型分发，注解键留父级 */
function expandTypeArray(
  node: Record<string, unknown>,
  ctx: NormalizeCtx,
): { node: Record<string, unknown>; branches: unknown[] } {
  hit(ctx, 'r3.type-array')
  const types = (node.type as unknown[]).filter((t): t is string => typeof t === 'string')
  const annotations: Record<string, unknown> = {}
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node)) {
    if (k === 'type' || k === 'anyOf') continue
    if (ANNOTATION_KEYS_NORMALIZER.has(k)) annotations[k] = v
    else rest[k] = v
  }
  const branches = types.map((t) => {
    const branch: Record<string, unknown> = { type: t }
    const applicable = [...(KEYWORDS_BY_TYPE[t] ?? []), ...TYPE_AGNOSTIC_KEYWORDS]
    for (const k of applicable) if (k in rest) branch[k] = rest[k]
    return branch
  })
  return { node: { ...annotations, anyOf: [] }, branches }
}

/** R4.2-4.6：下沉 → 拍平 → 去重 → 分支补 type → 单分支塌缩 */
function settleCombinator(
  node: Record<string, unknown>,
  rawBranches: unknown[],
  ctx: NormalizeCtx,
): unknown {
  let branches = rawBranches
  const out: Record<string, unknown> = { ...node }

  // R4.2 下沉：把父级所有非注解键（含 type）复制进各分支后删除。
  // 语义严格等价：`{anyOf:[A,B], C}` = (A∨B)∧C = (A∧C)∨(B∧C) = `{anyOf:[A∧C, B∧C]}`。
  // 不能只下沉 type —— 只沉 type 会给 `{anyOf:[…], minLength:1}` 留下一个既非组合器
  // 又无 type 的父节点（条款 2 违规），随后 R3a 又会给它补出 type，反过来踩条款 5。
  const sink: Record<string, unknown> = {}
  for (const key of Object.keys(out)) {
    if (key === 'anyOf' || ANNOTATION_KEYS_NORMALIZER.has(key)) continue
    sink[key] = out[key]
    delete out[key]
  }
  if (Object.keys(sink).length > 0) {
    hit(ctx, 'r4.sink-parent-keys')
    branches = branches.map((b) => (isPlainSchemaObject(b) ? { ...sink, ...b } : b))
  }

  branches = flattenBranches(branches, ctx)
  branches = dedupeBranches(branches, ctx)
  branches = branches.map((b) => settle(b, ctx))

  if (branches.length === 0) {
    hit(ctx, 'r4.empty-anyof')
    return withAnnotations(out, ANY_SCHEMA)
  }
  if (branches.length === 1) {
    hit(ctx, 'r4.collapse-single')
    delete out.anyOf
    const only = branches[0]
    return settle(isPlainSchemaObject(only) ? { ...out, ...only } : out, ctx)
  }
  out.anyOf = branches
  return out
}

/**
 * R4.3 拍平：分支自身是纯组合器（只含 anyOf/oneOf + 注解）时，把它的分支提升进父级列表。
 * zod 的嵌套 union 产出的正是这个形状（`anyOf:[{type:string},{oneOf:[…]}]`），中间那层
 * 不带 type，正是 moonshot 400 的直接触发点。
 */
function flattenBranches(branches: unknown[], ctx: NormalizeCtx): unknown[] {
  let current = branches
  // 后序遍历下子分支已归一，一轮足够；留几轮上限只为防手工构造的病态输入
  for (let round = 0; round < 8; round++) {
    let changed = false
    const next: unknown[] = []
    for (const branch of current) {
      if (!isPlainSchemaObject(branch)) {
        next.push(branch)
        continue
      }
      const inner = branch.anyOf ?? branch.oneOf
      const isPure =
        Array.isArray(inner) &&
        Object.keys(branch).every(
          (k) => k === 'anyOf' || k === 'oneOf' || ANNOTATION_KEYS_NORMALIZER.has(k),
        )
      if (!isPure) {
        next.push(branch)
        continue
      }
      changed = true
      hit(ctx, 'r4.flatten')
      const carried: Record<string, unknown> = {}
      for (const k of Object.keys(branch)) {
        if (ANNOTATION_KEYS_NORMALIZER.has(k)) carried[k] = branch[k]
      }
      for (const sub of inner as unknown[]) {
        // 中间层的注解只在子分支自己没有时下传，避免覆盖更具体的描述
        next.push(isPlainSchemaObject(sub) ? { ...carried, ...sub } : sub)
      }
    }
    current = next
    if (!changed) break
  }
  return current
}

/** R4.4 去重：键序无关的结构等价。既控体积也保幂等（不去重的话拍平会反复产生同形分支） */
function dedupeBranches(branches: unknown[], ctx: NormalizeCtx): unknown[] {
  const seen = new Set<string>()
  const out: unknown[] = []
  for (const branch of branches) {
    const key = canonicalKey(branch)
    if (seen.has(key)) {
      hit(ctx, 'r4.dedupe')
      continue
    }
    seen.add(key)
    out.push(branch)
  }
  return out
}

/** 仅用于比较的规范化序列化：键排序。**不**用于产出（产出必须保留输入键序） */
function canonicalKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(canonicalKey).join(',')}]`
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalKey((value as Record<string, unknown>)[k])}`)
  return `{${entries.join(',')}}`
}

/**
 * R4.7 allOf 浅合并。全分支为 object 时合 properties / required / additionalProperties（取最严）；
 * 存在非 object 分支时无法合并，取第一分支并记降级 —— 工具入参里的 allOf 极罕见，
 * 与其猜一个合并语义不如保住最可能正确的那一支。
 */
function mergeAllOf(
  node: Record<string, unknown>,
  allOfBranches: unknown[],
  ctx: NormalizeCtx,
): Record<string, unknown> {
  const objects = allOfBranches.filter(
    (b): b is Record<string, unknown> => isPlainSchemaObject(b) && b.type === 'object',
  )
  if (objects.length !== allOfBranches.length || objects.length === 0) {
    hit(ctx, 'r4.allof-non-object')
    const first = allOfBranches[0]
    return isPlainSchemaObject(first) ? { ...node, ...first } : node
  }
  hit(ctx, 'r4.allof-merge')
  const properties: Record<string, unknown> = { ...(node.properties as Record<string, unknown>) }
  const required = new Set<string>(Array.isArray(node.required) ? (node.required as string[]) : [])
  let additional = node.additionalProperties
  for (const branch of objects) {
    for (const [k, v] of Object.entries((branch.properties as Record<string, unknown>) ?? {})) {
      if (k in properties && canonicalKey(properties[k]) !== canonicalKey(v)) {
        hit(ctx, 'r4.allof-property-conflict')
        continue // 冲突取第一个：合并两个不同 schema 需要 allOf，而 allOf 正是要消灭的东西
      }
      properties[k] = v
    }
    for (const r of Array.isArray(branch.required) ? branch.required : []) required.add(String(r))
    // 取最严：false > 对象 schema > 缺省
    if (branch.additionalProperties === false) additional = false
    else if (additional !== false && branch.additionalProperties !== undefined) {
      additional = branch.additionalProperties
    }
  }
  const merged: Record<string, unknown> = { ...node, type: 'object', properties }
  if (required.size > 0) merged.required = [...required]
  if (additional !== undefined) merged.additionalProperties = additional
  else delete merged.additionalProperties
  return merged
}

/** R3a → R7 补 properties → R8 兜底。非递归：只看节点自身 */
function settle(node: unknown, ctx: NormalizeCtx): unknown {
  if (!isPlainSchemaObject(node)) return ANY_SCHEMA
  if ('$ref' in node) return node
  // 纯组合器不补 type —— 补了就踩条款 5
  if ('anyOf' in node) return node

  let out = node
  if (typeof out.type !== 'string') {
    const inferred = inferType(out, ctx)
    if (inferred === null) {
      hit(ctx, 'r8.any-fallback')
      return withAnnotations(out, ANY_SCHEMA)
    }
    if (typeof inferred === 'object') return inferred // 混合类型 enum 已展开为 anyOf
    hit(ctx, 'r3.infer-type')
    out = { ...out, type: inferred }
  }
  if (out.type === 'object' && !('properties' in out)) {
    hit(ctx, 'r7.add-properties')
    out = { ...out, properties: {} }
  }
  return out
}

/** 把原节点的注解键挂到替代 schema 上（尤其 description，丢了模型就不知道这个参数干什么） */
function withAnnotations(
  node: Record<string, unknown>,
  replacement: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const annotations: Record<string, unknown> = {}
  for (const k of Object.keys(node)) {
    if (ANNOTATION_KEYS_NORMALIZER.has(k)) annotations[k] = node[k]
  }
  return Object.keys(annotations).length > 0
    ? { ...annotations, ...replacement }
    : (replacement as Record<string, unknown>)
}

/** R3a：按线索推 type。返回字符串 = 推出单值；返回对象 = 混合 enum 已展开；null = 推不出 */
function inferType(
  node: Record<string, unknown>,
  ctx: NormalizeCtx,
): string | Record<string, unknown> | null {
  if (
    'properties' in node ||
    'patternProperties' in node ||
    'propertyNames' in node ||
    'minProperties' in node ||
    'maxProperties' in node ||
    'required' in node ||
    isPlainSchemaObject(node.additionalProperties)
  ) {
    return 'object'
  }
  if (
    'items' in node ||
    'prefixItems' in node ||
    'minItems' in node ||
    'maxItems' in node ||
    'uniqueItems' in node ||
    'contains' in node
  ) {
    return 'array'
  }
  if ('const' in node) return jsonTypeOf(node.const)
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const types = [...new Set((node.enum as unknown[]).map(jsonTypeOf))]
    if (types.length === 1) return types[0]!
    // 混合类型：分组展开而不是走 R8 —— 走 R8 会把枚举值整个丢掉
    hit(ctx, 'r3.enum-split')
    const branches = types.map((t) =>
      t === 'null'
        ? { type: 'null' }
        : { type: t, enum: (node.enum as unknown[]).filter((v) => jsonTypeOf(v) === t) },
    )
    return withAnnotations(node, { anyOf: branches })
  }
  if ('minLength' in node || 'maxLength' in node || 'pattern' in node || 'format' in node) {
    return 'string'
  }
  if (
    'minimum' in node ||
    'maximum' in node ||
    'exclusiveMinimum' in node ||
    'exclusiveMaximum' in node ||
    'multipleOf' in node
  ) {
    return 'number'
  }
  return null
}

/** R6：解析 → 提升到根 $defs → 按兄弟键与递归性决定内联还是保 $ref */
function resolveRefNode(out: Record<string, unknown>, ctx: NormalizeCtx): unknown {
  const entry = resolveRef(out.$ref, ctx)
  if (entry === null) {
    hit(ctx, 'r6.unresolvable')
    return withAnnotations(out, ANY_SCHEMA)
  }
  const siblings: Record<string, unknown> = { ...out }
  delete siblings.$ref
  if (Object.keys(siblings).length === 0) {
    ctx.usedDefs.add(entry.key)
    return { $ref: `#/$defs/${entry.key}` }
  }
  // 条款 6 不豁免注解键：带兄弟键的 $ref 只有两条出路 —— 内联展开，或剥光兄弟键
  if (!entry.recursive) {
    hit(ctx, 'r6.inline')
    const target = ctx.defs[entry.key]
    return isPlainSchemaObject(target) ? { ...target, ...siblings } : withAnnotations(out, ANY_SCHEMA)
  }
  hit(ctx, 'r6.strip-siblings')
  ctx.usedDefs.add(entry.key)
  return { $ref: `#/$defs/${entry.key}` }
}

function resolveRef(ref: unknown, ctx: NormalizeCtx): RefEntry | null {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return null
  const cached = ctx.refs.get(ref)
  if (cached) return cached.resolvable ? cached : null

  // 不做前缀白名单：MCP 第三方确实会写 `#/properties/foo/$defs/bar` 这类嵌套定义指针，
  // 只认 #/$defs/ #/definitions/ #/components/schemas/ 会把它误判成外部引用而丢掉整棵子树
  const segments = ref.slice(2).split('/').map(unescapePointer)
  let target: unknown = ctx.root
  for (const segment of segments) {
    if (target === null || typeof target !== 'object') {
      target = undefined
      break
    }
    target = (target as Record<string, unknown>)[segment]
    if (target === undefined) break
  }
  if (target === undefined) {
    ctx.refs.set(ref, { key: '', recursive: false, resolvable: false })
    return null
  }

  const key = uniqueDefKey(deriveDefKey(segments), ctx)
  const entry: RefEntry = { key, recursive: containsRef(target, 0), resolvable: true }
  // 先登记再归一化：目标子树里指回自己的 $ref 会命中这条缓存，递归就此终止
  ctx.refs.set(ref, entry)
  ctx.defs[key] = ANY_SCHEMA
  ctx.defs[key] = normNode(target, ctx, 0, new Set())
  return entry
}

/** `#/$defs/x` → `x`；`#/properties/foo/$defs/bar` → `properties_foo_bar` */
function deriveDefKey(segments: string[]): string {
  const raw = segments
    .filter((s) => s !== '$defs' && s !== 'definitions')
    .join('_')
    .replace(/[^A-Za-z0-9_]/g, '_')
  return raw.length > 0 ? raw : 'def'
}

function uniqueDefKey(base: string, ctx: NormalizeCtx): string {
  if (!(base in ctx.defs)) return base
  for (let i = 2; ; i++) {
    const candidate = `${base}_${i}`
    if (!(candidate in ctx.defs)) return candidate
  }
}

/** 保守的递归判定：目标子树里有任何 $ref 就不内联。宁可少展开，也不冒无限展开的险 */
function containsRef(node: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some((child) => containsRef(child, depth + 1))
  const record = node as Record<string, unknown>
  if ('$ref' in record) return true
  return Object.values(record).some((child) => containsRef(child, depth + 1))
}

/** R0：根必须是 type 为 object 且带 properties 的 schema */
function settleRoot(schema: unknown, ctx: NormalizeCtx): Record<string, unknown> {
  if (isPlainSchemaObject(schema)) {
    if (schema.type === 'object') {
      if ('properties' in schema) return schema
      hit(ctx, 'r7.add-properties')
      return { ...schema, properties: {} }
    }
    // 只是漏写 type 的第三方 schema：保住 properties / required，别整个丢掉
    if (isPlainSchemaObject(schema.properties)) {
      hit(ctx, 'r0.root-force-object')
      const forced: Record<string, unknown> = { ...schema, type: 'object' }
      delete forced.anyOf
      return forced
    }
  }
  // 降级成「无参数工具」是有损的，但比整会话 400 好
  hit(ctx, 'r0.root-replaced')
  return { type: 'object', properties: {} }
}

/** JSON Pointer 反转义（RFC 6901） */
function unescapePointer(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~')
}
