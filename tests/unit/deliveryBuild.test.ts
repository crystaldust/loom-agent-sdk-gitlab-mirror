import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { bundleDeclarations } from '../../scripts/bundle-declarations.mjs'
import { assertNoEmbeddedSourceMaps } from '../../scripts/runtime-sourcemap.mjs'
import { DELIVERY_TARGETS, REQUIRED_INTEGRATION_DOCS, RUNTIME_TARGETS } from '../../scripts/runtime-targets.mjs'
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
    try {
      mkdirSync(packageDir, { recursive: true })
      execFileSync('tar', ['-xzf', join(process.cwd(), 'dist', 'delivery', 'loom-agent-sdk-0.1.0.tgz'), '-C', packageDir, '--strip-components=1'])
      const env = { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }
      for (const format of ['cjs', 'esm']) {
        const load = format === 'cjs' ? "require('@loom/agent-sdk')" : "await import('@loom/agent-sdk')"
        const code = `const sdk = ${load}; for (const fn of ['createAgentSession','resumeAgentSession','createSessionManager','listSessions','getSessionMessages','hasPersistedSession','deletePersistedSession','AgentSdkError']) { if (typeof sdk[fn] !== 'function') throw new Error('Invalid public export: ' + fn); }`
        execFileSync(process.execPath, [...(format === 'esm' ? ['--input-type=module'] : []), '-e', code], {
          cwd: dir, env, stdio: 'pipe', timeout: 10000,
        })
      }
      for (const relDts of ['dist/esm/index.d.ts', 'dist/cjs/index.d.ts']) {
        const dts = readFileSync(join(packageDir, relDts), 'utf8')
        expect(dts).not.toMatch(/\bconfigDir\b|\bruntimePath\b|\bripgrepPath\b|\bInternalSdkDeps\b/)
        expect(dts).toContain('listSessions')
        expect(dts).toContain('getSessionMessages')
        expect(dts).toContain('resumeAgentSession')
        expect(dts).toContain('createSessionManager')
      }
      const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
      expect(Object.keys(manifest.dependencies ?? {})).toEqual([])
      expect(readFileSync(join(packageDir, 'dist', 'THIRD_PARTY_NOTICES.txt'), 'utf8')).toContain('MIT License')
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
        const executable = readFileSync(join(packageDir, 'bin', target, RUNTIME_TARGETS[target].runtime))
        expect(assertNoEmbeddedSourceMaps(executable, target.split('-')[0])).toBeGreaterThan(0)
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
      saveSettingsFile(path, { apiKey: 'audit-test-secret' })
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(loadSettings(path)).toEqual({ apiKey: 'audit-test-secret' })
      expect(readdirSync(dir)).toEqual(['settings.json'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops malformed known fields before they reach main-process string operations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-settings-'))
    try {
      const path = join(dir, 'settings.json')
      writeFileSync(path, JSON.stringify({ apiKey: {}, model: 'model', workspaceRoot: 42, extra: 'value' }))
      expect(loadSettings(path)).toEqual({ model: 'model' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
