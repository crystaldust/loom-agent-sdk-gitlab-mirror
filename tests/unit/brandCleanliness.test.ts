import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONTAINER_BRIDGE_TARGETS, DELIVERY_TARGETS, FORBIDDEN_INTERNAL_DOMAINS, RUNTIME_TARGETS } from '../../scripts/runtime-targets.mjs'

const ROOT = process.cwd()
const ELECTRON_DIR = join(ROOT, 'examples', 'electron')
const ELECTRON_LOCAL_RUNS_DIR = join(ELECTRON_DIR, '.tb3-local')

const SCAN_DIRS = [
  join(ROOT, 'src'),
  ELECTRON_DIR,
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

const FORBIDDEN_BINARY_BRAND_SIGNATURES = [
  'platform.claude.com',
  'code.claude.com',
  'github.com/anthropics',
  'anthropic-sdk-typescript',
  'claude-code-settings.json',
  'claude-code-client-metadata',
  'claude-code/',
  'claude-cli/',
  'name:"claude-code"',
  "Anthropic's agentic coding tool",
  'com.anthropic.claude_code',
  'com.anthropic.claudecode',
  '/etc/claude-code',
  'Program Files\\\\ClaudeCode',
  'Application Support/ClaudeCode',
  '@anthropic-ai/claude-agent-sdk',
  '@anthropic-ai/bedrock-sdk',
  '@anthropic-ai/foundry-sdk',
  '@anthropic-ai/vertex-sdk',
  // Note: Bun 1.3.11's own native executable embeds a `bun init` template mentioning
  // `CLAUDE.md`, so we assert against project-authored legacy memory strings instead.
  'legacy CLAUDE.md',
  '**/code/CLAUDE.md',
  'claude_ai_',
  '/api/oauth/claude_cli/',
  'app=claude-code',
  'user:sessions:claude_code',
  'claude_code_version',
  'claude_code_container_id',
  'claude_code_remote_session_id',
  'is_claude_code_remote',
  'is_claude_code_action',
  'is_claude_ai_auth',
  'anthropic_cloud',
  // Round 2: logs, OTel metrics/spans, runtime paths, headers, telemetry & plans
  'Claude configuration file',
  '[Anthropic SDK',
  'Claude home:',
  'claude_code.',
  'ClaudeCodeInternalEvent',
  'X-Claude-Code-Ide-Authorization',
  'claudecode/toolUseId',
  '_claude_fs_right:',
  '_claude_fs_left:',
  '/home/claude',
  'claude-code-user',
  'claude-swarm',
  'claude-hidden',
  'claude-code-guide',
  '<claude-code-hint',
  'claude-pwd-ps-',
  'claude-vscode',
  'claude-desktop',
  'claude-code-action/',
  'claude-proactive',
  'claude_voice',
  'claude-context',
  '.claude/agent-memory/',
  'claude-cli',
  'tengu_claudeai_',
  'tengu_claude_md_',
  'tengu_claude_rules_md_',
  'tengu_claudemd_',
  'tengu_write_claudemd',
  'tengu_slim_subagent_claudemd',
  'tengu_oauth_tokens_not_claude_ai',
  'tengu_mcp_claudeai_proxy_401',
  'claude_max',
  'claude_pro',
  'claude_enterprise',
  'claude_team',
  'default_claude_max_',
]

function listSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-cjs') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      // The Demo stores ignored local test workspaces and drivers here.
      if (full !== ELECTRON_LOCAL_RUNS_DIR) out.push(...listSourceFiles(full))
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
    const processEnvRegex = /\bprocess\.env\.([A-Z0-9_]*(?:CLAUDE|ANTHROPIC)[A-Z0-9_]*)\b/g
    const urlRegex = /claude\.ai|claude-ai\.staging|anthropic\.com\b/i
    const violations: string[] = []

    for (const dir of SCAN_DIRS) {
      for (const file of listSourceFiles(dir)) {
        const original = readFileSync(file, 'utf8')
        // Allow only the single exact neutralization-list entry, never a read
        // or assignment of the inherited environment flag.
        let text = file === join(ROOT, 'src', 'env.ts')
          ? original.replace("  'CLAUDECODE',", '') : original
        // Allow the Electron example's documented DeepSeek Anthropic-compatible base URL env var.
        if (file === join(ELECTRON_DIR, 'main.ts')) {
          text = text.replace(/process\.env\.DEEPSEEK_ANTHROPIC_BASE_URL/g, '')
        }
        // Allow the forbidden-domain gate list and build-time strip plugin patterns themselves.
        if (file === join(ROOT, 'scripts', 'runtime-targets.mjs')) {
          text = text.replace("  'anthropic.com',", '')
        } else if (file === join(ROOT, 'scripts', 'build-runtime.mjs')) {
          text = text
            .replace(/https:\\\/\\\/api\\\.anthropic\\\.com/g, '')
            .replace(/https:\\\/\\\/docs\\\.anthropic\\\.com/g, '')
            .replace(/https:\\\/\\\/github\\\.com\\\/anthropics\\\/anthropic-sdk-typescript#(?:streaming-responses|long-requests)/g, '')
            .replace(/\/anthropic\\\.com\\b\|anthropic-sdk-typescript\/i/g, '')
            .replace(/\/anthropic\\\.com\\b\/i/g, '')
            .replace(/\/anthropic\\\.com\\b\|platform\\\.claude\\\.com\\b\/i/g, '')
        }
        const matches = text.match(varRegex)
        if (matches) {
          violations.push(`${file}: ${Array.from(new Set(matches)).join(', ')}`)
        }
        const envMatches = Array.from(text.matchAll(processEnvRegex), (m) => m[1])
        if (envMatches.length > 0) {
          violations.push(`${file}: process.env.${Array.from(new Set(envMatches)).join(', ')}`)
        }
        if (urlRegex.test(text)) {
          violations.push(`${file}: contains forbidden upstream domain`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('compiled runtime binary contains no custom CLAUDE_*/ANTHROPIC_* variables or legacy brand traces', () => {
    for (const target of DELIVERY_TARGETS) {
      const bin = join(ROOT, 'bin', target, RUNTIME_TARGETS[target].runtime)
      expect(existsSync(bin), 'Run npm run pack:delivery before the delivery brand gate').toBe(true)
      const output = readFileSync(bin, 'latin1')
      const foundVars = new Set<string>([
        ...(output.match(/\b[A-Z0-9_]*(?:CLAUDE|ANTHROPIC)[A-Z0-9_]*\b/g) ?? []).filter(
          (v) => v.includes('_') || v === 'CLAUDECODE',
        ),
      ])
      const unexpected = Array.from(foundVars).filter((v) => !THIRD_PARTY_BUILTIN_ENV_VARS.has(v))
      expect(unexpected).toEqual([])
      const domainHits = Array.from(new Set(output.match(/claude\.ai|claude-ai\.staging/gi) ?? []))
      expect(domainHits).toEqual([])
      const lower = output.toLowerCase()
      const leakedInternalDomains = FORBIDDEN_INTERNAL_DOMAINS.filter((domain) => lower.includes(domain))
      expect(leakedInternalDomains).toEqual([])
      const leakedBrandSignatures = FORBIDDEN_BINARY_BRAND_SIGNATURES.filter((sig) => output.includes(sig))
      expect(leakedBrandSignatures).toEqual([])
    }
  })

  it('compiled container bridge binary contains no legacy variables, internal domains, or brand traces', () => {
    for (const target of CONTAINER_BRIDGE_TARGETS) {
      const cfg = RUNTIME_TARGETS[target]
      if (!('bridge' in cfg) || !cfg.bridge) continue
      const bin = join(ROOT, 'bin', target, cfg.bridge)
      expect(existsSync(bin), 'Run npm run pack:delivery before the delivery brand gate').toBe(true)
      const output = readFileSync(bin, 'latin1')
      const foundVars = new Set<string>([
        ...(output.match(/\b(?:[A-Z0-9_]+(?:CLAUDE|ANTHROPIC)[A-Z0-9_]*|CLAUDE_[A-Z0-9_]+|ANTHROPIC_[A-Z0-9_]+|CLAUDECODE)\b/g) ?? []),
      ])
      // src/env.ts embeds only the single 'CLAUDECODE' neutralization key; reject all other env keys.
      const unexpected = Array.from(foundVars).filter((v) => !THIRD_PARTY_BUILTIN_ENV_VARS.has(v))
      expect(unexpected).toEqual([])
      expect(Array.from(new Set(output.match(/claude\.ai|claude-ai\.staging/gi) ?? []))).toEqual([])
      const lower = output.toLowerCase()
      expect(FORBIDDEN_INTERNAL_DOMAINS.filter((domain) => lower.includes(domain))).toEqual([])
      expect(FORBIDDEN_BINARY_BRAND_SIGNATURES.filter((sig) => output.includes(sig))).toEqual([])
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
