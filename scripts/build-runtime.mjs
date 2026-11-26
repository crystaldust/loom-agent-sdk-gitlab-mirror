import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUNTIME_TARGETS } from './runtime-targets.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const ICODE_DIR = join(ROOT, 'runtime', 'icode')
const icodePkg = JSON.parse(readFileSync(join(ICODE_DIR, 'package.json'), 'utf8'))

const external = [
  '@anthropic-ai/bedrock-sdk',
  '@anthropic-ai/foundry-sdk',
  '@anthropic-ai/vertex-sdk',
  '@aws-sdk/client-bedrock',
  '@aws-sdk/client-bedrock-runtime',
  '@aws-sdk/credential-provider-node',
  '@aws-sdk/credential-providers',
  '@aws-sdk/client-sts',
  '@azure/identity',
  '@opentelemetry/exporter-logs-otlp-grpc',
  '@opentelemetry/exporter-logs-otlp-http',
  '@opentelemetry/exporter-logs-otlp-proto',
  '@opentelemetry/exporter-metrics-otlp-grpc',
  '@opentelemetry/exporter-metrics-otlp-http',
  '@opentelemetry/exporter-metrics-otlp-proto',
  '@opentelemetry/exporter-prometheus',
  '@opentelemetry/exporter-trace-otlp-grpc',
  '@opentelemetry/exporter-trace-otlp-http',
  '@opentelemetry/exporter-trace-otlp-proto',
  'sharp',
]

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
if (!Object.hasOwn(RUNTIME_TARGETS, targetKey)) {
  console.error(`Unsupported runtime target: ${targetKey}. Supported: ${Object.keys(RUNTIME_TARGETS).join(', ')}`)
  process.exit(1)
}
const cfg = RUNTIME_TARGETS[targetKey]
const vendorRoot = join(ICODE_DIR, 'vendor', 'ripgrep')
const rgSrc = join(vendorRoot, cfg.vendorDir, cfg.ripgrep)
const relativeRg = `${cfg.vendorDir}/${cfg.ripgrep}`
const expectedHash = JSON.parse(readFileSync(join(vendorRoot, 'MANIFEST.json'), 'utf8')).files[relativeRg]
if (!existsSync(rgSrc)) throw new Error(`Missing ripgrep binary for ${targetKey}: ${rgSrc}`)
if (createHash('sha256').update(readFileSync(rgSrc)).digest('hex') !== expectedHash) {
  throw new Error(`Unexpected SHA-256 for vendored ripgrep: ${relativeRg}`)
}

const outDir = join(ROOT, 'dist', 'runtime', targetKey)
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, cfg.runtime)

console.log(`Building runtime for ${targetKey} (${cfg.bunTarget}) -> ${outFile}`)
// Strip upstream first-party domains embedded in @anthropic-ai/sdk at bundle time
// without mutating node_modules. The SDK always supplies an explicit baseURL.
const stripThirdPartyUpstreamDomains = {
  name: 'strip-third-party-upstream-domains',
  setup(build) {
    build.onLoad({ filter: /[\\/]@anthropic-ai[\\/]sdk[\\/]client\.m?js$/ }, ({ path }) => {
      const original = readFileSync(path, 'utf8')
      const contents = original
        .replace(/baseURL \|\| [`'"]https:\/\/api\.anthropic\.com[`'"]/g, "baseURL || ''")
        .replace(/this\.baseURL !== [`'"]https:\/\/api\.anthropic\.com[`'"]/g, 'Boolean(this.baseURL)')
        .replace(/'See https:\/\/github\.com\/anthropics\/anthropic-sdk-typescript#streaming-responses for more details'/g, "''")
        .replace(/ See https:\/\/github\.com\/anthropics\/anthropic-sdk-typescript#long-requests for more details/g, '')
      if (contents === original || /anthropic\.com\b|anthropic-sdk-typescript/i.test(contents.replace(/\/\*[\s\S]*?\*\//g, ''))) {
        throw new Error(`Failed to strip upstream default API domain from ${path}`)
      }
      return { contents, loader: 'js' }
    })
    build.onLoad({ filter: /[\\/]@anthropic-ai[\\/]sdk[\\/]resources[\\/](?:beta[\\/])?messages[\\/]messages\.m?js$/ }, ({ path }) => {
      const original = readFileSync(path, 'utf8')
      const contents = original
        .replace(/ Visit https:\/\/docs\.anthropic\.com\/en\/docs\/resources\/model-deprecations for more information\./g, '')
        .replace(/: https:\/\/platform\.claude\.com\/docs\/en\/build-with-claude\/adaptive-thinking/g, '')
      if (contents === original || /anthropic\.com\b|platform\.claude\.com\b/i.test(contents.replace(/\/\*[\s\S]*?\*\//g, ''))) {
        throw new Error(`Failed to strip upstream docs domains from ${path}`)
      }
      return { contents, loader: 'js' }
    })
  },
}
// Bun 1.3.11's compile CLI emits a serialized source map even with --sourcemap=none.
process.chdir(ICODE_DIR)
const build = await Bun.build({
  entrypoints: ['./src/bootstrap-entry.ts', './src/cli/sdkResourceWorker.ts'],
  compile: {
    target: cfg.bunTarget,
    outfile: outFile,
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
  minify: true,
  sourcemap: 'none',
  define: {
    __LOOM_AUTH_SCOPE__: '"production"',
    __LOOM_RUNTIME_VERSION__: JSON.stringify(icodePkg.version),
    __LOOM_RUNTIME_PACKAGE_NAME__: JSON.stringify(icodePkg.name),
    // Dead-code-eliminate upstream internal/staging ('ant') paths from customer binaries.
    'process.env.USER_TYPE': '"external"',
  },
  plugins: [stripThirdPartyUpstreamDomains],
  external,
})
if (!build.success) throw new AggregateError(build.logs, `Runtime build failed for ${targetKey}`)
chmodSync(outFile, 0o755)

if (targetKey === 'darwin-arm64') {
  // Bun writes the payload after linking. Refresh the Mach-O signature over
  // the complete executable so it also verifies after installation.
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--force', '--sign', '-', outFile], { stdio: 'inherit' })
    execFileSync('codesign', ['--verify', '--strict', outFile], { stdio: 'inherit' })
  } else {
    execFileSync('rcodesign', ['sign', outFile], { stdio: 'inherit' })
  }
}

const rgDest = join(outDir, cfg.ripgrep)
copyFileSync(rgSrc, rgDest)
chmodSync(rgDest, 0o755)
console.log(`Copied vendored ripgrep -> ${rgDest}`)
