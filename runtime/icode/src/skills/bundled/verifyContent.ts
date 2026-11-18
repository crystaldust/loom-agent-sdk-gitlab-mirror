// Content for the verify bundled skill.
// Each .md is inlined as a RAW string at build time. The `with { type: 'text' }`
// attribute is required: Bun's default .md loader renders markdown to HTML,
// which would corrupt the docs and break parseFrontmatter(SKILL_MD) in verify.ts
// (the `---` frontmatter fences render to <hr>, so description extraction fails).

import cliMd from './verify/examples/cli.md' with { type: 'text' }
import serverMd from './verify/examples/server.md' with { type: 'text' }
import skillMd from './verify/SKILL.md' with { type: 'text' }

export const SKILL_MD: string = skillMd

export const SKILL_FILES: Record<string, string> = {
  'examples/cli.md': cliMd,
  'examples/server.md': serverMd,
}
