import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DELIVERY_TARGETS, FORBIDDEN_INTERNAL_DOMAINS, RUNTIME_TARGETS } from '../../scripts/runtime-targets.mjs'

const ROOT = process.cwd()

const SCAN_DIRS = [
  join(ROOT, 'src'),
  join(ROOT, 'examples', 'electron'),
  join(ROOT, 'scripts'),
  join(ROOT, 'runtime', 'icode', 'src'),
  join(ROOT, 'runtime', 'packages'),
]

const THIRD_PARTY_BUILTIN_ENV_VARS = new Set([
  // Bun 1.3.11 native environment detection. This token is also present at the
  // same offset in the unbundled host Bun executable; it is not project JS.
  'CLAUDECODE',
  // @anthropic-ai/sdk internal env fallbacks (third-party npm dependency)
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_LOG',
  // @anthropic-ai/sandbox-runtime / claude-agent-sdk internal strings
  'CLAUDE_CODE_AGENT_RULE_DISABLED',
  'CLAUDE_CODE_HOST_HTTP_PROXY_PORT',
  'CLAUDE_CODE_HOST_SOCKS_PROXY_PORT',
  'CLAUDE_ENV_FILE',
  'CLAUDE_TMPDIR',
])

function listSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-cjs') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full))
    } else if (
      /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) &&
      !entry.name.includes('.test.')
    ) {
      out.push(full)
    }
  }
  return out
}

describe('Brand cleanliness gates (P5)', () => {
  it('contains zero CLAUDE_*/ANTHROPIC_*/CLAUDECODE variables or claude.ai/anthropic.com URLs in project source files', () => {
    const varRegex = /\b(CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|CLAUDECODE)\b/g
    const urlRegex = /claude\.ai|claude-ai\.staging|anthropic\.com\b/i
    const violations: string[] = []

    for (const dir of SCAN_DIRS) {
      for (const file of listSourceFiles(dir)) {
        const original = readFileSync(file, 'utf8')
        // Allow only the single exact neutralization-list entry, never a read
        // or assignment of the inherited environment flag.
        let text = file === join(ROOT, 'src', 'env.ts')
          ? original.replace("  'CLAUDECODE',", '') : original
        // Allow the forbidden-domain gate list and build-time strip plugin patterns themselves.
        if (file === join(ROOT, 'scripts', 'runtime-targets.mjs')) {
          text = text.replace("  'anthropic.com',", '')
        } else if (file === join(ROOT, 'scripts', 'build-runtime.mjs')) {
          text = text
            .replace(/https:\\\/\\\/api\\\.anthropic\\\.com/g, '')
            .replace(/https:\\\/\\\/docs\\\.anthropic\\\.com/g, '')
            .replace(/\/anthropic\\\.com\\b\/i/g, '')
            .replace(/\/anthropic\\\.com\\b\|platform\\\.claude\\\.com\\b\/i/g, '')
        }
        const matches = text.match(varRegex)
        if (matches) {
          violations.push(`${file}: ${Array.from(new Set(matches)).join(', ')}`)
        }
        if (urlRegex.test(text)) {
          violations.push(`${file}: contains forbidden upstream domain`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('compiled runtime binary contains no custom CLAUDE_*/ANTHROPIC_* variables or claude.ai domains', () => {
    for (const target of DELIVERY_TARGETS) {
      const bin = join(ROOT, 'bin', target, RUNTIME_TARGETS[target].runtime)
      expect(existsSync(bin), 'Run npm run pack:delivery before the delivery brand gate').toBe(true)
      const output = readFileSync(bin, 'latin1')
      const foundVars = new Set<string>([
        ...(output.match(/\bCLAUDE_CODE_[A-Z0-9_]+\b/g) ?? []),
        ...(output.match(/\bCLAUDE_[A-Z0-9_]+\b/g) ?? []),
        ...(output.match(/\bANTHROPIC_[A-Z0-9_]+\b/g) ?? []),
        ...(output.match(/\bCLAUDECODE\b/g) ?? []),
      ])
      const unexpected = Array.from(foundVars).filter((v) => !THIRD_PARTY_BUILTIN_ENV_VARS.has(v))
      expect(unexpected).toEqual([])
      const domainHits = Array.from(new Set(output.match(/claude\.ai|claude-ai\.staging/gi) ?? []))
      expect(domainHits).toEqual([])
      const lower = output.toLowerCase()
      const leakedInternalDomains = FORBIDDEN_INTERNAL_DOMAINS.filter((domain) => lower.includes(domain))
      expect(leakedInternalDomains).toEqual([])
    }
  })

  it('minified SDK entrypoints retain no legacy environment variables or service domains', () => {
    for (const format of ['esm', 'cjs']) {
      const bundle = join(ROOT, 'dist', format, 'index.js')
      expect(existsSync(bundle), 'Build the SDK before running the delivery brand gate').toBe(true)
      const text = readFileSync(bundle, 'utf8')
      const neutralizerRemoved = text.replace(/(['"])CLAUDECODE\1/, '')
      expect(neutralizerRemoved.match(/\b(?:CLAUDE_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|CLAUDECODE)\b/g) ?? []).toEqual([])
      expect(text).not.toMatch(/claude\.ai|claude-ai\.staging/i)
      const lower = text.toLowerCase()
      expect(FORBIDDEN_INTERNAL_DOMAINS.filter((domain) => lower.includes(domain))).toEqual([])
    }
  })
})
