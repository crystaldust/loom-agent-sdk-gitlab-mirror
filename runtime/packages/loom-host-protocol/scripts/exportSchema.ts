import { writeFileSync, readFileSync, existsSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { zodToJsonSchema } from "zod-to-json-schema"
import { Data } from "../src/index"

const SCHEMA_PATH = join(__dirname, "../schema/LogEvent.schema.json")

export function generateSchemaJson(): any {
  return zodToJsonSchema(Data.LogEventSchema, {
    name: "LogEvent",
    target: "openApi3",
    $refStrategy: "none",
  })
}

function main() {
  const args = process.argv.slice(2)
  const check = args.includes("--check")
  const fresh = generateSchemaJson()
  const freshJson = JSON.stringify(fresh, null, 2) + "\n"

  if (check) {
    if (!existsSync(SCHEMA_PATH)) {
      console.error(`✗ Schema 文件不存在: ${SCHEMA_PATH}`)
      console.error(`  跑 'npm run export:schema' 生成`)
      process.exit(1)
    }
    const committed = readFileSync(SCHEMA_PATH, "utf8")
    if (committed !== freshJson) {
      console.error("✗ LogEvent schema drift detected.")
      console.error(`  SSOT: packages/loom-host-protocol/src/data/log.ts`)
      console.error(`  Regenerate via 'npm run export:schema'`)
      process.exit(1)
    }
    console.log("✓ Schema 与入仓文件一致")
    return
  }

  mkdirSync(dirname(SCHEMA_PATH), { recursive: true })
  writeFileSync(SCHEMA_PATH, freshJson, "utf8")
  console.log(`✓ Schema 已写入 ${SCHEMA_PATH}`)
}

if (require.main === module) main()
