import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNoEmbeddedSourceMaps } from './runtime-sourcemap.mjs'
import {
  CONTAINER_BRIDGE_TARGETS,
  DELIVERY_TARGETS,
  FORBIDDEN_INTERNAL_DOMAINS,
  REQUIRED_INTEGRATION_DOCS,
  RUNTIME_TARGETS,
} from './runtime-targets.mjs'
import {
  assertDeliveryVersionUpgradeReady,
  assertVersionSync,
  parsePackDeliveryArgs,
  readSdkVersion,
  resolveNextVersion,
  syncVersionFiles,
  tarballNameForVersion,
  updateElectronLockIntegrity,
} from './version-lib.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DELIVERY_DIR = join(ROOT, 'dist', 'delivery')
const BIN_DIR = join(ROOT, 'bin')
const ripgrepHashes = JSON.parse(readFileSync(join(ROOT, 'runtime', 'icode', 'vendor', 'ripgrep', 'MANIFEST.json'), 'utf8')).files
// Bun 1.3.11 embeds these upstream CI paths in native Rust/JSC diagnostics.
// The project checkout is forbidden even if it happens to match a vendor prefix.
const bunMacDiagnostics = [
  /^\/Users\/administrator\/Library\/Services\/buildkite-agent\/builds\/darwin-aarch64-15-1\/bun\/bun\/vendor\/lolhtml\/src\/[\w/.-]+\.rs$/,
  /^\/Users\/runner\/work\/_temp\/webkit-release\/(?:WTF\/Headers\/wtf|JavaScriptCore\/DerivedSources)\/[\w/.-]+\.h$/,
]

// The archive also ships Unix binaries whose mode bits must survive npm pack.
if (process.platform === 'win32') {
  throw new Error('Build the multi-platform delivery tarball on macOS or Linux to preserve Unix executable modes.')
}

const { bump, allowSameVersion } = parsePackDeliveryArgs(process.argv.slice(2))
let sdkVersion = readSdkVersion(ROOT)
if (bump !== null) {
  const nextVersion = resolveNextVersion(sdkVersion, bump)
  assertDeliveryVersionUpgradeReady(ROOT, nextVersion)
  const { modified } = syncVersionFiles(ROOT, nextVersion)
  assertVersionSync(ROOT)
  console.log(`Bumped @loom/agent-sdk version: ${sdkVersion} -> ${nextVersion}`)
  if (modified.length > 0) {
    console.log('Updated version references:', modified.join(', '))
  }
  sdkVersion = nextVersion
} else {
  sdkVersion = assertVersionSync(ROOT)
  if (!allowSameVersion) {
    assertDeliveryVersionUpgradeReady(ROOT, sdkVersion)
  }
}
const expectedTgzName = tarballNameForVersion(sdkVersion)

execFileSync('npm', ['run', 'typecheck'], { cwd: ROOT, stdio: 'inherit' })
execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' })
for (const target of DELIVERY_TARGETS) {
  execFileSync('bun', ['--no-env-file', join(__dirname, 'build-runtime.mjs'), '--target', target], { cwd: ROOT, stdio: 'inherit' })
}
for (const target of CONTAINER_BRIDGE_TARGETS) {
  execFileSync('bun', ['--no-env-file', join(__dirname, 'build-bridge.mjs'), '--target', target], { cwd: ROOT, stdio: 'inherit' })
}

rmSync(BIN_DIR, { recursive: true, force: true })

const requiredBinaries = []
const requiredDocs = [
  'package/README.md',
  'package/docs/integration.md',
  ...REQUIRED_INTEGRATION_DOCS.map((doc) => `package/docs/integration/${doc}`),
]
const packagedRipgrepHashes = new Map()
const packagedRuntimePlatforms = new Map()
for (const target of DELIVERY_TARGETS) {
  const { runtime, ripgrep, bridge, vendorDir } = RUNTIME_TARGETS[target]
  const outDir = join(BIN_DIR, target)
  mkdirSync(outDir, { recursive: true })
  const filesToCopy = [runtime, ripgrep]
  if (CONTAINER_BRIDGE_TARGETS.includes(target) && bridge) {
    filesToCopy.push(bridge)
  }
  for (const file of filesToCopy) {
    const dest = join(outDir, file)
    copyFileSync(join(ROOT, 'dist', 'runtime', target, file), dest)
    chmodSync(dest, 0o755)
    requiredBinaries.push(`package/bin/${target}/${file}`)
  }
  packagedRipgrepHashes.set(`package/bin/${target}/${ripgrep}`, ripgrepHashes[`${vendorDir}/${ripgrep}`])
  packagedRuntimePlatforms.set(`package/bin/${target}/${runtime}`, target.split('-')[0])
  if (CONTAINER_BRIDGE_TARGETS.includes(target) && bridge) {
    packagedRuntimePlatforms.set(`package/bin/${target}/${bridge}`, target.split('-')[0])
  }
}

// Only publish an archive after every delivery check has passed.
const staged = mkdtempSync(join(dirname(DELIVERY_DIR), '.loom-delivery-'))
try {
  const packStdout = execFileSync('npm', ['pack', '--pack-destination', staged, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  const packInfo = JSON.parse(packStdout)
  const tgzName = packInfo[0]?.filename
  if (typeof tgzName !== 'string' || basename(tgzName) !== tgzName || !tgzName.endsWith('.tgz')) {
    throw new Error(`Unexpected npm pack output: ${packStdout}`)
  }
  if (tgzName !== expectedTgzName) {
    throw new Error(`Unexpected delivery tarball name: expected ${expectedTgzName}, got ${tgzName}`)
  }
  const tgzPath = join(staged, tgzName)

  // Verify the actual archive retains the required binaries and excludes source.
  const tarEntries = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)

  for (const requiredEntry of [...requiredBinaries, ...requiredDocs]) {
    if (!tarEntries.includes(requiredEntry)) {
      throw new Error(`Delivery tarball missing required entry: ${requiredEntry}`)
    }
  }

  const forbidden = tarEntries.filter(
    (e) =>
      e.startsWith('package/src/') ||
      e.startsWith('package/runtime/') ||
      e.startsWith('package/tests/') ||
      e.startsWith('package/dist/runtime/') ||
      (e.startsWith('package/docs/') && !e.endsWith('/') && !e.endsWith('.md')) ||
      e === 'package/.DS_Store' ||
      e.endsWith('/.DS_Store') ||
      (e.endsWith('.d.ts') && !/^package\/dist\/(esm|cjs)\/index\.d\.ts$/.test(e)) ||
      e.endsWith('.map'),
  )
  if (forbidden.length > 0) {
    throw new Error(`Delivery tarball contains forbidden files: ${forbidden.join(', ')}`)
  }

  const unpacked = mkdtempSync(join(tmpdir(), 'loom-delivery-check-'))
  try {
    execFileSync('tar', ['-xzpf', tgzPath, '-C', unpacked])
    for (const entry of requiredBinaries) {
      const artifact = statSync(join(unpacked, entry))
      if (!artifact.isFile() || (artifact.mode & 0o777) !== 0o755) {
        throw new Error(`Expected regular executable (0755): ${entry}`)
      }
    }
    if (process.platform === 'darwin') {
      for (const file of ['loom-runtime', 'rg']) {
        execFileSync('codesign', ['--verify', '--strict', join(unpacked, 'package', 'bin', 'darwin-arm64', file)])
      }
    }
    for (const entry of tarEntries) {
      if (entry.endsWith('/')) continue
      const content = readFileSync(join(unpacked, entry))
      const platform = packagedRuntimePlatforms.get(entry)
      if (platform) {
        try {
          const moduleCount = assertNoEmbeddedSourceMaps(content, platform)
          console.log(`Verified no embedded source maps in ${entry} (modules checked: ${moduleCount})`)
        } catch (cause) {
          throw new Error(`Runtime source map verification failed: ${entry}`, { cause })
        }
      }
      if (content.includes(ROOT)) throw new Error(`Delivery member leaks the project build path: ${entry}`)
      if (packagedRipgrepHashes.has(entry)) {
        // Official, hash-pinned ripgrep may embed its own CI diagnostic paths.
        if (createHash('sha256').update(content).digest('hex') !== packagedRipgrepHashes.get(entry)) {
          throw new Error(`Packaged ripgrep does not match the pinned upstream binary: ${entry}`)
        }
        continue
      }
      const text = content.toString('latin1')
      const macPaths = text.match(/\/Users\/[^/\s\x00"']+\/[^\s\x00"'\\]+/g) ?? []
      const leakedMacPath = macPaths.some(path => entry !== 'package/bin/darwin-arm64/loom-runtime' ||
        !bunMacDiagnostics.some(pattern => pattern.test(path)))
      const leakedWindowsPath = /[A-Za-z]:(\\{1,2}|\/)Users\1[^\\/\s\x00"']+[\\/]/i.test(text)
      if (leakedMacPath || leakedWindowsPath) {
        throw new Error(`Delivery member leaks an absolute build-host path: ${entry}`)
      }
      if (/\.(?:js|ts)$/.test(entry) && /[#@]\s*source(?:Mapping)?URL\s*=/.test(content.toString('utf8'))) {
        throw new Error(`Delivery member contains source-map metadata: ${entry}`)
      }
      if (platform || /\.(?:js|cjs|mjs)$/.test(entry)) {
        const lower = text.toLowerCase()
        const leakedDomains = FORBIDDEN_INTERNAL_DOMAINS.filter((domain) => lower.includes(domain))
        if (leakedDomains.length > 0) {
          throw new Error(`Delivery member leaks internal/staging domains (${leakedDomains.join(', ')}): ${entry}`)
        }
      }
    }
    copyFileSync(join(unpacked, 'package', 'docs', 'integration.md'), join(staged, 'INTEGRATION.md'))
    cpSync(join(unpacked, 'package', 'docs', 'integration'), join(staged, 'integration'), { recursive: true })
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }

  const checksum = createHash('sha256').update(readFileSync(tgzPath)).digest('hex')
  const checksumLines = [`${checksum}  ${tgzName}`]
  writeFileSync(join(staged, 'SHA256SUMS'), checksumLines.join('\n') + '\n')

  mkdirSync(DELIVERY_DIR, { recursive: true })
  rmSync(join(DELIVERY_DIR, 'integration'), { recursive: true, force: true })
  for (const existing of readdirSync(DELIVERY_DIR)) {
    if (/^loom-agent-sdk-.+\.tgz$/.test(existing) && existing !== tgzName) {
      rmSync(join(DELIVERY_DIR, existing), { force: true })
    }
  }
  for (const file of ['INTEGRATION.md', 'integration', 'SHA256SUMS', tgzName]) {
    renameSync(join(staged, file), join(DELIVERY_DIR, file))
  }
  const deliveredTgzPath = join(DELIVERY_DIR, tgzName)
  if (updateElectronLockIntegrity(ROOT, sdkVersion, deliveredTgzPath)) {
    console.log('Updated examples/electron/package-lock.json integrity for', tgzName)
  }

  console.log('\nDelivery artifacts ready in dist/delivery/:')
  for (const entry of tarEntries) {
    console.log('  [tgz]', entry)
  }
  console.log('Checksums:\n' + checksumLines.join('\n'))
} finally {
  rmSync(staged, { recursive: true, force: true })
}
