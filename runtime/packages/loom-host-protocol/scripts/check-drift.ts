/**
 * 检查 schemas/webview-host.json 是否与当前 zod schema 一致。
 *
 * 逻辑：
 * 1. 跑同样的 gen 逻辑生成临时输出
 * 2. 与 checked-in schemas/webview-host.json 字符串 diff
 * 3. 不一致 → 退出码 1 + 提示跑 npm run gen:schema
 *
 * 用法：bun run scripts/check-drift.ts
 */

import { readFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { zodToJsonSchema } from "zod-to-json-schema"
import * as webview from "../src/webview/index.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMAS_DIR = join(__dirname, "..", "schemas")
const CHECKED_IN = join(SCHEMAS_DIR, "webview-host.json")

const definitions: Record<string, unknown> = {}
for (const [name, value] of Object.entries(webview)) {
  if (!name.endsWith("Schema")) continue
  if (typeof value !== "object" || value === null) continue
  if (!("_def" in value)) continue
  try {
    definitions[name] = zodToJsonSchema(value as never, { name })
  } catch {
    /* fail-soft，跟 gen 一致 */
  }
}
const sortedDefinitions: Record<string, unknown> = {}
for (const key of Object.keys(definitions).sort()) {
  sortedDefinitions[key] = definitions[key]
}
const generated = `${JSON.stringify({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Loom Webview ↔ Host Protocol",
  definitions: sortedDefinitions,
}, null, 2)}\n`

let checkedIn: string
try {
  checkedIn = readFileSync(CHECKED_IN, "utf-8")
} catch {
  console.error(`✗ schemas/webview-host.json 不存在；跑 npm run gen:schema 生成 baseline`)
  process.exit(1)
}

if (generated === checkedIn) {
  console.log("✓ schemas/webview-host.json 与 zod schema 一致")
  process.exit(0)
} else {
  // 写临时文件方便 diff
  const tmp = mkdtempSync(join(tmpdir(), "loom-protocol-drift-"))
  const expectedPath = join(tmp, "expected.json")
  const actualPath = join(tmp, "actual.json")
  writeFileSync(expectedPath, generated)
  writeFileSync(actualPath, checkedIn)
  console.error("✗ schemas/webview-host.json 与 zod schema 漂移：")
  console.error(`  diff ${expectedPath} ${actualPath}`)
  console.error(`  跑 npm run gen:schema 重新生成`)
  process.exit(1)
}
