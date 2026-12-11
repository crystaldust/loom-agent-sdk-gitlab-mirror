import { posix } from 'node:path'
import { isAlias, isMap, isNode, isPair, isScalar, parseDocument, visit } from 'yaml'
import { z } from 'zod'

export const text = z.string().min(1).refine(value => !value.includes('\0'), '不允许 NUL')
export const qywxId = text.regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/)
export const envName = /^[A-Za-z_][A-Za-z0-9_]*$/
const pathParameters = new Set(['SDK_ROOT', 'QYWX_DIR', 'QYWX_WORKSPACE', 'SOURCE_DIR', 'SOURCE_FILE'])

export function normalizeContainerPath(value: string) {
  if (!posix.isAbsolute(value) || /[\\,\u0000-\u001f]/.test(value) || value.split('/').includes('..')) {
    throw new Error(`需要安全的容器绝对路径：${value}`)
  }
  return posix.resolve(value)
}

export function isWithin(root: string, path: string) {
  return root === '/' || path === root || path.startsWith(root + '/')
}

function readDocument(data: Buffer, json: boolean): unknown {
  const value = new TextDecoder('utf-8', { fatal: true }).decode(data)
  const document = parseDocument(value, { version: '1.2', schema: 'core', uniqueKeys: true, stringKeys: true })
  if (document.errors.length || document.warnings.length) throw document.errors[0] ?? document.warnings[0]
  if (!isMap(document.contents)) throw new Error('根节点必须是映射')
  visit(document, (_key, node) => {
    if (isAlias(node) || (isNode(node) && (node.anchor || node.tag))) {
      throw new Error('禁止 YAML 锚点、别名或显式标签')
    }
    if (isPair(node)) {
      if (!isScalar(node.key) || typeof node.key.value !== 'string' || node.key.value === '<<') {
        throw new Error('配置键必须是字符串，禁止 YAML 合并键')
      }
    }
    if (isScalar(node)) {
      const value = node.value
      if (value == null || (typeof value === 'string' && value.includes('\0')) ||
          (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))) {
        throw new Error('配置含 null、NUL 或无效数字')
      }
    }
  })
  return json ? JSON.parse(value) : document.toJS({ maxAliasCount: 0 })
}

export function parseQywx<T>(data: Buffer, path: string, schema: z.ZodType<T>, json = false): T {
  try {
    return schema.parse(readDocument(data, json))
  } catch (error) {
    const details = error instanceof z.ZodError
      ? error.issues.map(issue => `${issue.path.join('.') || '$'} ${issue.message}`).join('，')
      : error instanceof Error ? error.message : String(error)
    throw new Error(`${path}：${details}`, { cause: error })
  }
}

const argv = z.array(text).min(1)
export const operationSchema = z.strictObject({ workdir: text, setup: z.array(text).optional(), command: argv })
const groupSchema = z.strictObject({
  description: z.string().optional(),
  workdir: text.optional(), setup: z.array(text).optional(), command: argv,
  interpreter: argv.optional(), environment: z.record(z.string().regex(envName), z.string()).optional(),
  user: text.optional(),
})
const groups = z.record(text, groupSchema).refine(entries => Object.keys(entries).length > 0)
const scheduling = z.strictObject({
  mode: z.enum(['sequential', 'parallel']).optional(), interval_seconds: z.number().int().min(0).max(3600).optional(),
}).optional()
export const startupSchema = z.union([
  z.strictObject({ executor: z.literal('none') }),
  z.strictObject({ executor: z.literal('tmux').optional(), groups, scheduling }),
  z.strictObject({
    executor: z.literal('tmux').optional(), scheduling,
    instances: z.record(text, z.strictObject({ service: text, groups, scheduling })).refine(entries => Object.keys(entries).length > 0),
  }),
])

function formatDate(time: number, format: string, offset: number) {
  const value = new Date(time + offset * 60_000)
  const pad = (number: number, width = 2) => String(number).padStart(width, '0')
  const parts: Record<string, string> = {
    Y: pad(value.getUTCFullYear(), 4), m: pad(value.getUTCMonth() + 1), d: pad(value.getUTCDate()),
    H: pad(value.getUTCHours()), M: pad(value.getUTCMinutes()), S: pad(value.getUTCSeconds()),
    f: pad(value.getUTCMilliseconds() * 1000, 6),
    z: `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`, '%': '%',
  }
  return format.replace(/%(.|$)/g, (_match, code: string) => {
    if (!Object.hasOwn(parts, code)) throw new Error(`不支持的时间格式：%${code}`)
    return parts[code]
  })
}

const templateEnvironmentKeys = ['DISPLAY', 'WAYLAND_DISPLAY', 'LANG', 'LC_ALL', 'TZ'] as const
export const qywxTemplateSnapshotSchema = z.strictObject({
  time: z.number().int(),
  timezoneOffset: z.number().int().min(-1440).max(1440),
  environment: z.partialRecord(z.enum(templateEnvironmentKeys), z.string()),
})
type QywxTemplateSnapshot = z.infer<typeof qywxTemplateSnapshotSchema>

export function qywxTemplateSnapshot(): QywxTemplateSnapshot {
  // The platform explicitly supplies presentation/locale settings. Credentials and arbitrary host env stay on the host.
  const now = new Date()
  const environment: QywxTemplateSnapshot['environment'] = {}
  for (const name of templateEnvironmentKeys) {
    const value = process.env[name]
    if (value !== undefined) environment[name] = value
  }
  return { time: now.getTime(), timezoneOffset: -now.getTimezoneOffset(), environment }
}

export function qywxTemplates(
  { time, timezoneOffset, environment }: QywxTemplateSnapshot,
  workspaceRoot: string, sdkRoot: string, file: string, declarations: Record<string, string>,
) {
  const variables = new Map<string, string>()
  function expand(value: string, sourceFile: string) {
    const paths: Record<string, string> = {
      SDK_ROOT: sdkRoot, QYWX_DIR: posix.join(sdkRoot, '.qywx'), QYWX_WORKSPACE: workspaceRoot,
      SOURCE_DIR: posix.dirname(sourceFile), SOURCE_FILE: sourceFile,
    }
    return value.replace(/(\$?)\$\{([^{}]*)\}|\$\{/g, (_match, escaped: string | undefined, key: string | undefined) => {
      if (!key) throw new Error(`模板未闭合、为空或含嵌套引用：${value}`)
      if (escaped) return '${' + key + '}'
      if (variables.has(key)) return variables.get(key)!
      if (Object.hasOwn(paths, key)) return paths[key]
      const envKey = key.slice(4) as keyof typeof environment
      if (key.startsWith('env:') && Object.hasOwn(environment, envKey)) return environment[envKey]!
      if (key.startsWith('date:')) return formatDate(time, key.slice(5), timezoneOffset)
      if (key.startsWith('utcdate:')) return formatDate(time, key.slice(8), 0)
      throw new Error(`模板参数不可用：${key}`)
    })
  }
  for (const [name, value] of Object.entries(declarations)) {
    if (!envName.test(name) || pathParameters.has(name)) throw new Error(`无效的 QYWX 变量：${name}`)
    variables.set(name, expand(value, file))
  }
  return { expand, variables }
}

export type QywxOperation = {
  name: string
  workdir: string
  setup: string[]
  command: string[]
  interpreter?: string[]
  environment?: Record<string, string>
  user?: string
}
