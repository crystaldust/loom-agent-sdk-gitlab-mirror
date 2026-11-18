import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'

/**
 * 图片解析结果的本地缓存（spec 2026-08-05 §5）。
 *
 * 目的：同一批图不重复解析。最主要的受益场景是**会话恢复** —— 打开一个带截图的老会话，历史图
 * 的描述直接从盘上取，零额外请求；其次是同一 turn 内 queryLoop 重入、重试、以及跨会话重复粘贴
 * 同一批截图。
 *
 * 落在 `<LOOM_CONFIG_DIR>/image-store/parse/<key 前 2 位>/<key>.json`。与像素仓同一个根目录，
 * 因为二者的生命周期绑在一起：像素被回收时它的描述也就没有意义了。宿主侧的 sweep 按 sidecar 里
 * 记的 `refs` 判断是否还有人引用。
 *
 * ⚠️ 只有 VSCode 的仓与这里同根（`~/.loom`）。IntelliJ 的仓在每个项目目录下、VS 的在 APPDATA
 * （spec §13.2），所以它们的 sweep 扫不到自己那批图的 sidecar、保护期一过会误删。这是**有意
 * 接受**的：sidecar 是纯缓存，跨宿主误删只造成一次重解析。别据此把仓合并回一个 —— 合并会让
 * 「扫不到的引用被当成无引用删掉」发生在**像素**上，那是真丢数据。
 *
 * ⚠️ 缓存键是**整批图的组合**（有序 refs + 指令版本 + focus），不是单张图。因为解析的最小单位
 * 就是一批：一次请求产出的是覆盖这批图的一段描述（"[图2] 是 [图1] 点击后的结果"这类跨图关系正是
 * 批量解析的价值），拆到单图存会把同一段文本重复存 N 份且在重新分批时对不上。代价是"同一张图
 * 出现在另一条消息里"命中不了 —— 那需要重新解析，可以接受。
 *
 * 整个模块 fail-safe：任何 IO / 解析异常都当缓存未命中，绝不让缓存层的故障影响会话。
 */

/** 解析指令版本。指令措辞一改就 +1 —— 旧 sidecar 自然失效（键里带它），不需要迁移或批量清理。 */
export const PARSE_INSTRUCTION_VERSION = 1

const IMAGE_STORE_DIR = 'image-store'
const PARSE_SUBDIR = 'parse'

interface ParseCacheEntry {
  version: number
  /** 这批图的有序 ref 列表。宿主 sweep 据此判断"还有没有人引用"，别删。 */
  refs: string[]
  text: string
  createdAt: number
  focus?: string
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/**
 * 内容寻址：图片 base64 → ref。
 *
 * 三宿主（TS / Kotlin / C#）必须算出同一个值 —— 它们读写同一个仓。算的是 base64 **字符串**的
 * sha256 而不是解码后的字节：base64 是三端共同持有的形态（webview 传来的、会话 JSON 里存的、
 * initialMessages 里发的都是它），少一次解码也少一处三端可能不一致的地方。
 */
export function imageRef(base64: string): string {
  return sha256(base64)
}

/** 从媒体块里取 base64；非 base64 source（url 等）返回 null，调用方据此放弃缓存。 */
export function refOfBlock(block: unknown): string | null {
  const src = (block as { source?: { type?: string; data?: unknown } } | null)?.source
  if (src?.type !== 'base64' || typeof src.data !== 'string' || src.data === '') return null
  return imageRef(src.data)
}

/** 整批图的缓存键。版本与 focus 进键 —— 换指令或换关注点都应该是另一条缓存。 */
export function batchParseKey(refs: readonly string[], focus?: string): string {
  return sha256(`v${PARSE_INSTRUCTION_VERSION}|${refs.join(',')}|${focus ?? ''}`)
}

function parseCachePath(key: string): string {
  return join(getClaudeConfigHomeDir(), IMAGE_STORE_DIR, PARSE_SUBDIR, key.slice(0, 2), `${key}.json`)
}

/**
 * 读缓存。命中返回描述文本，否则 null。
 *
 * version 不匹配也当未命中：键里已经带了版本，理论上撞不上，但盘上的文件可能是手工改过或来自
 * 别的分支——以文件内容为准更保险。
 */
export function readParseCache(refs: readonly string[], focus?: string): string | null {
  if (refs.length === 0) return null
  try {
    const raw = readFileSync(parseCachePath(batchParseKey(refs, focus)), 'utf-8')
    const entry = JSON.parse(raw) as ParseCacheEntry
    if (entry?.version !== PARSE_INSTRUCTION_VERSION) return null
    return typeof entry.text === 'string' && entry.text !== '' ? entry.text : null
  } catch {
    return null
  }
}

/** 写缓存。失败静默 —— 下次重新解析而已，不该影响本轮。 */
export function writeParseCache(refs: readonly string[], text: string, focus?: string): void {
  if (refs.length === 0 || text === '') return
  try {
    const p = parseCachePath(batchParseKey(refs, focus))
    mkdirSync(join(p, '..'), { recursive: true })
    const entry: ParseCacheEntry = {
      version: PARSE_INSTRUCTION_VERSION,
      refs: [...refs],
      text,
      createdAt: Date.now(),
      ...(focus !== undefined ? { focus } : {}),
    }
    writeFileSync(p, JSON.stringify(entry), { mode: 0o600 })
  } catch {
    /* 缓存写失败不影响会话 */
  }
}
