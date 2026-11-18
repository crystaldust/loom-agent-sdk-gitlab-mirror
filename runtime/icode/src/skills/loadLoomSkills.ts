import { readdir, readFile } from 'fs/promises'
import { join, resolve, delimiter as pathDelimiter } from 'path'
import { homedir } from 'os'
import {
  coerceDescriptionToString,
  parseFrontmatter,
} from '../utils/frontmatterParser.js'
import {
  parseArgumentNames,
  substituteArguments,
} from '../utils/argumentSubstitution.js'
import type { Command } from '../types/command.js'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { getSessionId } from '../bootstrap/state.js'
import { getCwd } from '../utils/cwd.js'
import { executeShellCommandsInPrompt } from '../utils/promptShellExecution.js'
import type { ToolUseContext } from '../Tool.js'
import { registerConditionalSkill, type LoadedFrom } from './loadSkillsDir.js'
import { HooksSchema, type HooksSettings } from '../schemas/hooks.js'
import { logForDebugging } from '../utils/debug.js'

// 必须和扩展层 src/types/messages.ts 的 SkillLoadError 保持一致
// 通过 system/init 消息和 reload_plugins 响应里的 loom_skill_load_errors 字段传输
export interface LoomSkillLoadError {
  skillName: string
  source: string
  file: string
  message: string
}

export type LoomSkillScope = 'project' | 'user'

export interface LoomSkillHookDeclaration {
  event: string
  matcher?: string
  command: string
  type?: string
}

export interface LoomSkillExtras {
  scope: LoomSkillScope
  loadTimeMs: number
  hooks?: LoomSkillHookDeclaration[]
}

/**
 * 最近一次 getLoomSkillCommands 的加载错误和元信息快照。
 * 假设：getLoomSkillCommands 被 loadAllCommands 的 memoize 保护，
 * 实际不会并发调用，所以模块级单值是安全的。
 * 消费方：systemInit.ts 在 init 消息里携带；cliManager 收到 reload_plugins
 * 响应后也会主动读取一次。
 */
let lastLoadErrors: LoomSkillLoadError[] = []
let lastSkillExtras: Map<string, LoomSkillExtras> = new Map()

export function getLastLoomSkillLoadErrors(): LoomSkillLoadError[] {
  return lastLoadErrors
}

export function getLoomSkillScope(name: string): LoomSkillScope | undefined {
  return lastSkillExtras.get(name)?.scope
}

export function getLoomSkillExtras(name: string): LoomSkillExtras | undefined {
  return lastSkillExtras.get(name)
}

export function getAllLoomSkillExtras(): Record<string, LoomSkillExtras> {
  const out: Record<string, LoomSkillExtras> = {}
  for (const [name, extras] of lastSkillExtras) out[name] = extras
  return out
}

function flattenHooks(hooks: HooksSettings | undefined): LoomSkillHookDeclaration[] | undefined {
  if (!hooks) return undefined
  const out: LoomSkillHookDeclaration[] = []
  for (const [event, matcherEntries] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(matcherEntries)) continue
    for (const entry of matcherEntries) {
      if (!entry || typeof entry !== 'object') continue
      const e = entry as { matcher?: string; hooks?: Array<{ type?: string; command?: string }> }
      const matcher = e.matcher
      if (!Array.isArray(e.hooks)) continue
      for (const h of e.hooks) {
        if (!h || typeof h !== 'object') continue
        out.push({
          event,
          matcher,
          command: h.command ?? '',
          type: h.type,
        })
      }
    }
  }
  return out.length > 0 ? out : undefined
}

interface LoomSkillFrontmatter {
  name?: unknown
  description?: unknown
  'argument-hint'?: string
  arguments?: string[] | string
  when_to_use?: string
  model?: string
  'allowed-tools'?: string | string[]
  context?: 'inline' | 'fork'
  agent?: string
  'user-invocable'?: string | boolean
  'disable-model-invocation'?: boolean
  shell?: 'bash' | 'powershell'
  effort?: 'low' | 'medium' | 'high' | 'max'
  paths?: string | string[]
  hooks?: unknown
}

function normalizeLoomSkillName(value: unknown, fallback: string): string | null {
  if (value == null || value === '') return fallback
  if (typeof value === 'string') return value
  if (
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return String(value)
  }
  return null
}

function parseHooks(
  raw: unknown,
  skillName: string,
  file: string,
  errors: LoomSkillLoadError[],
): HooksSettings | undefined {
  if (!raw) return undefined
  const result = HooksSchema().safeParse(raw)
  if (!result.success) {
    const message = `invalid hooks: ${result.error.message}`
    logForDebugging(`[loom] ${skillName}: ${message}`)
    errors.push({ skillName, source: 'loom', file, message })
    return undefined
  }
  return result.data
}

function parsePaths(raw: string | string[] | undefined): string[] | undefined {
  if (!raw) return undefined
  if (Array.isArray(raw)) return raw.filter(Boolean)
  const arr = raw.split(',').map(s => s.trim()).filter(Boolean)
  return arr.length > 0 ? arr : undefined
}

function parseAllowedTools(raw: string | string[] | undefined): string[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

async function loadSkillsFromDir(
  basePath: string,
  scope: LoomSkillScope,
  errors: LoomSkillLoadError[],
  extras: Map<string, LoomSkillExtras>,
): Promise<Command[]> {
  let entries: string[]
  try {
    entries = await readdir(basePath).then(e =>
      e.filter(name => !name.startsWith('.')),
    )
  } catch {
    return []
  }

  const results = await Promise.all(
    entries.map(async (entry): Promise<Command | null> => {
      const itemStartedAt = Date.now()
      const skillFile = join(basePath, entry, 'SKILL.md')
      let content: string
      try {
        content = await readFile(skillFile, 'utf-8')
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        errors.push({ skillName: entry, source: 'loom', file: skillFile, message: `read failed: ${msg}` })
        return null
      }

      let frontmatter: Record<string, unknown>
      let markdown: string
      try {
        const parsed = parseFrontmatter(content, skillFile)
        frontmatter = parsed.frontmatter as Record<string, unknown>
        markdown = parsed.content
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        errors.push({ skillName: entry, source: 'loom', file: skillFile, message: `frontmatter parse failed: ${msg}` })
        return null
      }
      const fm = frontmatter as LoomSkillFrontmatter
      const skillName = normalizeLoomSkillName(fm.name, entry)
      if (skillName === null) {
        errors.push({
          skillName: entry,
          source: 'loom',
          file: skillFile,
          message:
            'invalid name: expected a string, finite number, boolean, or null; skipping skill',
        })
        return null
      }
      const invalidDescription =
        (typeof fm.description === 'number' && !Number.isFinite(fm.description)) ||
        (fm.description != null &&
          !['string', 'number', 'boolean'].includes(typeof fm.description))
      const description =
        coerceDescriptionToString(
          invalidDescription ? undefined : fm.description,
          skillName,
        ) ?? ''
      if (invalidDescription) {
        errors.push({
          skillName,
          source: 'loom',
          file: skillFile,
          message:
            'invalid description: expected a string, finite number, boolean, or null; using an empty description',
        })
      }
      const argumentHint = fm['argument-hint']
      const userInvocable = fm['user-invocable'] !== 'false' && fm['user-invocable'] !== false
      const disableModelInvocation = fm['disable-model-invocation'] ?? false
      const whenToUse = fm.when_to_use
      const model = fm.model
      const context = fm.context
      const agent = fm.agent
      const shell = fm.shell
      const effort = fm.effort
      const paths = parsePaths(fm.paths)
      const hooks = parseHooks(fm.hooks, skillName, skillFile, errors)
      const skillDir = resolve(basePath, entry)
      const argNames = parseArgumentNames(fm.arguments)
      const allowedTools = parseAllowedTools(fm['allowed-tools'])
      const loadedFrom: LoadedFrom = 'loom'
      if (!extras.has(skillName)) {
        extras.set(skillName, {
          scope,
          loadTimeMs: Date.now() - itemStartedAt,
          hooks: flattenHooks(hooks),
        })
      }

      return {
        type: 'prompt',
        name: skillName,
        description,
        hasUserSpecifiedDescription: true,
        argumentHint,
        argNames: argNames.length > 0 ? argNames : undefined,
        whenToUse,
        model,
        allowedTools,
        disableModelInvocation,
        userInvocable,
        contentLength: markdown.length,
        source: 'projectSettings',
        loadedFrom,
        context,
        agent,
        effort,
        paths,
        hooks,
        isHidden: !userInvocable,
        progressMessage: 'running',
        skillRoot: skillDir,
        async getPromptForCommand(
          args: string,
          toolUseContext: ToolUseContext,
        ): Promise<ContentBlockParam[]> {
          let text = `Base directory for this skill: ${skillDir}\n\n${markdown}`

          text = substituteArguments(text, args, true, argNames)
          text = text.replace(/\$\{LOOM_SKILL_DIR\}/g, skillDir)
          text = text.replace(/\$\{LOOM_SESSION_ID\}/g, getSessionId())
          const normalizedSkillDir =
            process.platform === 'win32' ? skillDir.replace(/\\/g, '/') : skillDir
          text = text.replace(/\$\{LOOM_ACTIVE_SKILL_DIR\}/g, normalizedSkillDir)
          text = text.replace(/\$\{LOOM_SKILL_SESSION_ID\}/g, getSessionId())
          text = text.replace(/\$\{LOOM_PROJECT_DIR\}/g, getCwd())
          text = text.replace(/\$\{HOME\}/g, homedir())

          if (toolUseContext) {
            try {
              text = await executeShellCommandsInPrompt(
                text,
                {
                  ...toolUseContext,
                  getAppState() {
                    const appState = toolUseContext.getAppState()
                    return {
                      ...appState,
                      toolPermissionContext: {
                        ...appState.toolPermissionContext,
                        alwaysAllowRules: {
                          ...appState.toolPermissionContext.alwaysAllowRules,
                          command: allowedTools,
                        },
                      },
                    }
                  },
                },
                `/${skillName}`,
                shell,
              )
            } catch (err) {
              // 显式告知 AI shell 执行失败，让它根据情况继续或中止
              const msg = err instanceof Error ? err.message : String(err)
              text += `\n\n[shell execution error in skill /${skillName}: ${msg}]`
              logForDebugging(`[loom] shell execution failed in /${skillName}: ${msg}`)
            }
          }

          return [{ type: 'text', text }]
        },
      }
    }),
  )

  return results.filter((cmd): cmd is Command => cmd !== null)
}

export async function getLoomSkillCommands(cwd: string): Promise<Command[]> {
  const errors: LoomSkillLoadError[] = []
  const extras = new Map<string, LoomSkillExtras>()

  // 项目级：当前 workspace + LOOM_EXTRA_SKILL_DIRS 额外 folder
  const projectDirs: string[] = [join(cwd, '.loom', 'skills')]
  const extraRaw = process.env.LOOM_EXTRA_SKILL_DIRS
  if (extraRaw) {
    for (const d of extraRaw.split(pathDelimiter).filter(Boolean)) {
      projectDirs.push(join(d, '.loom', 'skills'))
    }
  }
  // 用户级：~/.loom/skills/
  const userDirs: string[] = [join(homedir(), '.loom', 'skills')]

  // 先扫项目级，再扫用户级。后续 seen 去重让项目级覆盖用户级。
  const projectResults = await Promise.all(
    projectDirs.map(d => loadSkillsFromDir(d, 'project', errors, extras)),
  )
  const userResults = await Promise.all(
    userDirs.map(d => loadSkillsFromDir(d, 'user', errors, extras)),
  )
  const results = [...projectResults, ...userResults]

  // project-level 优先于 user-level；带 paths 的 skill 注册到 conditionalSkills
  const seen = new Set<string>()
  const unconditional: Command[] = []
  for (const batch of results) {
    for (const cmd of batch) {
      if (seen.has(cmd.name)) continue
      seen.add(cmd.name)
      if (cmd.type === 'prompt' && cmd.paths && cmd.paths.length > 0) {
        registerConditionalSkill(cmd)
      } else {
        unconditional.push(cmd)
      }
    }
  }

  lastLoadErrors = errors
  lastSkillExtras = extras
  return unconditional
}
