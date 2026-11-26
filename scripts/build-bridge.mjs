import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUNTIME_TARGETS } from './runtime-targets.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const SDK_VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
if (typeof SDK_VERSION !== 'string' || SDK_VERSION.trim().length === 0) {
  throw new Error('package.json must declare a non-empty version string.')
}

function parseTarget() {
  const args = process.argv.slice(2)
  if (args.includes('--host')) {
    return `${process.platform}-${process.arch}`
  }
  const idx = args.indexOf('--target')
  if (idx !== -1 && args[idx + 1]) {
    return args[idx + 1]
  }
  return 'linux-x64'
}

const targetKey = parseTarget()
if (!Object.hasOwn(RUNTIME_TARGETS, targetKey) || !RUNTIME_TARGETS[targetKey].bridge) {
  console.error(`Unsupported container bridge target: ${targetKey}`)
  process.exit(1)
}
const cfg = RUNTIME_TARGETS[targetKey]
const outDir = join(ROOT, 'dist', 'runtime', targetKey)
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, cfg.bridge)

const skillCatalogWorkerSource = execFileSync('bun', [
  'build', './src/skillCatalogWorker.ts', '--target=node', '--format=cjs', '--minify', '--sourcemap=none',
], { cwd: ROOT, encoding: 'utf8' })

console.log(`Building container bridge for ${targetKey} (${cfg.bunTarget}) -> ${outFile}`)
process.chdir(ROOT)
const build = await Bun.build({
  entrypoints: ['./src/container/bridgeEntry.ts'],
  compile: {
    target: cfg.bunTarget,
    outfile: outFile,
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
  minify: true,
  sourcemap: 'none',
  define: {
    __LOOM_SDK_DIRNAME__: 'undefined',
    __LOOM_SDK_VERSION__: JSON.stringify(SDK_VERSION),
    __LOOM_BRIDGE_COMPILED__: 'true',
    __LOOM_SKILL_CATALOG_WORKER_SOURCE__: JSON.stringify(skillCatalogWorkerSource),
    'process.env.NODE_ENV': '"production"',
  },
})
if (!build.success) throw new AggregateError(build.logs, `Container bridge build failed for ${targetKey}`)
chmodSync(outFile, 0o755)
console.log(`Built ${outFile}`)
