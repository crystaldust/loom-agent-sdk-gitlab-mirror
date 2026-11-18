import { z } from "zod"

/**
 * 更新频道枚举
 * 跨宿主 SSOT：所有宿主共享相同的频道定义
 */
export const UpdateChannelSchema = z.enum(["stable", "beta"])
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>

/**
 * Artifact 平台选择规则
 * 优先级：universal > platform-specific
 */
export const PLATFORM_KEY_PREFIX = "platform-"
export const UNIVERSAL_KEY = "universal"

/**
 * 平台标识符生成规则
 * 格式：{platform}-{arch}，例如：linux-x64, darwin-arm64, win32-x64, win32-arm64
 */
export function buildPlatformKey(platform: string, arch: string): string {
  return `${platform}-${arch}`
}

/**
 * 从 downloads map 中选择最佳 artifact
 * 优先选择 universal，否则选择平台特定版本
 */
export function selectArtifact(
  downloads: Record<string, string>,
  platformKey: string,
): string | null {
  // 优先 universal
  if (downloads[UNIVERSAL_KEY]) {
    return downloads[UNIVERSAL_KEY]
  }
  // 回退到平台特定
  if (downloads[platformKey]) {
    return downloads[platformKey]
  }
  return null
}

/**
 * passthrough 原因：releases.json 是 CI 侧持续演进的外部数据（manifest 不变式
 * 允许"只加 optional 字段"），消费端必须容忍未知字段，否则新增字段会让全量
 * 已发布版本的 updater 静默熄火。
 *
 * sha256 故意只声明为 z.string()，不在 schema 层做 64-hex 格式校验：本 schema 嵌在
 * ReleasesDataSchema 里被 updater 整体 safeParse，任何一个条目的 sha256 异常值都会让
 * 整份 manifest 解析失败 → 更新发现通道静默熄火（消费端 strict schema 杀更新通道，
 * 与 IntelliJ / VS 的宽松 JSON 解析对齐）。格式与哈希比对的强校验在安装期做
 * （src/updater.ts verifyDownloadedArtifact / Kotlin validateDownloadedArtifactHash /
 * C# ValidateDownloadedArtifactHash），fail-closed 只影响该次安装，不影响发现。
 */
export const ArtifactValidationSchema = z.object({
  sha256: z.string().optional(),
  // size 不锁 number：类型异常（字符串/小数/null）同样不能杀 parse，安装期
  // verifyDownloadedArtifact 以"非正整数即拒"强校验（三端一致）。
  size: z.unknown().optional(),
}).passthrough()
export type ArtifactValidation = z.infer<typeof ArtifactValidationSchema>

/**
 * Release 元数据 schema
 * 跨宿主 SSOT：所有宿主解析相同的 releases.json 结构
 *
 * 必填字段只保留 updater 真正消费的 load-bearing 三元组中的 version/downloads
 * （notes 仅用于展示，缺失降级为空串）；其余字段一律 optional + passthrough：
 * - CI 写入端（scripts/releases-manifest-core.mjs applyRelease）会附带
 *   publishedAt 等扩展字段，且 manifest 不变式约定后续"只加 optional 字段"
 * - 历史条目可能缺 date/changes
 * 收紧任何字段（必填化 / strict）都会让已发布版本对线上 manifest parse fail，
 * 自动更新通道本身就是修复通道，必须 fail-open。
 */
export const ReleaseVersionSchema = z.object({
  version: z.string(),
  date: z.string().optional(),
  notes: z.string().optional().default(""),
  changes: z.array(z.string()).optional(),
  downloads: z.record(z.string(), z.string()),
  // 预留验证字段
  validation: ArtifactValidationSchema.optional(),
}).passthrough()
export type ReleaseVersion = z.infer<typeof ReleaseVersionSchema>

/**
 * passthrough 原因：线上 releases.json 顶层还有 visualstudio / intellij / cli
 * 等其他产物线的版本块（releases-manifest-core.mjs emptyManifest），VSCode
 * updater 只消费 versions，但不得因其他键存在而判定整份 manifest 非法。
 */
export const ReleasesDataSchema = z.object({
  versions: z.array(ReleaseVersionSchema),
}).passthrough()
export type ReleasesData = z.infer<typeof ReleasesDataSchema>

/**
 * Semver 比较工具：判断 latest 是否新于 current
 * 跨宿主共享逻辑，避免各宿主重复实现
 */
export function compareReleaseVersions(latest: string, current: string): -1 | 0 | 1 | null {
  const parse = (raw: string) => {
    const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(raw)
    if (!match) return null
    const core = [Number(match[1]), Number(match[2]), Number(match[3])]
    const pre = match[4]?.split(".") ?? []
    if (core.some(n => !Number.isSafeInteger(n)) || pre.some(p => /^\d+$/.test(p) && p.length > 1 && p.startsWith("0"))) return null
    return { core, pre }
  }
  const left = parse(latest)
  const right = parse(current)
  if (!left || !right) return null
  for (let index = 0; index < 3; index++) {
    if (left.core[index] !== right.core[index]) return left.core[index] > right.core[index] ? 1 : -1
  }
  if (!left.pre.length && right.pre.length) return 1
  if (left.pre.length && !right.pre.length) return -1
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
    const a = left.pre[index]
    const b = right.pre[index]
    if (a === b) continue
    if (a === undefined) return -1
    if (b === undefined) return 1
    const numericA = /^\d+$/.test(a)
    const numericB = /^\d+$/.test(b)
    if (numericA && numericB) return BigInt(a) > BigInt(b) ? 1 : -1
    if (numericA !== numericB) return numericA ? -1 : 1
    return a > b ? 1 : -1
  }
  return 0
}

export function isNewerVersion(latest: string, current: string): boolean {
  // Existing consumers accept abbreviated versions; update discovery itself requires complete release versions.
  const expand = (value: string) => /^v?\d+(?:\.\d+)?$/.test(value)
    ? value + ".0".repeat(3 - value.replace(/^v/, "").split(".").length) : value
  return compareReleaseVersions(expand(latest), expand(current)) === 1
}

/**
 * Skip key 生成规则
 * 格式：{version}#{basename}，用于 globalState 存储跳过的版本
 */
export function buildSkipKey(version: string, vsixBasename: string): string {
  return `${version}#${vsixBasename}`
}

/**
 * 跳过版本匹配的兼容逻辑
 * 支持旧格式（仅 version）和新格式（version#basename）
 */
export function isVersionSkipped(
  storedSkipKey: string | undefined,
  version: string,
  vsixBasename: string,
): boolean {
  if (!storedSkipKey) return false
  const expectedKey = buildSkipKey(version, vsixBasename)
  // 新格式精确匹配 或 旧格式仅 version 匹配
  return storedSkipKey === expectedKey || storedSkipKey === version
}
