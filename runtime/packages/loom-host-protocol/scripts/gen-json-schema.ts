/**
 * 把 webview/* 各域的 zod schema 转成单个 JSON Schema 文件。
 * 失败时 fail-soft：单个 schema 转换失败 log + skip，不阻断整体。
 *
 * 用法：bun run scripts/gen-json-schema.ts
 * 输出：schemas/webview-host.json
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { zodToJsonSchema } from "zod-to-json-schema"
import * as webview from "../src/webview/index.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMAS_DIR = join(__dirname, "..", "schemas")
mkdirSync(SCHEMAS_DIR, { recursive: true })

const definitions: Record<string, unknown> = {}
let ok = 0
let skipped = 0
const skippedReasons: Array<{ name: string; error: string }> = []

for (const [name, value] of Object.entries(webview)) {
  if (!name.endsWith("Schema")) continue
  if (typeof value !== "object" || value === null) continue
  if (!("_def" in value)) continue
  try {
    const json = zodToJsonSchema(value as never, { name })
    definitions[name] = json
    ok++
  } catch (err) {
    skipped++
    skippedReasons.push({ name, error: (err as Error).message })
  }
}

// 按 key 字典序排序（diff 稳定）
const sortedDefinitions: Record<string, unknown> = {}
for (const key of Object.keys(definitions).sort()) {
  sortedDefinitions[key] = definitions[key]
}

const out = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Loom Webview ↔ Host Protocol",
  definitions: sortedDefinitions,
}
writeFileSync(join(SCHEMAS_DIR, "webview-host.json"), `${JSON.stringify(out, null, 2)}\n`)
console.log(`OK webview-host.json: ${ok} schemas (${skipped} skipped)`)
if (skippedReasons.length > 0) {
  for (const { name, error } of skippedReasons) {
    console.log(`   - skipped ${name}: ${error}`)
  }
}
