import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { bundleDeclarations } from '../../scripts/bundle-declarations.mjs'
import { assertNoEmbeddedSourceMaps } from '../../scripts/runtime-sourcemap.mjs'
import { CONTAINER_BRIDGE_TARGETS, DELIVERY_TARGETS, REQUIRED_INTEGRATION_DOCS, RUNTIME_TARGETS } from '../../scripts/runtime-targets.mjs'
import {
  assertDeliveryVersionUpgradeReady,
  assertVersionSync,
  compareSemver,
  parsePackDeliveryArgs,
  readSdkVersion,
  resolveNextVersion,
  syncVersionFiles,
  tarballNameForVersion,
  verifyVersionSync,
} from '../../scripts/version-lib.mjs'
import { loadSettings, saveSettingsFile } from '../../examples/electron/settings.js'

describe('delivery declarations', () => {
  it('ships only public symbols and their types, without internal module declarations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-declarations-'))
    try {
      writeFileSync(join(dir, 'index.d.ts'), "export { PublicError } from './errors.js';\nexport type { PublicOptions } from './types.js';\nexport declare function create(options: import('./types.js').PublicOptions): void;\n")
      writeFileSync(join(dir, 'errors.d.ts'), "export declare class PublicError extends Error { readonly code: 'invalid'; }\nexport declare function privateHelper(): void;\n")
      writeFileSync(join(dir, 'types.d.ts'), 'export interface PublicOptions { value: string; }\nexport interface InternalOptions { secret: string; }\n')
      bundleDeclarations(dir)
      const declaration = readFileSync(join(dir, 'index.d.ts'), 'utf8')
      expect(readdirSync(dir)).toEqual(['index.d.ts'])
      expect(declaration).toContain('class PublicError')
      expect(declaration).toContain('interface PublicOptions')
      expect(declaration).not.toMatch(/privateHelper|InternalOptions/)
      expect(declaration).not.toContain("import('./types.js')")
      const program = ts.createProgram([join(dir, 'index.d.ts')], { noEmit: true, skipLibCheck: false, types: [] })
      expect(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('self-contained delivery package', () => {
  it('loads CJS and ESM after unpacking without installing or linking dependencies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-standalone-package-'))
    const packageDir = join(dir, 'node_modules', '@loom', 'agent-sdk')
    const sdkVersion = assertVersionSync(process.cwd())
    const tgzName = tarballNameForVersion(sdkVersion)
    const deliveryDir = join(process.cwd(), 'dist', 'delivery')
    try {
      const deliveryTarballs = readdirSync(deliveryDir).filter((name) => /^loom-agent-sdk-.+\.tgz$/.test(name))
      expect(deliveryTarballs).toEqual([tgzName])
      const checksums = readFileSync(join(deliveryDir, 'SHA256SUMS'), 'utf8').trim()
      expect(checksums).toMatch(new RegExp(`^[0-9a-f]{64}  ${tgzName.replace(/\./g, '\\.')}$`))

      const electronLock = JSON.parse(readFileSync(join(process.cwd(), 'examples', 'electron', 'package-lock.json'), 'utf8'))
      const archiveIntegrity = createHash('sha512').update(readFileSync(join(deliveryDir, tgzName))).digest('base64')
      expect(electronLock.packages['node_modules/@loom/agent-sdk'].integrity).toBe(`sha512-${archiveIntegrity}`)

      mkdirSync(packageDir, { recursive: true })
      execFileSync('tar', ['-xzf', join(deliveryDir, tgzName), '-C', packageDir, '--strip-components=1'])
      const skillsDir = join(dir, 'skills')
      mkdirSync(join(skillsDir, 'fixture-skill'), { recursive: true })
      writeFileSync(join(skillsDir, 'fixture-skill', 'SKILL.md'), '---\nname: fixture-skill\ndescription: Package worker fixture\n---\nRead the instructions.')
      const env = { ...process.env, HOME: dir, USERPROFILE: dir, NODE_PATH: '', NODE_OPTIONS: '' }
      for (const format of ['cjs', 'esm']) {
        const load = format === 'cjs' ? "require('@loom/agent-sdk')" : "await import('@loom/agent-sdk')"
        const code = `
          (async () => {
            const sdk = ${load};
            for (const fn of ['createAgentSession','resumeAgentSession','createSessionManager','getContainerMountSpecs','listSessions','getSessionMessages','hasPersistedSession','deletePersistedSession','listSkills','AgentSdkError']) {
              if (typeof sdk[fn] !== 'function') throw new Error('Invalid public export: ' + fn);
            }
            const catalog = await sdk.listSkills({ skillsDirs: [process.argv[1]] });
            if (catalog.skills[0]?.name !== 'fixture-skill') throw new Error('The packaged skill catalog worker failed');
          })().catch(error => { console.error(error); process.exitCode = 1 });
        `
        execFileSync(process.execPath, [...(format === 'esm' ? ['--input-type=module'] : []), '-e', code, skillsDir], {
          cwd: dir, env, stdio: 'pipe', timeout: 10000,
        })
        const bundle = readFileSync(join(packageDir, 'dist', format, 'index.js'), 'utf8')
        expect(bundle).toContain(`"${sdkVersion}"`)
      }
      for (const relDts of ['dist/esm/index.d.ts', 'dist/cjs/index.d.ts']) {
        const dts = readFileSync(join(packageDir, relDts), 'utf8')
        expect(dts).not.toMatch(/\bconfigDir\b|\bruntimePath\b|\bripgrepPath\b|\bInternalSdkDeps\b|\bContainerRuntimeAdapter\b|\bproxyToken\b|\bHostLlmProxy\b/)
        expect(dts).toContain('listSessions')
        expect(dts).toContain('getSessionMessages')
        expect(dts).toContain('resumeAgentSession')
        expect(dts).toContain('createSessionManager')
        expect(dts).toContain('getContainerMountSpecs')
        expect(dts).toContain('listSkills')
      }
      const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
      expect(manifest.version).toBe(sdkVersion)
      expect(Object.keys(manifest.dependencies ?? {})).toEqual([])
      const notices = readFileSync(join(packageDir, 'dist', 'THIRD_PARTY_NOTICES.txt'), 'utf8')
      expect(notices).toContain('MIT License')
      expect(notices).toContain(readFileSync(join(process.cwd(), 'runtime/icode/vendor/pdfjs-cmaps/LICENSE'), 'utf8'))
      expect(notices).toContain(readFileSync(join(process.cwd(), 'node_modules/fflate/LICENSE'), 'utf8'))
      const integrationGuide = readFileSync(join(process.cwd(), 'docs', 'integration.md'), 'utf8')
      expect(readFileSync(join(packageDir, 'docs', 'integration.md'), 'utf8')).toBe(integrationGuide)
      expect(readFileSync(join(process.cwd(), 'dist', 'delivery', 'INTEGRATION.md'), 'utf8')).toBe(integrationGuide)
      const moduleDocs = readdirSync(join(process.cwd(), 'docs', 'integration')).sort()
      expect(moduleDocs).toEqual([...REQUIRED_INTEGRATION_DOCS].sort())
      expect(readdirSync(join(packageDir, 'docs', 'integration')).sort()).toEqual(moduleDocs)
      expect(readdirSync(join(process.cwd(), 'dist', 'delivery', 'integration')).sort()).toEqual(moduleDocs)
      for (const doc of moduleDocs) {
        const expected = readFileSync(join(process.cwd(), 'docs', 'integration', doc), 'utf8')
        expect(readFileSync(join(packageDir, 'docs', 'integration', doc), 'utf8')).toBe(expected)
        expect(readFileSync(join(process.cwd(), 'dist', 'delivery', 'integration', doc), 'utf8')).toBe(expected)
      }

      const deliveredDocs = [
        join(packageDir, 'README.md'),
        join(packageDir, 'docs', 'integration.md'),
        join(process.cwd(), 'dist', 'delivery', 'INTEGRATION.md'),
        ...moduleDocs.map((doc) => join(packageDir, 'docs', 'integration', doc)),
        ...moduleDocs.map((doc) => join(process.cwd(), 'dist', 'delivery', 'integration', doc)),
      ]
      for (const mdPath of deliveredDocs) {
        const md = readFileSync(mdPath, 'utf8')
        let inFence = false
        for (const rawLine of md.split('\n')) {
          if (rawLine.trim().startsWith('```')) {
            inFence = !inFence
            continue
          }
          if (inFence) continue
          if (/^\|.*\|/.test(rawLine)) {
            expect(rawLine).not.toMatch(/(\*\*|`)/)
          }
          const stripped = rawLine.replace(/`[^`]+`/g, '')
          for (const m of stripped.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
            const target = m[1]!
            if (/^(https?:|mailto:)/.test(target)) continue
            expect(existsSync(resolve(dirname(mdPath), target)), `${mdPath} -> missing link ${target}`).toBe(true)
          }
        }
      }
      for (const target of DELIVERY_TARGETS) {
        const cfg = RUNTIME_TARGETS[target]
        const executable = readFileSync(join(packageDir, 'bin', target, cfg.runtime))
        expect(assertNoEmbeddedSourceMaps(executable, target.split('-')[0])).toBeGreaterThan(0)
        if (CONTAINER_BRIDGE_TARGETS.includes(target) && 'bridge' in cfg && cfg.bridge) {
          const bridgePath = join(packageDir, 'bin', target, cfg.bridge)
          expect(statSync(bridgePath).mode & 0o777).toBe(0o755)
          expect(assertNoEmbeddedSourceMaps(readFileSync(bridgePath), target.split('-')[0])).toBeGreaterThan(0)
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Bun embedded source map gate', () => {
  function elfWithTwoModules(contents = '') {
    const header = Buffer.alloc(64)
    header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1])
    const moduleContents = Buffer.from(contents)
    const modules = Buffer.alloc(2 * 52)
    modules.writeUInt32LE(moduleContents.length, 52 + 12)
    const offsets = Buffer.alloc(32)
    offsets.writeBigUInt64LE(BigInt(moduleContents.length + modules.length))
    offsets.writeUInt32LE(moduleContents.length, 8)
    offsets.writeUInt32LE(modules.length, 12)
    const trailer = Buffer.from('\n---- Bun! ----\n')
    const executable = Buffer.concat([header, moduleContents, modules, offsets, trailer, Buffer.alloc(8)])
    executable.writeBigUInt64LE(BigInt(executable.length), executable.length - 8)
    return executable
  }

  it('checks non-entry modules for serialized source maps', () => {
    const executable = elfWithTwoModules()
    expect(assertNoEmbeddedSourceMaps(executable, 'linux')).toBe(2)
    executable.writeUInt32LE(42, 64 + 52 + 20)
    expect(() => assertNoEmbeddedSourceMaps(executable, 'linux')).toThrow(/embedded source map.*module 1/)
  })

  it('rejects inline source maps in the executable JavaScript', () => {
    const executable = elfWithTwoModules('console.log(1)\n//# sourceMappingURL=data:application/json;base64,e30=')
    expect(() => assertNoEmbeddedSourceMaps(executable, 'linux')).toThrow(/inline source map/)
  })

  it('fails closed on missing or malformed module graphs', () => {
    const executable = elfWithTwoModules()
    expect(() => assertNoEmbeddedSourceMaps(executable.subarray(0, -1), 'linux')).toThrow(/ELF executable footer/)
    executable.writeUInt32LE(0, 64 + 2 * 52 + 12)
    expect(() => assertNoEmbeddedSourceMaps(executable, 'linux')).toThrow(/invalid module table size/)
  })
})

describe('Electron example settings', () => {
  it('tightens existing settings permissions when persisting an API key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-settings-'))
    const path = join(dir, 'settings.json')
    try {
      writeFileSync(path, '{}', { mode: 0o644 })
      saveSettingsFile(path, { apiKey: 'audit-test-secret', maxContextTokens: 128_000 })
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(loadSettings(path)).toEqual({ apiKey: 'audit-test-secret', maxContextTokens: 128_000 })
      expect(readdirSync(dir)).toEqual(['settings.json'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops malformed known fields before they reach main-process string operations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-settings-'))
    try {
      const path = join(dir, 'settings.json')
      writeFileSync(path, JSON.stringify({
        apiKey: {}, model: 'model', workspaceRoot: 42, maxContextTokens: '128000', extra: 'value',
      }))
      expect(loadSettings(path)).toEqual({ model: 'model' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('delivery version management', () => {
  it('computes semver bumps and rejects non-increasing or malformed targets', () => {
    expect(resolveNextVersion('0.1.0', 'patch')).toBe('0.1.1')
    expect(resolveNextVersion('0.1.0', 'minor')).toBe('0.2.0')
    expect(resolveNextVersion('0.1.0', 'major')).toBe('1.0.0')
    expect(resolveNextVersion('0.2.0-rc.1', 'patch')).toBe('0.2.0')
    expect(resolveNextVersion('0.1.0', '0.2.0')).toBe('0.2.0')
    expect(compareSemver('0.2.0', '0.2.0-rc.1')).toBeGreaterThan(0)
    expect(compareSemver('0.2.0-rc.10', '0.2.0-rc.2')).toBeGreaterThan(0)
    expect(() => resolveNextVersion('0.2.0', '0.2.0')).toThrow(/must be greater/)
    expect(() => resolveNextVersion('0.2.0', '0.1.9')).toThrow(/must be greater/)
    expect(() => resolveNextVersion('0.2.0', 'v0.3.0')).toThrow(/Invalid semver/)
  })

  it('parses pack:delivery CLI flags strictly and rejects conflicting or unknown flags', () => {
    expect(parsePackDeliveryArgs([])).toEqual({ bump: null, allowSameVersion: false })
    expect(parsePackDeliveryArgs(['--bump', 'patch'])).toEqual({ bump: 'patch', allowSameVersion: false })
    expect(parsePackDeliveryArgs(['--bump=0.3.0'])).toEqual({ bump: '0.3.0', allowSameVersion: false })
    expect(parsePackDeliveryArgs(['--allow-same-version'])).toEqual({ bump: null, allowSameVersion: true })
    expect(() => parsePackDeliveryArgs(['--bump'])).toThrow(/requires a value/)
    expect(() => parsePackDeliveryArgs(['--bump', 'patch', '--allow-same-version'])).toThrow(/cannot be used together/)
    expect(() => parsePackDeliveryArgs(['--unknown'])).toThrow(/Unknown option/)
  })

  it('syncs manifests, docs, and electron lockfiles and blocks re-packing an existing version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-version-sync-'))
    try {
      mkdirSync(join(dir, 'docs', 'integration'), { recursive: true })
      mkdirSync(join(dir, 'examples', 'electron'), { recursive: true })
      mkdirSync(join(dir, 'dist', 'delivery'), { recursive: true })

      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@loom/agent-sdk', version: '0.1.0' }, null, 2) + '\n')
      writeFileSync(
        join(dir, 'package-lock.json'),
        JSON.stringify({ name: '@loom/agent-sdk', version: '0.1.0', packages: { '': { version: '0.1.0' } } }, null, 2) + '\n',
      )
      writeFileSync(join(dir, 'README.md'), 'npm install ./loom-agent-sdk-0.1.0.tgz\n')
      writeFileSync(join(dir, 'docs', 'integration.md'), '# Loom Agent SDK 0.1.0 开发与对接文档\n| loom-agent-sdk-0.1.0.tgz | pkg |\n')
      writeFileSync(join(dir, 'docs', 'integration', '01-overview-and-architecture.md'), 'npm install ./loom-agent-sdk-0.1.0.tgz\n')
      writeFileSync(join(dir, 'examples', 'electron', 'README.md'), 'npm install ../../dist/delivery/loom-agent-sdk-0.1.0.tgz\n')
      writeFileSync(
        join(dir, 'examples', 'electron', 'package.json'),
        JSON.stringify({ dependencies: { '@loom/agent-sdk': 'file:../../dist/delivery/loom-agent-sdk-0.1.0.tgz' } }, null, 2) + '\n',
      )
      writeFileSync(
        join(dir, 'examples', 'electron', 'package-lock.json'),
        JSON.stringify(
          {
            packages: {
              '': { dependencies: { '@loom/agent-sdk': 'file:../../dist/delivery/loom-agent-sdk-0.1.0.tgz' } },
              'node_modules/@loom/agent-sdk': {
                version: '0.1.0',
                resolved: 'file:../../dist/delivery/loom-agent-sdk-0.1.0.tgz',
                integrity: 'sha512-stale',
              },
            },
          },
          null,
          2,
        ) + '\n',
      )
      writeFileSync(join(dir, 'dist', 'delivery', 'loom-agent-sdk-0.1.0.tgz'), 'old-archive')

      expect(() => assertDeliveryVersionUpgradeReady(dir, '0.1.0', { skipGitCheck: true })).toThrow(/already exists for version 0\.1\.0/)

      const result = syncVersionFiles(dir, '0.2.0')
      expect(result.version).toBe('0.2.0')
      expect(readSdkVersion(dir)).toBe('0.2.0')
      expect(verifyVersionSync(dir)).toEqual({ version: '0.2.0', issues: [] })
      expect(() => assertDeliveryVersionUpgradeReady(dir, '0.2.0', { skipGitCheck: true })).not.toThrow()

      const electronLock = JSON.parse(readFileSync(join(dir, 'examples', 'electron', 'package-lock.json'), 'utf8'))
      expect(electronLock.packages['node_modules/@loom/agent-sdk'].integrity).toBeUndefined()

      writeFileSync(join(dir, 'README.md'), 'npm install ./loom-agent-sdk-0.1.0.tgz\n')
      const drift = verifyVersionSync(dir)
      expect(drift.issues.some((issue) => issue.includes('README.md'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
