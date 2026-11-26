import { feature } from 'bun:bundle'
import { randomUUID } from 'crypto'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { getSdkBetas, getSessionId } from 'src/bootstrap/state.js'
import { DEFAULT_OUTPUT_STYLE_NAME, getAllOutputStyles } from 'src/constants/outputStyles.js'
import type {
  ApiKeySource,
  PermissionMode,
  SDKMessage,
} from 'src/entrypoints/agentSdkTypes.js'
import {
  AGENT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
} from 'src/tools/AgentTool/constants.js'
import { getAnthropicApiKeyWithSource } from '../auth.js'
import { getCwd } from '../cwd.js'
import { getFastModeState } from '../fastMode.js'
import { getSettings_DEPRECATED } from '../settings/settings.js'
import {
  getLastLoomSkillLoadErrors,
  getLoomSkillExtras,
  type LoomSkillHookDeclaration,
  type LoomSkillScope,
} from '../../skills/loadLoomSkills.js'

// TODO(next-minor): remove this translation once SDK consumers have migrated
// to the 'Agent' tool name. The wire name was renamed Task → Agent in #19647,
// but emitting the new name in init/result events broke SDK consumers on a
// patch-level release. Keep emitting 'Task' until the next minor.
export function sdkCompatToolName(name: string): string {
  return name === AGENT_TOOL_NAME ? LEGACY_AGENT_TOOL_NAME : name
}

type CommandLike = {
  name: string
  userInvocable?: boolean
  description?: string
  source?: string
  loadedFrom?: string
  argumentHint?: string
}

/**
 * 把 Command 的 loadedFrom/source 映射为 SDK 层暴露给前端的 source 字符串。
 *
 * 区分维度：
 * - loadedFrom: 'loom' / 'plugin' / 'plugin-skill' / 'bundled' / 'skills' / 'commands_DEPRECATED' / 'managed' / 'mcp'
 * - source:    'plugin' / 'bundled' / 'builtin' / 'mcp' / SettingSource（projectSettings/userSettings/...）
 *
 * 优先级：loom > plugin-skill > plugin > bundled（含 bundled skill）> managed > Loom skill (.claude/skills/ 或 .claude/commands/)
 *
 * ⚠ mcp 分支必须在这里（而不是各调用点自己特判）：MCP prompt 命令带 `source: 'mcp'`
 * （services/mcp/client.ts 构造），缺这个分支会 fall-through 成 'builtin'，于是同一条命令在
 * system_init 线被标 builtin、在 thread/reloadCommands 线被标 mcp（那条曾自己写死特判），
 * 两条下发线不一致 → 宿主按 source 过滤/分组时表现取决于走的是启动还是 reload 路径
 * （已修的现场：reload 后 MCP 命令从 VSCode 斜杠菜单里凭空消失）。
 */
export function mapCommandSource(c: CommandLike): string {
  if (c.source === 'mcp') return 'mcp'
  if (c.loadedFrom === 'loom') return 'loom-skill'
  if (c.loadedFrom === 'plugin-skill') return 'plugin-skill'
  if (c.loadedFrom === 'plugin' || c.source === 'plugin') return 'plugin'
  // bundled skill 用 loadedFrom='bundled'，bundled command 用 source='bundled'
  if (c.loadedFrom === 'bundled' || c.source === 'bundled') return 'bundled'
  if (c.loadedFrom === 'managed') return 'managed-skill'
  // .claude/skills/ 用 loadedFrom='skills'，.claude/commands/ 用 loadedFrom='commands_DEPRECATED'
  if (c.loadedFrom === 'skills' || c.loadedFrom === 'commands_DEPRECATED') return 'user-skill'
  return 'builtin'
}

/**
 * 推断 Loom 风格 user-skill 的 scope。
 * 看 source 字段（SettingSource）：projectSettings/localSettings → project，userSettings → user。
 * Loom skill 的 scope 由 getLoomSkillExtras 提供，不走这个函数。
 */
function inferClaudeSkillScope(c: CommandLike): 'project' | 'user' | undefined {
  if (c.source === 'projectSettings' || c.source === 'localSettings') return 'project'
  if (c.source === 'userSettings') return 'user'
  return undefined
}

interface SlashCommandScopeExtras {
  scope?: LoomSkillScope
  loadTimeMs?: number
  hooks?: LoomSkillHookDeclaration[]
}

/**
 * 计算 slash_command entry 的 scope/loadTimeMs/hooks 字段。system_init 和
 * control_response 两条出口必须共用本函数避免 schema 漂移
 * （pitfall_slashcommands_dual_path）。
 */
export function getSlashCommandScopeExtras(c: CommandLike, source: string): SlashCommandScopeExtras {
  const out: SlashCommandScopeExtras = {}
  if (source === 'loom-skill') {
    const extras = getLoomSkillExtras(c.name)
    if (extras) {
      out.scope = extras.scope
      out.loadTimeMs = extras.loadTimeMs
      if (extras.hooks) out.hooks = extras.hooks
    }
  } else if (source === 'user-skill') {
    const scope = inferClaudeSkillScope(c)
    if (scope) out.scope = scope
  }
  return out
}

export type SystemInitInputs = {
  tools: ReadonlyArray<{ name: string }>
  mcpClients: ReadonlyArray<{ name: string; type: string }>
  model: string
  permissionMode: PermissionMode
  commands: ReadonlyArray<CommandLike>
  agents: ReadonlyArray<{ agentType: string }>
  skills: ReadonlyArray<CommandLike>
  plugins: ReadonlyArray<{ name: string; path: string; source: string }>
  fastMode: boolean | undefined
}

/**
 * Build the `system/init` SDKMessage — the first message on the SDK stream
 * carrying session metadata (cwd, tools, model, commands, etc.) that remote
 * clients use to render pickers and gate UI.
 *
 * Called from two paths that must produce identical shapes:
 *   - QueryEngine (spawn-bridge / print-mode / SDK) — yielded as the first
 *     stream message per query turn
 *   - useReplBridge (REPL Remote Control) — sent via writeSdkMessages() on
 *     bridge connect, since REPL uses query() directly and never hits the
 *     QueryEngine SDKMessage layer
 */
export async function buildSystemInitMessage(inputs: SystemInitInputs): Promise<SDKMessage> {
  const settings = getSettings_DEPRECATED()
  const outputStyle = settings?.outputStyle ?? DEFAULT_OUTPUT_STYLE_NAME
  const allStyles = await getAllOutputStyles(getCwd())

  const initMessage: SDKMessage = {
    type: 'system',
    subtype: 'init',
    cwd: getCwd(),
    session_id: getSessionId(),
    tools: inputs.tools.map(tool => sdkCompatToolName(tool.name)),
    mcp_servers: inputs.mcpClients.map(client => ({
      name: client.name,
      status: client.type,
    })),
    model: inputs.model,
    permissionMode: inputs.permissionMode,
    slash_commands: inputs.commands
      .filter(c => c.userInvocable !== false)
      .map(c => {
        const source = mapCommandSource(c)
        const entry: Record<string, unknown> = {
          name: c.name,
          description: c.description || '',
          source,
          ...getSlashCommandScopeExtras(c, source),
        }
        if (c.argumentHint) entry.argumentHint = c.argumentHint
        return entry
      }),
    apiKeySource: getAnthropicApiKeyWithSource().source as ApiKeySource,
    betas: getSdkBetas(),
    loom_runtime_version: MACRO.VERSION,
    output_style: outputStyle,
    // default 项在 OUTPUT_STYLE_CONFIG 里是 null（无 description/source），
    // 这里显式补描述让 wire payload 自描述，避免下游靠 name==='default' 兜底；
    // isActive 不必下发：顶层已有 output_style 字段，下游派生即可
    output_styles: Object.entries(allStyles).map(([name, cfg]) => ({
      name,
      description:
        cfg?.description ??
        (name === DEFAULT_OUTPUT_STYLE_NAME
          ? `Default ${LOOM_PRODUCT_NAME} experience`
          : ''),
      source: cfg?.source ?? 'built-in',
      ...(cfg?.forceForPlugin === true ? { isForcedByPlugin: true } : {}),
    })),
    agents: inputs.agents.map(agent => agent.agentType),
    skills: inputs.skills
      .filter(s => s.userInvocable !== false)
      .map(skill => skill.name),
    plugins: inputs.plugins.map(plugin => ({
      name: plugin.name,
      path: plugin.path,
      source: plugin.source,
    })),
    uuid: randomUUID(),
  }
  // Hidden from public SDK types — ant-only UDS messaging socket path
  if (feature('UDS_INBOX')) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    ;(initMessage as Record<string, unknown>).messaging_socket_path =
      require('../udsMessaging.js').getUdsMessagingSocketPath()
    /* eslint-enable @typescript-eslint/no-require-imports */
  }
  // Loom 扩展私有字段：.loom/skills/ 加载错误清单，由 SkillDebugProvider 消费
  const loomErrors = getLastLoomSkillLoadErrors()
  if (loomErrors.length > 0) {
    ;(initMessage as Record<string, unknown>).loom_skill_load_errors = loomErrors
  }
  initMessage.fast_mode_state = getFastModeState(inputs.model, inputs.fastMode)
  return initMessage
}
