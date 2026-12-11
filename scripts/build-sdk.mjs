import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleDeclarations } from './bundle-declarations.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DIST_ESM = join(ROOT, 'dist', 'esm')
const DIST_CJS = join(ROOT, 'dist', 'cjs')
const SDK_VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
if (typeof SDK_VERSION !== 'string' || SDK_VERSION.trim().length === 0) {
  throw new Error('package.json must declare a non-empty version string.')
}

for (const dir of [DIST_ESM, DIST_CJS]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

// 1. Emit clean TypeScript declarations without source maps or comments
const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json', '--emitDeclarationOnly'], {
  cwd: ROOT,
  stdio: 'inherit',
})
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.cjs.json', '--emitDeclarationOnly'], {
  cwd: ROOT,
  stdio: 'inherit',
})
bundleDeclarations(DIST_ESM)
bundleDeclarations(DIST_CJS)

// 2. Bundle and minify SDK code and validation dependencies into each entrypoint.
const skillCatalogWorkerSource = execFileSync('bun', [
  'build', './src/skillCatalogWorker.ts', '--target=node', '--format=cjs', '--minify', '--sourcemap=none',
], { cwd: ROOT, encoding: 'utf8' })

execFileSync(
  'bun',
  [
    'build',
    './src/index.ts',
    '--target=node',
    '--format=esm',
    '--define',
    '__LOOM_SDK_DIRNAME__=undefined',
    '--define',
    `__LOOM_SDK_VERSION__=${JSON.stringify(SDK_VERSION)}`,
    '--define',
    `__LOOM_SKILL_CATALOG_WORKER_SOURCE__=${JSON.stringify(skillCatalogWorkerSource)}`,
    '--minify',
    '--sourcemap=none',
    '--outfile',
    join(DIST_ESM, 'index.js'),
  ],
  { cwd: ROOT, stdio: 'inherit' },
)

execFileSync(
  'bun',
  [
    'build',
    './src/index.ts',
    '--target=node',
    '--format=cjs',
    '--minify',
    '--sourcemap=none',
    '--banner',
    'var __LOOM_SDK_DIRNAME__=__dirname;',
    '--define',
    'import.meta.url=""',
    '--define',
    `__LOOM_SDK_VERSION__=${JSON.stringify(SDK_VERSION)}`,
    '--define',
    `__LOOM_SKILL_CATALOG_WORKER_SOURCE__=${JSON.stringify(skillCatalogWorkerSource)}`,
    '--outfile',
    join(DIST_CJS, 'index.js'),
  ],
  { cwd: ROOT, stdio: 'inherit' },
)

// 3. Write module-type manifests
writeFileSync(join(DIST_ESM, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n')
writeFileSync(join(DIST_CJS, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n')
const zodDir = join(ROOT, 'node_modules', 'zod')
const zodVersion = JSON.parse(readFileSync(join(zodDir, 'package.json'), 'utf8')).version
const ripgrepDir = join(ROOT, 'runtime', 'icode', 'vendor', 'ripgrep')
const { version: ripgrepVersion } = JSON.parse(readFileSync(join(ripgrepDir, 'MANIFEST.json'), 'utf8'))
const ripgrepNotices = ['COPYING', 'LICENSE-MIT', 'UNLICENSE']
  .map(file => readFileSync(join(ripgrepDir, file), 'utf8'))
  .join('\n')
const unpdfDir = join(ROOT, 'runtime', 'icode', 'node_modules', 'unpdf')
const pdfLicenseDir = join(unpdfDir, 'dist', 'licenses')
const cMapLicense = join(ROOT, 'runtime', 'icode', 'vendor', 'pdfjs-cmaps', 'LICENSE')
const pdfNotices = [cMapLicense, join(unpdfDir, 'LICENSE'), ...readdirSync(pdfLicenseDir).sort().map(name => join(pdfLicenseDir, name))]
  .map(file => readFileSync(file, 'utf8')).join('\n')
const docxNotices = ['yauzl', 'pend', 'saxes', 'xmlchars'].map(name => {
  const dir = join(ROOT, 'runtime', 'icode', 'node_modules', name)
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  // The published saxes 6.0.0 tarball omits the upstream license file.
  const license = name === 'saxes' ? join(ROOT, 'runtime', 'icode', 'vendor', 'saxes-LICENSE') : join(dir, 'LICENSE')
  return name + ' ' + version + '\n\n' + readFileSync(license, 'utf8')
}).join('\n\n')
const fflateDir = join(ROOT, 'node_modules', 'fflate')
const { version: fflateVersion } = JSON.parse(readFileSync(join(fflateDir, 'package.json'), 'utf8'))
const fflateNotice = `fflate ${fflateVersion}\n\n${readFileSync(join(fflateDir, 'LICENSE'), 'utf8')}`
writeFileSync(
  join(ROOT, 'dist', 'THIRD_PARTY_NOTICES.txt'),
  `Zod ${zodVersion}\n\n${readFileSync(join(zodDir, 'LICENSE'), 'utf8')}\n\nripgrep ${ripgrepVersion}\n\n${ripgrepNotices}\n\nunpdf and PDF.js\n\n${pdfNotices}\n\n${docxNotices}\n\n${fflateNotice}`,
)
console.log('Built minified single-file ESM and CJS SDK bundles.')
